using System.Collections.Concurrent;
using System.Text.Json;
using IaOpcClient.Hub.Hubs;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using Microsoft.AspNetCore.SignalR;

namespace IaOpcClient.Hub.Services;

public sealed class UnifiedSessionManager : IHostedService, IAsyncDisposable
{
    internal const string AeAreaBrowserNotImplementedMessage =
        "Este servidor OPC A&E não implementa navegação de áreas (CreateAreaBrowser / E_NOTIMPL). " +
        "Você pode assinar todos os alarmes normalmente na tela Alarmes (A&E) deixando o filtro de áreas vazio.";

    private readonly OpcUaEngine _opcUaEngine;
    private readonly IWorkerClassicHost _workerClassicHost;
    private readonly IHubContext<OpcRealtimeHub> _hubContext;
    private readonly ILogger<UnifiedSessionManager> _logger;
    private readonly ConcurrentDictionary<string, ServerSessionDto> _classicSessions = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, AlarmCircularBuffer> _alarmBuffers = new(StringComparer.Ordinal);
    private bool _disposed;

    public UnifiedSessionManager(
        OpcUaEngine opcUaEngine,
        IWorkerClassicHost workerClassicHost,
        IHubContext<OpcRealtimeHub> hubContext,
        ILogger<UnifiedSessionManager> logger)
    {
        _opcUaEngine = opcUaEngine;
        _workerClassicHost = workerClassicHost;
        _hubContext = hubContext;
        _logger = logger;

        _workerClassicHost.NotificationReceived += HandleWorkerNotificationAsync;
    }

    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    public async Task StopAsync(CancellationToken cancellationToken)
    {
        await ShutdownSessionsAsync(cancellationToken);
    }

    public IReadOnlyList<ServerSessionDto> GetSessions()
    {
        var sessions = new List<ServerSessionDto>();
        sessions.AddRange(_opcUaEngine.GetSessions());
        sessions.AddRange(_classicSessions.Values);

        return sessions
            .OrderBy(s => s.ConnectedAtUtc ?? DateTimeOffset.MinValue)
            .ToArray();
    }

    public async Task<ServerSessionDto> ConnectAsync(
        ServerConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        if (request.Protocol == OpcProtocol.OpcUa)
        {
            return await _opcUaEngine.ConnectAsync(request, cancellationToken);
        }

        EnsureClassicSupported();

        var (response, netCredDiag) = request.Protocol == OpcProtocol.OpcDa
            ? await _workerClassicHost.DaConnectAsync(request, cancellationToken)
            : await _workerClassicHost.AeConnectAsync(request, cancellationToken);

        if (!response.IsSuccess || !response.Result.HasValue)
        {
            throw new OpcOperationException(
                "classic_connect_failed",
                response.Error?.Message ?? "Falha ao conectar sessão OPC Classic.",
                StatusCodes.Status502BadGateway,
                CombineHints(response.Error?.Details, netCredDiag));
        }

        var session = response.Result.Value.Deserialize<ServerSessionDto>(WorkerIpcJson.SerializerOptions)
            ?? throw new OpcOperationException(
                "classic_invalid_response",
                "Resposta inválida do Worker Classic ao abrir sessão.",
                StatusCodes.Status502BadGateway);

        if (!string.IsNullOrWhiteSpace(netCredDiag))
        {
            session = session with
            {
                DiagnosticHint = CombineHints(session.DiagnosticHint, netCredDiag)
            };
        }

        _classicSessions[session.SessionId] = session;
        if (session.Protocol == OpcProtocol.OpcAe)
        {
            _alarmBuffers.TryAdd(session.SessionId, new AlarmCircularBuffer(SubscribeAlarmsRequest.DefaultMaxBufferSize));
        }

        HubLog.ClassicSessionConnected(_logger, session.SessionId, session.Protocol, session.EndpointOrProgId, session.Host);
        await BroadcastAsync(OpcRealtimeHub.SessionStateChangedEvent, session);
        return session;
    }

    public async Task<bool> DisconnectAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        if (string.IsNullOrWhiteSpace(sessionId))
        {
            return false;
        }

        if (_opcUaEngine.HasSession(sessionId))
        {
            return await _opcUaEngine.DisconnectAsync(sessionId, cancellationToken);
        }

        if (_classicSessions.TryRemove(sessionId, out var session))
        {
            _alarmBuffers.TryRemove(sessionId, out _);

            try
            {
                if (session.Protocol == OpcProtocol.OpcDa)
                {
                    await _workerClassicHost.DaDisconnectAsync(sessionId, cancellationToken);
                }
                else if (session.Protocol == OpcProtocol.OpcAe)
                {
                    await _workerClassicHost.AeDisconnectAsync(sessionId, cancellationToken);
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                HubLog.WorkerGracefulShutdownError(_logger, ex);
            }

            var disconnected = session with { State = ServerSessionState.Disconnected };
            HubLog.ClassicSessionDisconnected(_logger, session.SessionId, session.Protocol);
            await BroadcastAsync(OpcRealtimeHub.SessionStateChangedEvent, disconnected);
            return true;
        }

        return false;
    }

    public async Task<BrowseResponse> BrowseAsync(BrowseRequest request, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        if (_opcUaEngine.HasSession(request.SessionId))
        {
            return await _opcUaEngine.BrowseAsync(request, cancellationToken);
        }

        var classic = GetRequiredClassicSession(request.SessionId);
        if (classic.Protocol == OpcProtocol.OpcDa)
        {
            var daResponse = await _workerClassicHost.DaBrowseAsync(request, cancellationToken);
            return DeserializeOrThrow<BrowseResponse>(daResponse, "classic_browse_failed");
        }

        var aeResponse = await _workerClassicHost.AeBrowseAreasAsync(request, cancellationToken);
        if (!aeResponse.IsSuccess && IsAeAreaBrowserNotImplementedError(aeResponse.Error))
        {
            HubLog.OpcAeAreaBrowsingUnsupported(_logger, request.SessionId, AeAreaBrowserNotImplementedMessage);
            return new BrowseResponse
            {
                SessionId = request.SessionId,
                ParentNodeId = string.IsNullOrWhiteSpace(request.NodeId) ? null : request.NodeId.Trim(),
                Nodes = [],
                ContinuationPoint = null,
                DiagnosticMessage = AeAreaBrowserNotImplementedMessage
            };
        }

        var browseResult = DeserializeOrThrow<BrowseResponse>(aeResponse, "classic_browse_failed");
        if (!string.IsNullOrWhiteSpace(browseResult.DiagnosticMessage))
        {
            HubLog.OpcAeAreaBrowsingUnsupported(_logger, request.SessionId, browseResult.DiagnosticMessage);
        }

        return browseResult;
    }

    public async Task<IReadOnlyList<TagValueDto>> ReadTagsAsync(
        ReadTagsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        if (_opcUaEngine.HasSession(request.SessionId))
        {
            return await _opcUaEngine.ReadTagsAsync(request, cancellationToken);
        }

        var classic = GetRequiredClassicSession(request.SessionId);
        if (classic.Protocol != OpcProtocol.OpcDa)
        {
            throw new OpcOperationException(
                "protocol_not_supported",
                "Leitura de tags não é suportada em sessões OPC A&E. Utilize os endpoints de alarmes.",
                StatusCodes.Status400BadRequest);
        }

        var response = await _workerClassicHost.DaReadAsync(request, cancellationToken);
        return DeserializeOrThrow<TagValueDto[]>(response, "classic_read_failed");
    }

    public async Task SubscribeTagsAsync(
        SubscribeTagsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        if (_opcUaEngine.HasSession(request.SessionId))
        {
            await _opcUaEngine.SubscribeTagsAsync(request, cancellationToken);
            return;
        }

        var classic = GetRequiredClassicSession(request.SessionId);
        if (classic.Protocol != OpcProtocol.OpcDa)
        {
            throw new OpcOperationException(
                "protocol_not_supported",
                "Assinatura de tags é suportada apenas em sessões OPC UA ou OPC DA.",
                StatusCodes.Status400BadRequest);
        }

        var response = await _workerClassicHost.DaSubscribeAsync(request, cancellationToken);
        EnsureSuccess(response, "classic_subscribe_failed");
    }

    public async Task UnsubscribeTagsAsync(
        UnsubscribeTagsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        if (_opcUaEngine.HasSession(request.SessionId))
        {
            await _opcUaEngine.UnsubscribeTagsAsync(request, cancellationToken);
            return;
        }

        var classic = GetRequiredClassicSession(request.SessionId);
        if (classic.Protocol != OpcProtocol.OpcDa)
        {
            throw new OpcOperationException(
                "protocol_not_supported",
                "Cancelamento de assinatura de tags é suportado apenas em sessões OPC UA ou OPC DA.",
                StatusCodes.Status400BadRequest);
        }

        var response = await _workerClassicHost.DaUnsubscribeAsync(request, cancellationToken);
        EnsureSuccess(response, "classic_unsubscribe_failed");
    }

    public async Task SubscribeAlarmsAsync(
        SubscribeAlarmsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var classic = GetRequiredClassicSession(request.SessionId);
        if (classic.Protocol != OpcProtocol.OpcAe)
        {
            throw new OpcOperationException(
                "protocol_not_supported",
                "Assinatura de alarmes/eventos requer uma sessão OPC A&E ativa.",
                StatusCodes.Status400BadRequest);
        }

        _alarmBuffers.AddOrUpdate(
            request.SessionId,
            _ => new AlarmCircularBuffer(request.MaxBufferSize),
            (_, existing) =>
            {
                existing.SetCapacity(request.MaxBufferSize);
                return existing;
            });

        var response = await _workerClassicHost.AeSubscribeAsync(request, cancellationToken);
        EnsureSuccess(response, "ae_subscribe_failed");
    }

    public async Task UnsubscribeAlarmsAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        var classic = GetRequiredClassicSession(sessionId);
        if (classic.Protocol != OpcProtocol.OpcAe)
        {
            throw new OpcOperationException(
                "protocol_not_supported",
                "Cancelamento de assinatura de alarmes requer uma sessão OPC A&E ativa.",
                StatusCodes.Status400BadRequest);
        }

        var response = await _workerClassicHost.AeUnsubscribeAsync(sessionId, cancellationToken);
        EnsureSuccess(response, "ae_unsubscribe_failed");
    }

    public IReadOnlyList<AlarmEventDto> GetAlarms(string sessionId)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        if (string.IsNullOrWhiteSpace(sessionId))
        {
            throw new OpcOperationException("session_not_found", "SessionId é obrigatório.", StatusCodes.Status400BadRequest);
        }

        if (_alarmBuffers.TryGetValue(sessionId, out var buffer))
        {
            return buffer.Snapshot();
        }

        if (_opcUaEngine.HasSession(sessionId) || _classicSessions.ContainsKey(sessionId))
        {
            return [];
        }

        throw new OpcOperationException(
            "session_not_found",
            $"Sessão '{sessionId}' não encontrada.",
            StatusCodes.Status404NotFound);
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _workerClassicHost.NotificationReceived -= HandleWorkerNotificationAsync;
        await ShutdownSessionsAsync(CancellationToken.None);
    }

    private async Task ShutdownSessionsAsync(CancellationToken cancellationToken)
    {
        await _opcUaEngine.DisposeAsync();

        var classicIds = _classicSessions.Keys.ToArray();
        foreach (var id in classicIds)
        {
            if (_classicSessions.TryRemove(id, out var session))
            {
                try
                {
                    if (session.Protocol == OpcProtocol.OpcDa)
                    {
                        await _workerClassicHost.DaDisconnectAsync(id, cancellationToken);
                    }
                    else if (session.Protocol == OpcProtocol.OpcAe)
                    {
                        await _workerClassicHost.AeDisconnectAsync(id, cancellationToken);
                    }
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    HubLog.WorkerGracefulShutdownError(_logger, ex);
                }
            }
        }

        _alarmBuffers.Clear();
    }

    private async Task HandleWorkerNotificationAsync(WorkerNotification notification)
    {
        if (!notification.Params.HasValue)
        {
            return;
        }

        switch (notification.Method)
        {
            case WorkerNotificationMethods.DaValues:
            {
                var values = DeserializeArrayOrSingle<TagValueDto>(notification.Params.Value);
                if (values.Length > 0)
                {
                    await BroadcastAsync(OpcRealtimeHub.TagValuesUpdatedEvent, values);
                }

                break;
            }

            case WorkerNotificationMethods.AeEvents:
            {
                var events = DeserializeArrayOrSingle<AlarmEventDto>(notification.Params.Value);
                if (events.Length > 0)
                {
                    foreach (var evt in events)
                    {
                        if (!string.IsNullOrWhiteSpace(evt.SessionId))
                        {
                            var buffer = _alarmBuffers.GetOrAdd(
                                evt.SessionId,
                                _ => new AlarmCircularBuffer(SubscribeAlarmsRequest.DefaultMaxBufferSize));
                            buffer.Add(evt);
                        }
                    }

                    await BroadcastAsync(OpcRealtimeHub.AlarmEventsReceivedEvent, events);
                }

                break;
            }

            case WorkerNotificationMethods.SessionState:
            {
                var state = notification.Params.Value.Deserialize<ServerSessionDto>(WorkerIpcJson.SerializerOptions);
                if (state is not null && !string.IsNullOrWhiteSpace(state.SessionId))
                {
                    await OnClassicSessionStateChangedAsync(state);
                }

                break;
            }
        }
    }

    private async Task OnClassicSessionStateChangedAsync(ServerSessionDto incoming)
    {
        ServerSessionDto effectiveState;

        if (incoming.State == ServerSessionState.Disconnected)
        {
            _alarmBuffers.TryRemove(incoming.SessionId, out _);
            effectiveState = _classicSessions.TryRemove(incoming.SessionId, out var previous)
                ? MergeSessionState(previous, incoming)
                : incoming;
        }
        else
        {
            effectiveState = _classicSessions.AddOrUpdate(
                incoming.SessionId,
                _ => incoming,
                (_, existing) => MergeSessionState(existing, incoming));
        }

        await BroadcastAsync(OpcRealtimeHub.SessionStateChangedEvent, effectiveState);
    }

    private static ServerSessionDto MergeSessionState(ServerSessionDto existing, ServerSessionDto incoming)
    {
        var mergedProtocol = incoming.Protocol is OpcProtocol.OpcDa or OpcProtocol.OpcAe
            ? incoming.Protocol
            : existing.Protocol;

        return existing with
        {
            DisplayName = !string.IsNullOrWhiteSpace(incoming.DisplayName) ? incoming.DisplayName : existing.DisplayName,
            Protocol = mergedProtocol,
            Host = !string.IsNullOrWhiteSpace(incoming.Host) ? incoming.Host : existing.Host,
            EndpointOrProgId = !string.IsNullOrWhiteSpace(incoming.EndpointOrProgId) ? incoming.EndpointOrProgId : existing.EndpointOrProgId,
            ConnectedAtUtc = incoming.ConnectedAtUtc ?? existing.ConnectedAtUtc,
            SecuritySummary = !string.IsNullOrWhiteSpace(incoming.SecuritySummary) ? incoming.SecuritySummary : existing.SecuritySummary,
            State = incoming.State,
            LastError = incoming.LastError,
            DiagnosticHint = incoming.DiagnosticHint ?? existing.DiagnosticHint
        };
    }

    private async Task BroadcastAsync(string eventName, object payload)
    {
        try
        {
            await _hubContext.Clients.All.SendAsync(eventName, payload);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            HubLog.SignalRBroadcastFailed(_logger, eventName, ex);
        }
    }

    private void EnsureClassicSupported()
    {
        if (!OperatingSystem.IsWindows())
        {
            throw new OpcOperationException(
                "platform_not_supported",
                "OPC DA e OPC A&E requerem COM/DCOM nativo do Windows e não são suportados neste sistema operacional.",
                StatusCodes.Status400BadRequest);
        }

        if (!_workerClassicHost.IsAvailable)
        {
            throw new OpcOperationException(
                "worker_unavailable",
                "OpcClassicWorker.exe não foi encontrado na pasta portable workers/.",
                StatusCodes.Status503ServiceUnavailable,
                "Certifique-se de que a pasta workers/ com OpcClassicWorker.exe acompanha o executável portátil.");
        }
    }

    private ServerSessionDto GetRequiredClassicSession(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId) || !_classicSessions.TryGetValue(sessionId, out var session))
        {
            throw new OpcOperationException(
                "session_not_found",
                $"Sessão '{sessionId}' não encontrada.",
                StatusCodes.Status404NotFound);
        }

        return session;
    }

    private static T DeserializeOrThrow<T>(WorkerResponse response, string errorCode)
    {
        EnsureSuccess(response, errorCode);

        if (!response.Result.HasValue)
        {
            throw new OpcOperationException(
                errorCode,
                "Worker Classic retornou resposta vazia.",
                StatusCodes.Status502BadGateway);
        }

        return response.Result.Value.Deserialize<T>(WorkerIpcJson.SerializerOptions)
            ?? throw new OpcOperationException(
                errorCode,
                "Falha ao desserializar resposta do Worker Classic.",
                StatusCodes.Status502BadGateway);
    }

    private static void EnsureSuccess(WorkerResponse response, string errorCode)
    {
        if (!response.IsSuccess)
        {
            throw new OpcOperationException(
                errorCode,
                response.Error?.Message ?? "Worker Classic retornou erro.",
                StatusCodes.Status502BadGateway,
                response.Error?.Details);
        }
    }

    private static T[] DeserializeArrayOrSingle<T>(JsonElement element)
    {
        if (element.ValueKind == JsonValueKind.Array)
        {
            return element.Deserialize<T[]>(WorkerIpcJson.SerializerOptions) ?? [];
        }

        if (element.ValueKind == JsonValueKind.Object)
        {
            var single = element.Deserialize<T>(WorkerIpcJson.SerializerOptions);
            return single is not null ? [single] : [];
        }

        return [];
    }

    private static bool IsAeAreaBrowserNotImplementedError(WorkerError? error)
    {
        if (error is null)
        {
            return false;
        }

        var combined = $"{error.Message} {error.Details}";
        return combined.Contains("E_NOTIMPL", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("0x80004001", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("E_NOINTERFACE", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("0x80004002", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("NotImplemented", StringComparison.OrdinalIgnoreCase)
            || combined.Contains("not implemented", StringComparison.OrdinalIgnoreCase);
    }

    private static string? CombineHints(string? first, string? second)
    {
        if (string.IsNullOrWhiteSpace(first))
        {
            return second;
        }

        if (string.IsNullOrWhiteSpace(second))
        {
            return first;
        }

        return $"{first} | {second}";
    }

    private sealed class AlarmCircularBuffer
    {
        private readonly object _sync = new();
        private readonly Queue<AlarmEventDto> _items = new();
        private int _capacity;

        public AlarmCircularBuffer(int capacity)
        {
            _capacity = Math.Clamp(capacity, SubscribeAlarmsRequest.MinBufferSize, SubscribeAlarmsRequest.MaxBufferSizeLimit);
        }

        public void SetCapacity(int capacity)
        {
            lock (_sync)
            {
                _capacity = Math.Clamp(capacity, SubscribeAlarmsRequest.MinBufferSize, SubscribeAlarmsRequest.MaxBufferSizeLimit);
                while (_items.Count > _capacity)
                {
                    _items.Dequeue();
                }
            }
        }

        public void Add(AlarmEventDto item)
        {
            lock (_sync)
            {
                while (_items.Count >= _capacity)
                {
                    _items.Dequeue();
                }

                _items.Enqueue(item);
            }
        }

        public AlarmEventDto[] Snapshot()
        {
            lock (_sync)
            {
                return _items.ToArray();
            }
        }
    }
}
