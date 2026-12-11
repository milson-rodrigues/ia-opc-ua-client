using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using IaOpcClient.Hub.Hubs;
using IaOpcClient.Shared.Contracts;
using Microsoft.AspNetCore.SignalR;
using Opc.Ua;
using Opc.Ua.Client;
using HttpStatusCodes = Microsoft.AspNetCore.Http.StatusCodes;
using OpcStatusCodes = Opc.Ua.StatusCodes;
using SharedBrowseRequest = IaOpcClient.Shared.Contracts.BrowseRequest;
using SharedBrowseResponse = IaOpcClient.Shared.Contracts.BrowseResponse;
using UaSession = Opc.Ua.Client.ISession;

namespace IaOpcClient.Hub.Services;

public sealed class OpcOperationException : Exception
{
    public OpcOperationException(
        string errorCode,
        string message,
        int httpStatusCode = HttpStatusCodes.Status400BadRequest,
        string? diagnosticHint = null,
        Exception? innerException = null)
        : base(message, innerException)
    {
        ErrorCode = errorCode;
        HttpStatusCode = httpStatusCode;
        DiagnosticHint = diagnosticHint;
    }

    public string ErrorCode { get; }
    public int HttpStatusCode { get; }
    public string? DiagnosticHint { get; }
}

public sealed class OpcUaEngine : IAsyncDisposable
{
    private const int DefaultLdsPort = 4840;
    private const uint DefaultSessionTimeoutMs = 60_000;

    private readonly OpcUaCertificateService _certificateService;
    private readonly IHubContext<OpcRealtimeHub> _hubContext;
    private readonly ILogger<OpcUaEngine> _logger;
    private readonly ConcurrentDictionary<string, OpcUaSessionEntry> _sessions = new(StringComparer.Ordinal);
    private bool _disposed;

    public OpcUaEngine(
        OpcUaCertificateService certificateService,
        IHubContext<OpcRealtimeHub> hubContext,
        ILogger<OpcUaEngine> logger)
    {
        _certificateService = certificateService;
        _hubContext = hubContext;
        _logger = logger;
    }

    public event Action<TagValueDto[]>? TagValuesPublished;

    public Task<(IReadOnlyList<DiscoveredServerDto> Servers, ProtocolScanResult Result)> ScanAsync(
        string host,
        int[]? uaPorts,
        int timeoutMs,
        CancellationToken cancellationToken = default) =>
        ScanAsync(host, uaPorts, timeoutMs, explicitEndpointUrl: null, cancellationToken);

    public async Task<(IReadOnlyList<DiscoveredServerDto> Servers, ProtocolScanResult Result)> ScanAsync(
        string host,
        int[]? uaPorts,
        int timeoutMs,
        string? explicitEndpointUrl,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);

        var sw = Stopwatch.StartNew();
        var clampedTimeout = Math.Clamp(timeoutMs, IpScanRequest.MinTimeoutMs, IpScanRequest.MaxTimeoutMs);
        var ports = NormalizePorts(uaPorts);
        var config = await _certificateService.GetOrInitializeConfigurationAsync(cancellationToken);

        var discoveredEndpoints = new ConcurrentBag<DiscoveredEndpointBundle>();
        var errors = new ConcurrentBag<string>();
        var discoveredUrls = new ConcurrentBag<string>();

        var probeTasks = new List<Task>();
        var probedUrls = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var findServersProbedPorts = new HashSet<int> { DefaultLdsPort };

        // Always query LDS (port 4840) via FindServersAsync
        probeTasks.Add(ProbeLdsAsync(host, DefaultLdsPort, clampedTimeout, config, discoveredUrls, errors, cancellationToken));

        // If the caller specified an explicit opc.tcp://host:port/path URL, probe GetEndpoints directly on it
        if (!string.IsNullOrWhiteSpace(explicitEndpointUrl))
        {
            var normalizedExplicitUrl = explicitEndpointUrl.Trim().TrimEnd('/');
            if (probedUrls.Add(normalizedExplicitUrl))
            {
                var explicitPort = Uri.TryCreate(normalizedExplicitUrl, UriKind.Absolute, out var explicitUri) && explicitUri.Port > 0
                    ? explicitUri.Port
                    : DefaultLdsPort;
                var queryFindServers = findServersProbedPorts.Add(explicitPort);

                probeTasks.Add(ProbeEndpointsAsync(
                    host,
                    normalizedExplicitUrl,
                    clampedTimeout,
                    config,
                    discoveredEndpoints,
                    discoveredUrls,
                    errors,
                    queryFindServers,
                    cancellationToken));
            }
        }

        // Probe requested ports in parallel via GetEndpointsAsync (and FindServersAsync on responding non-4840 ports)
        foreach (var port in ports)
        {
            var endpointUrl = BuildOpcTcpUrl(host, port);
            if (probedUrls.Add(endpointUrl))
            {
                var queryFindServers = findServersProbedPorts.Add(port);

                probeTasks.Add(ProbeEndpointsAsync(
                    host,
                    endpointUrl,
                    clampedTimeout,
                    config,
                    discoveredEndpoints,
                    discoveredUrls,
                    errors,
                    queryFindServers,
                    cancellationToken));
            }
        }

        await Task.WhenAll(probeTasks);

        const int maxExtraDiscoveryProbes = 32;
        cancellationToken.ThrowIfCancellationRequested();

        // Follow all discovery URLs returned by LDS, FindServersAsync on responding ports, and EndpointDescription.Server.DiscoveryUrls
        var extraTasks = new List<Task>();
        foreach (var rawUrl in discoveredUrls.Distinct(StringComparer.OrdinalIgnoreCase))
        {
            if (extraTasks.Count >= maxExtraDiscoveryProbes)
            {
                break;
            }

            if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out var uri) ||
                !string.Equals(uri.Scheme, "opc.tcp", StringComparison.OrdinalIgnoreCase))
            {
                continue;
            }

            var targetUrl = RewriteUrlHost(rawUrl, host, uri.Port > 0 ? uri.Port : DefaultLdsPort);
            if (probedUrls.Add(targetUrl))
            {
                extraTasks.Add(ProbeEndpointsAsync(
                    host,
                    targetUrl,
                    clampedTimeout,
                    config,
                    discoveredEndpoints,
                    discoveredUrls: null,
                    errors,
                    queryFindServers: false,
                    cancellationToken));
            }
        }

        if (extraTasks.Count > 0)
        {
            await Task.WhenAll(extraTasks);
        }

        var servers = ConsolidateServers(host, discoveredEndpoints);
        sw.Stop();

        ProtocolScanResult result;
        if (servers.Count > 0)
        {
            result = new ProtocolScanResult
            {
                Protocol = OpcProtocol.OpcUa,
                Status = ProtocolScanStatus.Ok,
                DurationMs = sw.ElapsedMilliseconds,
                DiagnosticMessage = $"{servers.Count} servidor(es) OPC UA encontrado(s)."
            };
        }
        else if (!errors.IsEmpty)
        {
            result = new ProtocolScanResult
            {
                Protocol = OpcProtocol.OpcUa,
                Status = ProtocolScanStatus.Partial,
                DurationMs = sw.ElapsedMilliseconds,
                DiagnosticMessage = $"Nenhum servidor OPC UA respondeu nas portas [{string.Join(", ", ports)}]."
            };
        }
        else
        {
            result = new ProtocolScanResult
            {
                Protocol = OpcProtocol.OpcUa,
                Status = ProtocolScanStatus.Ok,
                DurationMs = sw.ElapsedMilliseconds,
                DiagnosticMessage = $"Nenhum servidor OPC UA encontrado nas portas [{string.Join(", ", ports)}]."
            };
        }

        return (servers, result);
    }

    public IReadOnlyList<ServerSessionDto> GetSessions()
    {
        return _sessions.Values
            .Select(entry => entry.Snapshot)
            .OrderBy(s => s.ConnectedAtUtc)
            .ToArray();
    }

    public bool HasSession(string sessionId) => _sessions.ContainsKey(sessionId);

    public async Task<ServerSessionDto> ConnectAsync(
        ServerConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var endpointUrl = request.EndpointOrProgId?.Trim();
        if (string.IsNullOrWhiteSpace(endpointUrl) ||
            !Uri.TryCreate(endpointUrl, UriKind.Absolute, out var endpointUri) ||
            (!string.Equals(endpointUri.Scheme, "opc.tcp", StringComparison.OrdinalIgnoreCase) &&
             !string.Equals(endpointUri.Scheme, "https", StringComparison.OrdinalIgnoreCase)))
        {
            throw new OpcOperationException(
                "invalid_endpoint",
                "Endpoint OPC UA inválido. Informe uma URL iniciando com 'opc.tcp://' ou 'https://'.",
                HttpStatusCodes.Status400BadRequest);
        }

        var sessionConfig = await _certificateService.CreateSessionConfigurationAsync(
            request.AutoAcceptUntrustedCertificate,
            cancellationToken);

        // Discover endpoints from the target server
        EndpointDescriptionCollection endpoints;
        try
        {
            var endpointConfiguration = EndpointConfiguration.Create(sessionConfig);
            endpointConfiguration.OperationTimeout = 15_000;

            using var discoveryClient = await DiscoveryClient.CreateAsync(
                sessionConfig,
                endpointUri,
                endpointConfiguration,
                DiagnosticsMasks.None,
                cancellationToken);

            endpoints = await discoveryClient.GetEndpointsAsync(null, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new OpcOperationException(
                "opcua_discovery_failed",
                $"Não foi possível consultar endpoints em '{endpointUrl}': {ex.Message}",
                HttpStatusCodes.Status502BadGateway,
                "Verifique se o servidor OPC UA está ativo, se o firewall permite a porta TCP e se o endereço está correto.",
                ex);
        }

        if (endpoints is null || endpoints.Count == 0)
        {
            throw new OpcOperationException(
                "opcua_no_endpoints",
                $"O servidor em '{endpointUrl}' não retornou nenhum endpoint OPC UA.",
                HttpStatusCodes.Status502BadGateway);
        }

        var selectedEndpoint = SelectEndpoint(endpoints, request);
        if (selectedEndpoint is null)
        {
            throw new OpcOperationException(
                "opcua_endpoint_mismatch",
                $"Nenhum endpoint compatível encontrado para modo={request.SecurityMode?.ToString() ?? "auto"}, política={request.SecurityPolicy ?? "auto"}, auth={request.AuthMode}.",
                HttpStatusCodes.Status400BadRequest,
                "Execute um scan no host para ver os modos de segurança, políticas e tokens de usuário aceitos pelo servidor.");
        }

        // Preserve user's requested host/port in case server returned an unresolvable internal hostname
        selectedEndpoint.EndpointUrl = RewriteUrlHost(
            selectedEndpoint.EndpointUrl,
            endpointUri.Host,
            endpointUri.Port > 0 ? endpointUri.Port : DefaultLdsPort);

        // Enforce server certificate trust explicitly (including when SecurityMode == None if the server provides a cert)
        if (selectedEndpoint.ServerCertificate is { Length: > 0 })
        {
            await ValidateServerCertificateAsync(
                sessionConfig,
                selectedEndpoint.ServerCertificate,
                request.AutoAcceptUntrustedCertificate,
                cancellationToken);
        }

        var userIdentity = await BuildUserIdentityAsync(request, sessionConfig, cancellationToken);

        var configuredEndpoint = new ConfiguredEndpoint(
            collection: null,
            description: selectedEndpoint,
            configuration: EndpointConfiguration.Create(sessionConfig));

        var sessionId = $"ua-{Guid.NewGuid():N}"[..15];
        var sessionName = string.IsNullOrWhiteSpace(request.DisplayName)
            ? selectedEndpoint.Server?.ApplicationName?.Text ?? endpointUri.Authority
            : request.DisplayName.Trim();

        UaSession session;
        try
        {
            var sessionFactory = new DefaultSessionFactory(_certificateService.Telemetry);
            session = await sessionFactory.CreateAsync(
                configuration: sessionConfig,
                endpoint: configuredEndpoint,
                updateBeforeConnect: false,
                checkDomain: false,
                sessionName: $"IaOpcClient-{sessionId}",
                sessionTimeout: DefaultSessionTimeoutMs,
                identity: userIdentity,
                preferredLocales: null,
                ct: cancellationToken);
        }
        catch (ServiceResultException srex)
        {
            await TryPersistRejectedCertFromEndpointAsync(selectedEndpoint, request.AutoAcceptUntrustedCertificate, srex, cancellationToken);

            var hint = BuildOpcUaErrorHint(srex);
            var httpStatus = srex.StatusCode == OpcStatusCodes.BadCertificateUntrusted ||
                             srex.StatusCode == OpcStatusCodes.BadUserAccessDenied ||
                             srex.StatusCode == OpcStatusCodes.BadIdentityTokenRejected ||
                             srex.StatusCode == OpcStatusCodes.BadIdentityTokenInvalid
                ? HttpStatusCodes.Status403Forbidden
                : HttpStatusCodes.Status502BadGateway;

            throw new OpcOperationException(
                "opcua_connect_failed",
                $"Falha ao conectar sessão OPC UA ({OpcStatusCodes.GetBrowseName(srex.StatusCode)}): {srex.Message}",
                httpStatus,
                hint,
                srex);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            throw new OpcOperationException(
                "opcua_connect_failed",
                $"Falha ao conectar sessão OPC UA: {ex.Message}",
                HttpStatusCodes.Status502BadGateway,
                "Verifique conectividade TCP, certificado e modo de autenticação do servidor OPC UA.",
                ex);
        }

        var securityPolicyName = ExtractPolicyShortName(selectedEndpoint.SecurityPolicyUri);
        var securitySummary = $"{selectedEndpoint.SecurityMode} / {securityPolicyName} / {request.AuthMode}";

        var dto = new ServerSessionDto
        {
            SessionId = sessionId,
            DisplayName = sessionName,
            Protocol = OpcProtocol.OpcUa,
            Host = string.IsNullOrWhiteSpace(request.Host) ? endpointUri.Host : request.Host.Trim(),
            EndpointOrProgId = selectedEndpoint.EndpointUrl,
            State = ServerSessionState.Connected,
            ConnectedAtUtc = DateTimeOffset.UtcNow,
            SecuritySummary = securitySummary
        };

        var entry = new OpcUaSessionEntry(sessionId, session, dto);
        session.KeepAlive += (s, e) => OnSessionKeepAlive(entry, s, e);

        _sessions[sessionId] = entry;
        HubLog.OpcUaSessionConnected(_logger, sessionId, selectedEndpoint.EndpointUrl, securitySummary);
        await BroadcastSessionStateAsync(dto);

        return dto;
    }

    public async Task<bool> DisconnectAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        if (!_sessions.TryRemove(sessionId, out var entry))
        {
            return false;
        }

        await CloseSessionEntryAsync(entry, cancellationToken);
        var disconnectedDto = entry.Snapshot with { State = ServerSessionState.Disconnected };
        entry.UpdateSnapshot(disconnectedDto);
        HubLog.OpcUaSessionDisconnected(_logger, sessionId);
        await BroadcastSessionStateAsync(disconnectedDto);
        return true;
    }

    public async Task<SharedBrowseResponse> BrowseAsync(
        SharedBrowseRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var entry = GetRequiredSession(request.SessionId);
        var session = entry.Session;

        ReferenceDescriptionCollection references;
        byte[]? nextContinuationPoint;
        string parentNodeIdText;

        if (!string.IsNullOrWhiteSpace(request.ContinuationPoint))
        {
            byte[] cpBytes;
            try
            {
                cpBytes = Convert.FromBase64String(request.ContinuationPoint);
            }
            catch (FormatException ex)
            {
                throw new OpcOperationException("invalid_continuation_point", "ContinuationPoint inválido.", HttpStatusCodes.Status400BadRequest, innerException: ex);
            }

            var nextResp = await session.BrowseNextAsync(
                requestHeader: null,
                releaseContinuationPoints: false,
                continuationPoints: [cpBytes],
                ct: cancellationToken);

            var browseResult = nextResp.Results.FirstOrDefault();
            references = browseResult?.References ?? [];
            nextContinuationPoint = browseResult?.ContinuationPoint;
            parentNodeIdText = string.IsNullOrWhiteSpace(request.NodeId)
                ? ObjectIds.ObjectsFolder.ToString()
                : request.NodeId;
        }
        else
        {
            NodeId startNodeId;
            if (string.IsNullOrWhiteSpace(request.NodeId))
            {
                startNodeId = ObjectIds.ObjectsFolder;
            }
            else
            {
                try
                {
                    startNodeId = NodeId.Parse(request.NodeId);
                }
                catch (Exception ex) when (ex is ServiceResultException or FormatException or ArgumentException)
                {
                    throw new OpcOperationException(
                        "invalid_node_id",
                        $"NodeId OPC UA inválido: '{request.NodeId}'.",
                        HttpStatusCodes.Status400BadRequest,
                        innerException: ex);
                }
            }

            parentNodeIdText = startNodeId.ToString();

            var browseDescription = new BrowseDescription
            {
                NodeId = startNodeId,
                BrowseDirection = BrowseDirection.Forward,
                ReferenceTypeId = ReferenceTypeIds.HierarchicalReferences,
                IncludeSubtypes = true,
                NodeClassMask = (uint)(NodeClass.Object | NodeClass.Variable | NodeClass.Method | NodeClass.View),
                ResultMask = (uint)BrowseResultMask.All
            };

            var browseResp = await session.BrowseAsync(
                requestHeader: null,
                view: null,
                requestedMaxReferencesPerNode: (uint)request.MaxResults,
                nodesToBrowse: [browseDescription],
                ct: cancellationToken);

            var browseResult = browseResp.Results.FirstOrDefault();
            if (browseResult is not null && StatusCode.IsBad(browseResult.StatusCode))
            {
                throw new OpcOperationException(
                    "opcua_browse_failed",
                    $"Falha no browse do nó '{parentNodeIdText}': {OpcStatusCodes.GetBrowseName(browseResult.StatusCode.Code)}.",
                    HttpStatusCodes.Status400BadRequest);
            }

            references = browseResult?.References ?? [];
            nextContinuationPoint = browseResult?.ContinuationPoint;
        }

        // Convert references to concrete NodeIds and enrich in batched calls (no N+1 round-trips!)
        var resolvedRefs = new List<(ReferenceDescription Ref, NodeId NodeId)>(references.Count);
        foreach (var reference in references)
        {
            var targetNodeId = ExpandedNodeId.ToNodeId(reference.NodeId, session.NamespaceUris);
            if (targetNodeId is null || targetNodeId.IsNullNodeId)
            {
                continue;
            }

            resolvedRefs.Add((reference, targetNodeId));
        }

        var descriptions = new Dictionary<int, string?>();
        var dataTypes = new Dictionary<int, string?>();
        var accessLevels = new Dictionary<int, string?>();
        var hasChildrenMap = new Dictionary<int, bool>();

        if (resolvedRefs.Count > 0)
        {
            await EnrichBrowseAttributesBatchedAsync(
                session,
                resolvedRefs,
                descriptions,
                dataTypes,
                accessLevels,
                cancellationToken);

            await EnrichHasChildrenBatchedAsync(
                session,
                resolvedRefs,
                hasChildrenMap,
                cancellationToken);
        }

        var nodes = new List<BrowseNodeDto>(resolvedRefs.Count);
        for (var i = 0; i < resolvedRefs.Count; i++)
        {
            var (reference, targetNodeId) = resolvedRefs[i];
            var nodeIdStr = targetNodeId.ToString();
            var displayName = !string.IsNullOrWhiteSpace(reference.DisplayName?.Text)
                ? reference.DisplayName.Text
                : reference.BrowseName?.Name ?? nodeIdStr;

            entry.RememberDisplayName(nodeIdStr, displayName);

            nodes.Add(new BrowseNodeDto
            {
                NodeId = nodeIdStr,
                DisplayName = displayName,
                BrowseName = reference.BrowseName?.ToString() ?? displayName,
                NodeClass = MapNodeClass(reference),
                DataType = dataTypes.GetValueOrDefault(i),
                AccessLevel = accessLevels.GetValueOrDefault(i),
                HasChildren = hasChildrenMap.GetValueOrDefault(i, false),
                Description = descriptions.GetValueOrDefault(i)
            });
        }

        var continuationToken = nextContinuationPoint is { Length: > 0 }
            ? Convert.ToBase64String(nextContinuationPoint)
            : null;

        return new SharedBrowseResponse
        {
            SessionId = request.SessionId,
            ParentNodeId = parentNodeIdText,
            Nodes = nodes,
            ContinuationPoint = continuationToken
        };
    }

    public async Task<IReadOnlyList<TagValueDto>> ReadTagsAsync(
        ReadTagsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var entry = GetRequiredSession(request.SessionId);
        if (request.NodeIds is null || request.NodeIds.Count == 0)
        {
            return [];
        }

        var nodesToRead = new ReadValueIdCollection(request.NodeIds.Count);
        var requestedIds = new List<string>(request.NodeIds.Count);

        foreach (var rawNodeId in request.NodeIds)
        {
            if (string.IsNullOrWhiteSpace(rawNodeId))
            {
                continue;
            }

            NodeId parsed;
            try
            {
                parsed = NodeId.Parse(rawNodeId.Trim());
            }
            catch (Exception ex) when (ex is ServiceResultException or FormatException or ArgumentException)
            {
                throw new OpcOperationException(
                    "invalid_node_id",
                    $"NodeId inválido para leitura: '{rawNodeId}'.",
                    HttpStatusCodes.Status400BadRequest,
                    innerException: ex);
            }

            requestedIds.Add(rawNodeId.Trim());
            nodesToRead.Add(new ReadValueId
            {
                NodeId = parsed,
                AttributeId = Attributes.Value
            });
        }

        if (nodesToRead.Count == 0)
        {
            return [];
        }

        var readResponse = await entry.Session.ReadAsync(
            requestHeader: null,
            maxAge: 0,
            timestampsToReturn: TimestampsToReturn.Both,
            nodesToRead: nodesToRead,
            ct: cancellationToken);

        var results = new List<TagValueDto>(readResponse.Results.Count);
        for (var i = 0; i < readResponse.Results.Count && i < requestedIds.Count; i++)
        {
            var nodeId = requestedIds[i];
            var dataValue = readResponse.Results[i];
            results.Add(MapDataValue(entry, nodeId, dataValue));
        }

        return results;
    }

    public async Task SubscribeTagsAsync(
        SubscribeTagsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var entry = GetRequiredSession(request.SessionId);
        if (request.NodeIds is null || request.NodeIds.Count == 0)
        {
            return;
        }

        if (!await entry.TryAcquireSubscriptionLockAsync(cancellationToken))
        {
            throw new OpcOperationException(
                "session_closed",
                $"Sessão OPC UA '{request.SessionId}' já foi encerrada.",
                HttpStatusCodes.Status404NotFound);
        }

        try
        {
            var subscription = entry.Subscription;
            if (subscription is null)
            {
                subscription = new Subscription(entry.Session.DefaultSubscription)
                {
                    DisplayName = $"IaOpcClient-{entry.SessionId}",
                    PublishingEnabled = true,
                    PublishingInterval = request.SamplingIntervalMs,
                    KeepAliveCount = 10,
                    LifetimeCount = 100,
                    MaxNotificationsPerPublish = 1000,
                    TimestampsToReturn = TimestampsToReturn.Both
                };

                entry.Session.AddSubscription(subscription);
                try
                {
                    await subscription.CreateAsync(cancellationToken);
                }
                catch
                {
                    try
                    {
                        await entry.Session.RemoveSubscriptionAsync(subscription, CancellationToken.None);
                    }
                    catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                    {
                        // Best-effort rollback on CreateAsync failure.
                    }

                    subscription.Dispose();
                    throw;
                }

                entry.Subscription = subscription;
            }
            else if (request.SamplingIntervalMs < subscription.PublishingInterval)
            {
                subscription.PublishingInterval = request.SamplingIntervalMs;
            }

            var addedAny = false;
            foreach (var rawNodeId in request.NodeIds)
            {
                if (string.IsNullOrWhiteSpace(rawNodeId))
                {
                    continue;
                }

                var nodeIdStr = rawNodeId.Trim();
                NodeId parsed;
                try
                {
                    parsed = NodeId.Parse(nodeIdStr);
                }
                catch (Exception ex) when (ex is ServiceResultException or FormatException or ArgumentException)
                {
                    throw new OpcOperationException(
                        "invalid_node_id",
                        $"NodeId inválido para assinatura: '{rawNodeId}'.",
                        HttpStatusCodes.Status400BadRequest,
                        innerException: ex);
                }

                if (entry.MonitoredItems.TryGetValue(nodeIdStr, out var existing))
                {
                    existing.SamplingInterval = request.SamplingIntervalMs;
                    addedAny = true;
                    continue;
                }

                var item = new MonitoredItem(subscription.DefaultItem)
                {
                    DisplayName = entry.GetDisplayName(nodeIdStr),
                    StartNodeId = parsed,
                    AttributeId = Attributes.Value,
                    SamplingInterval = request.SamplingIntervalMs,
                    QueueSize = 1,
                    DiscardOldest = true
                };

                item.Notification += (monitoredItem, args) =>
                    OnMonitoredItemNotification(entry, nodeIdStr, monitoredItem, args);

                subscription.AddItem(item);
                entry.MonitoredItems[nodeIdStr] = item;
                addedAny = true;
            }

            if (addedAny)
            {
                await subscription.ApplyChangesAsync(cancellationToken);
            }
        }
        finally
        {
            entry.ReleaseSubscriptionLock();
        }
    }

    public async Task UnsubscribeTagsAsync(
        UnsubscribeTagsRequest request,
        CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        ArgumentNullException.ThrowIfNull(request);

        var entry = GetRequiredSession(request.SessionId);
        if (request.NodeIds is null || request.NodeIds.Count == 0)
        {
            return;
        }

        if (!await entry.TryAcquireSubscriptionLockAsync(cancellationToken))
        {
            return;
        }

        try
        {
            var subscription = entry.Subscription;
            if (subscription is null)
            {
                return;
            }

            var removedAny = false;
            foreach (var rawNodeId in request.NodeIds)
            {
                if (string.IsNullOrWhiteSpace(rawNodeId))
                {
                    continue;
                }

                var nodeIdStr = rawNodeId.Trim();
                if (entry.MonitoredItems.TryRemove(nodeIdStr, out var item))
                {
                    subscription.RemoveItem(item);
                    removedAny = true;
                }
            }

            if (removedAny)
            {
                await subscription.ApplyChangesAsync(cancellationToken);
            }
        }
        finally
        {
            entry.ReleaseSubscriptionLock();
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;

        var entries = _sessions.Values.ToArray();
        _sessions.Clear();

        foreach (var entry in entries)
        {
            await CloseSessionEntryAsync(entry, CancellationToken.None);
        }
    }

    private static async Task ProbeLdsAsync(
        string host,
        int port,
        int timeoutMs,
        ApplicationConfiguration config,
        ConcurrentBag<string> discoveredUrls,
        ConcurrentBag<string> errors,
        CancellationToken cancellationToken)
    {
        if (!await IsTcpPortOpenAsync(host, port, timeoutMs, cancellationToken))
        {
            return;
        }

        var ldsUrl = BuildOpcTcpUrl(host, port);
        using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        probeCts.CancelAfter(timeoutMs);

        await QueryFindServersOnOpenPortAsync(
            new Uri(ldsUrl),
            port,
            timeoutMs,
            config,
            discoveredUrls,
            errors,
            probeCts.Token);
    }

    private static async Task QueryFindServersOnOpenPortAsync(
        Uri discoveryUri,
        int port,
        int timeoutMs,
        ApplicationConfiguration config,
        ConcurrentBag<string> discoveredUrls,
        ConcurrentBag<string> errors,
        CancellationToken cancellationToken)
    {
        try
        {
            var endpointConfiguration = EndpointConfiguration.Create(config);
            endpointConfiguration.OperationTimeout = timeoutMs;

            using var client = await DiscoveryClient.CreateAsync(
                config,
                discoveryUri,
                endpointConfiguration,
                DiagnosticsMasks.None,
                cancellationToken);

            var apps = await client.FindServersAsync(null, cancellationToken);
            CollectApplicationDiscoveryUrls(apps, discoveredUrls);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            errors.Add($"FindServers ({port}): {ex.Message}");
        }
    }

    private static void CollectApplicationDiscoveryUrls(
        ApplicationDescriptionCollection? apps,
        ConcurrentBag<string> discoveredUrls)
    {
        if (apps is null)
        {
            return;
        }

        foreach (var app in apps)
        {
            if (app.DiscoveryUrls is null)
            {
                continue;
            }

            foreach (var url in app.DiscoveryUrls)
            {
                if (!string.IsNullOrWhiteSpace(url))
                {
                    discoveredUrls.Add(url);
                }
            }
        }
    }

    private static void CollectEndpointDiscoveryUrls(
        EndpointDescriptionCollection endpoints,
        ConcurrentBag<string> discoveredUrls)
    {
        foreach (var ep in endpoints)
        {
            if (!string.IsNullOrWhiteSpace(ep.EndpointUrl))
            {
                discoveredUrls.Add(ep.EndpointUrl);
            }

            if (ep.Server?.DiscoveryUrls is null)
            {
                continue;
            }

            foreach (var url in ep.Server.DiscoveryUrls)
            {
                if (!string.IsNullOrWhiteSpace(url))
                {
                    discoveredUrls.Add(url);
                }
            }
        }
    }

    private static async Task ProbeEndpointsAsync(
        string host,
        string endpointUrl,
        int timeoutMs,
        ApplicationConfiguration config,
        ConcurrentBag<DiscoveredEndpointBundle> target,
        ConcurrentBag<string>? discoveredUrls,
        ConcurrentBag<string> errors,
        bool queryFindServers,
        CancellationToken cancellationToken)
    {
        if (!Uri.TryCreate(endpointUrl, UriKind.Absolute, out var uri))
        {
            return;
        }

        var port = uri.Port > 0 ? uri.Port : DefaultLdsPort;
        var sw = Stopwatch.StartNew();

        if (!await IsTcpPortOpenAsync(host, port, timeoutMs, cancellationToken))
        {
            return;
        }

        using var probeCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        probeCts.CancelAfter(timeoutMs);

        var findServersQueried = false;
        try
        {
            var endpointConfiguration = EndpointConfiguration.Create(config);
            endpointConfiguration.OperationTimeout = timeoutMs;

            using var client = await DiscoveryClient.CreateAsync(
                config,
                uri,
                endpointConfiguration,
                DiagnosticsMasks.None,
                probeCts.Token);

            var endpointsResponse = await client.GetEndpointsAsync(
                requestHeader: null,
                endpointUrl: uri.AbsoluteUri,
                localeIds: null,
                profileUris: null,
                ct: probeCts.Token);
            var endpoints = endpointsResponse?.Endpoints;
            sw.Stop();

            if (endpoints is { Count: > 0 })
            {
                target.Add(new DiscoveredEndpointBundle(endpointUrl, sw.ElapsedMilliseconds, endpoints));

                if (discoveredUrls is not null)
                {
                    CollectEndpointDiscoveryUrls(endpoints, discoveredUrls);
                }
            }

            if (queryFindServers && discoveredUrls is not null)
            {
                findServersQueried = true;
                try
                {
                    var apps = await client.FindServersAsync(null, probeCts.Token);
                    CollectApplicationDiscoveryUrls(apps, discoveredUrls);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    errors.Add($"FindServers ({port}): {ex.Message}");
                }
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            errors.Add($"{endpointUrl}: {ex.Message}");

            if (queryFindServers && !findServersQueried && discoveredUrls is not null && !probeCts.IsCancellationRequested)
            {
                await QueryFindServersOnOpenPortAsync(
                    uri,
                    port,
                    timeoutMs,
                    config,
                    discoveredUrls,
                    errors,
                    probeCts.Token);
            }
        }
    }

    private static async Task<bool> IsTcpPortOpenAsync(
        string host,
        int port,
        int timeoutMs,
        CancellationToken cancellationToken)
    {
        using var tcp = new TcpClient();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(Math.Min(timeoutMs, 2500));

        try
        {
            await tcp.ConnectAsync(host, port, cts.Token);
            return true;
        }
        catch (Exception ex) when (ex is SocketException or OperationCanceledException or ObjectDisposedException)
        {
            return false;
        }
    }

    private static List<DiscoveredServerDto> ConsolidateServers(
        string host,
        ConcurrentBag<DiscoveredEndpointBundle> bundles)
    {
        var grouped = new Dictionary<string, ServerAccumulator>(StringComparer.OrdinalIgnoreCase);

        foreach (var bundle in bundles)
        {
            foreach (var ep in bundle.Endpoints)
            {
                if (ep.Server?.ApplicationType == ApplicationType.DiscoveryServer)
                {
                    continue;
                }

                var appUri = ep.Server?.ApplicationUri;
                var normalizedEpUrl = RewriteUrlHost(
                    ep.EndpointUrl ?? bundle.ProbedUrl,
                    host,
                    Uri.TryCreate(bundle.ProbedUrl, UriKind.Absolute, out var probedUri) && probedUri.Port > 0
                        ? probedUri.Port
                        : DefaultLdsPort);

                var dedupeKey = !string.IsNullOrWhiteSpace(appUri)
                    ? appUri.Trim()
                    : normalizedEpUrl;

                if (!grouped.TryGetValue(dedupeKey, out var acc))
                {
                    acc = new ServerAccumulator(
                        Key: dedupeKey,
                        Name: !string.IsNullOrWhiteSpace(ep.Server?.ApplicationName?.Text)
                            ? ep.Server.ApplicationName.Text
                            : normalizedEpUrl,
                        ApplicationUri: appUri,
                        ProductUri: ep.Server?.ProductUri,
                        PrimaryEndpointUrl: normalizedEpUrl,
                        LatencyMs: bundle.LatencyMs);
                    grouped[dedupeKey] = acc;
                }
                else
                {
                    if (bundle.LatencyMs < acc.LatencyMs)
                    {
                        acc.LatencyMs = bundle.LatencyMs;
                    }

                    if (string.IsNullOrWhiteSpace(acc.ProductUri) && !string.IsNullOrWhiteSpace(ep.Server?.ProductUri))
                    {
                        acc.ProductUri = ep.Server.ProductUri;
                    }

                    if (string.Equals(acc.Name, acc.PrimaryEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
                        !string.IsNullOrWhiteSpace(ep.Server?.ApplicationName?.Text))
                    {
                        acc.Name = ep.Server.ApplicationName.Text;
                    }
                }

                var endpointInfo = MapEndpointInfo(ep, normalizedEpUrl);
                acc.AddEndpoint(endpointInfo);
            }
        }

        var servers = new List<DiscoveredServerDto>(grouped.Count);
        foreach (var acc in grouped.Values.OrderBy(a => a.Name, StringComparer.OrdinalIgnoreCase))
        {
            var pathCoveredEndpoints = new HashSet<(int Port, OpcUaSecurityMode Mode, string PolicyUri)>();
            foreach (var ep in acc.Endpoints)
            {
                if (HasEndpointPath(ep.EndpointUrl))
                {
                    pathCoveredEndpoints.Add((
                        ExtractEndpointPort(ep.EndpointUrl),
                        ep.SecurityMode,
                        ep.SecurityPolicyUri.ToUpperInvariant()));
                }
            }

            var endpoints = acc.Endpoints
                .Where(e => HasEndpointPath(e.EndpointUrl) ||
                            !pathCoveredEndpoints.Contains((
                                ExtractEndpointPort(e.EndpointUrl),
                                e.SecurityMode,
                                e.SecurityPolicyUri.ToUpperInvariant())))
                .OrderByDescending(e => e.SecurityLevel)
                .ThenByDescending(e => e.SecurityMode)
                .ThenByDescending(e => HasEndpointPath(e.EndpointUrl))
                .ThenBy(e => e.SecurityPolicyName, StringComparer.OrdinalIgnoreCase)
                .ThenBy(e => e.EndpointUrl, StringComparer.OrdinalIgnoreCase)
                .ToArray();

            var requiresCredentials = endpoints.Length > 0 &&
                !endpoints.Any(e => e.UserTokenTypes.Contains(OpcUaUserTokenType.Anonymous));

            var descriptionParts = new List<string>();
            if (!string.IsNullOrWhiteSpace(acc.ProductUri))
            {
                descriptionParts.Add(acc.ProductUri);
            }

            descriptionParts.Add($"{endpoints.Length} endpoint(s) OPC UA");

            servers.Add(new DiscoveredServerDto
            {
                Id = $"ua-{ComputeShortHash(acc.Key)}",
                Protocol = OpcProtocol.OpcUa,
                Name = acc.Name,
                Host = host,
                EndpointOrProgId = endpoints.FirstOrDefault()?.EndpointUrl ?? acc.PrimaryEndpointUrl,
                ApplicationUri = acc.ApplicationUri,
                OpcSpecifications = ["UA 1.05"],
                Endpoints = endpoints,
                RequiresCredentialsHint = requiresCredentials,
                Description = string.Join(" · ", descriptionParts),
                Reachable = true,
                LatencyMs = acc.LatencyMs
            });
        }

        return servers;
    }

    private static OpcUaEndpointInfo MapEndpointInfo(EndpointDescription ep, string normalizedUrl)
    {
        var tokenTypes = new List<OpcUaUserTokenType>();
        if (ep.UserIdentityTokens is not null)
        {
            foreach (var token in ep.UserIdentityTokens)
            {
                var mapped = token.TokenType switch
                {
                    UserTokenType.Anonymous => OpcUaUserTokenType.Anonymous,
                    UserTokenType.UserName => OpcUaUserTokenType.UserName,
                    UserTokenType.Certificate => OpcUaUserTokenType.Certificate,
                    _ => (OpcUaUserTokenType?)null
                };

                if (mapped.HasValue && !tokenTypes.Contains(mapped.Value))
                {
                    tokenTypes.Add(mapped.Value);
                }
            }
        }

        return new OpcUaEndpointInfo
        {
            EndpointUrl = normalizedUrl,
            SecurityMode = MapSecurityMode(ep.SecurityMode),
            SecurityPolicyUri = ep.SecurityPolicyUri ?? SecurityPolicies.None,
            SecurityPolicyName = ExtractPolicyShortName(ep.SecurityPolicyUri),
            UserTokenTypes = tokenTypes,
            SecurityLevel = ep.SecurityLevel
        };
    }

    private static EndpointDescription? SelectEndpoint(
        EndpointDescriptionCollection endpoints,
        ServerConnectionRequest request)
    {
        var candidates = endpoints
            .Where(ep => ep.Server?.ApplicationType != ApplicationType.DiscoveryServer)
            .ToList();

        if (candidates.Count == 0)
        {
            candidates = endpoints.ToList();
        }

        // Filter by requested SecurityMode if explicitly specified
        if (request.SecurityMode.HasValue)
        {
            var desiredMode = MapToMessageSecurityMode(request.SecurityMode.Value);
            candidates = candidates.Where(ep => ep.SecurityMode == desiredMode).ToList();
        }

        // Filter by requested SecurityPolicy if explicitly specified
        if (!string.IsNullOrWhiteSpace(request.SecurityPolicy))
        {
            var requestedPolicy = request.SecurityPolicy.Trim();
            candidates = candidates.Where(ep =>
                string.Equals(ep.SecurityPolicyUri, requestedPolicy, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(ExtractPolicyShortName(ep.SecurityPolicyUri), requestedPolicy, StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        if (candidates.Count == 0)
        {
            return null;
        }

        // Prefer endpoints that advertise the requested UserTokenType
        var desiredToken = request.AuthMode switch
        {
            OpcAuthMode.UserName => UserTokenType.UserName,
            OpcAuthMode.Certificate => UserTokenType.Certificate,
            _ => UserTokenType.Anonymous
        };

        var tokenMatches = candidates
            .Where(ep => ep.UserIdentityTokens is not null &&
                         ep.UserIdentityTokens.Any(t => t.TokenType == desiredToken))
            .ToList();

        var pool = tokenMatches.Count > 0 ? tokenMatches : candidates;

        // If no security mode/policy was specified:
        // - For UserName or Certificate, prefer highest security endpoint if available
        // - For Anonymous, prefer None if available (avoids unnecessary mutual-trust friction), otherwise highest security
        if (!request.SecurityMode.HasValue && string.IsNullOrWhiteSpace(request.SecurityPolicy))
        {
            if (request.AuthMode == OpcAuthMode.Anonymous)
            {
                var noneEndpoint = pool.FirstOrDefault(ep => ep.SecurityMode == MessageSecurityMode.None);
                if (noneEndpoint is not null)
                {
                    return noneEndpoint;
                }
            }

            return pool.OrderByDescending(ep => ep.SecurityLevel).First();
        }

        return pool.OrderByDescending(ep => ep.SecurityLevel).First();
    }

    private async Task ValidateServerCertificateAsync(
        ApplicationConfiguration sessionConfig,
        byte[] serverCertificateBytes,
        bool autoAcceptUntrusted,
        CancellationToken cancellationToken)
    {
        using var serverCert = X509CertificateLoader.LoadCertificate(serverCertificateBytes);
        try
        {
            await sessionConfig.CertificateValidator.ValidateAsync(serverCert, cancellationToken);
        }
        catch (ServiceResultException srex) when (
            srex.StatusCode == OpcStatusCodes.BadCertificateUntrusted ||
            srex.StatusCode == OpcStatusCodes.BadCertificateChainIncomplete)
        {
            if (autoAcceptUntrusted)
            {
                return;
            }

            await _certificateService.SaveRejectedCertificateAsync(serverCert, cancellationToken);

            throw new OpcOperationException(
                "opcua_certificate_untrusted",
                $"Certificado do servidor OPC UA '{serverCert.Subject}' (Thumbprint {serverCert.Thumbprint}) não está na lista de confiáveis.",
                HttpStatusCodes.Status403Forbidden,
                "O certificado foi salvo em data/pki/rejected/. Aprove-o na tela de Certificados ou habilite AutoAcceptUntrustedCertificate.",
                srex);
        }
    }

    private async Task TryPersistRejectedCertFromEndpointAsync(
        EndpointDescription endpoint,
        bool autoAcceptUntrusted,
        ServiceResultException srex,
        CancellationToken cancellationToken)
    {
        if (autoAcceptUntrusted ||
            endpoint.ServerCertificate is not { Length: > 0 } ||
            (srex.StatusCode != OpcStatusCodes.BadCertificateUntrusted &&
             srex.StatusCode != OpcStatusCodes.BadCertificateChainIncomplete))
        {
            return;
        }

        try
        {
            using var serverCert = X509CertificateLoader.LoadCertificate(endpoint.ServerCertificate);
            await _certificateService.SaveRejectedCertificateAsync(serverCert, cancellationToken);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            HubLog.RejectedCertificateSaveError(_logger, ex);
        }
    }

    private async Task<IUserIdentity> BuildUserIdentityAsync(
        ServerConnectionRequest request,
        ApplicationConfiguration sessionConfig,
        CancellationToken cancellationToken)
    {
        switch (request.AuthMode)
        {
            case OpcAuthMode.Anonymous:
            case OpcAuthMode.WindowsDefault:
                return new UserIdentity(new AnonymousIdentityToken());

            case OpcAuthMode.UserName:
            case OpcAuthMode.WindowsCredentials:
                if (request.Credentials is null || string.IsNullOrWhiteSpace(request.Credentials.Username))
                {
                    throw new OpcOperationException(
                        "missing_credentials",
                        "Autenticação por usuário/senha exige informar o nome de usuário.",
                        HttpStatusCodes.Status400BadRequest);
                }

                var userName = string.IsNullOrWhiteSpace(request.Credentials.Domain)
                    ? request.Credentials.Username
                    : $"{request.Credentials.Domain}\\{request.Credentials.Username}";

                return new UserIdentity(userName, Encoding.UTF8.GetBytes(request.Credentials.Password ?? string.Empty));

            case OpcAuthMode.Certificate:
                var ownCert = await sessionConfig.SecurityConfiguration.ApplicationCertificate.FindAsync(
                    needPrivateKey: true,
                    applicationUri: null,
                    telemetry: _certificateService.Telemetry,
                    ct: cancellationToken)
                    ?? throw new OpcOperationException(
                        "missing_client_certificate",
                        "Certificado próprio da aplicação com chave privada não encontrado.",
                        HttpStatusCodes.Status500InternalServerError);

                return new UserIdentity(ownCert);

            default:
                throw new OpcOperationException(
                    "unsupported_auth_mode",
                    $"Modo de autenticação OPC UA não suportado: '{request.AuthMode}'.",
                    HttpStatusCodes.Status400BadRequest);
        }
    }

    private static async Task EnrichBrowseAttributesBatchedAsync(
        UaSession session,
        List<(ReferenceDescription Ref, NodeId NodeId)> resolvedRefs,
        Dictionary<int, string?> descriptions,
        Dictionary<int, string?> dataTypes,
        Dictionary<int, string?> accessLevels,
        CancellationToken cancellationToken)
    {
        var readIds = new ReadValueIdCollection();
        var map = new List<(int RefIndex, uint AttributeId)>();

        for (var i = 0; i < resolvedRefs.Count; i++)
        {
            var (reference, nodeId) = resolvedRefs[i];
            readIds.Add(new ReadValueId { NodeId = nodeId, AttributeId = Attributes.Description });
            map.Add((i, Attributes.Description));

            if (reference.NodeClass == NodeClass.Variable)
            {
                readIds.Add(new ReadValueId { NodeId = nodeId, AttributeId = Attributes.DataType });
                map.Add((i, Attributes.DataType));

                readIds.Add(new ReadValueId { NodeId = nodeId, AttributeId = Attributes.AccessLevel });
                map.Add((i, Attributes.AccessLevel));
            }
        }

        if (readIds.Count == 0)
        {
            return;
        }

        try
        {
            var response = await session.ReadAsync(
                requestHeader: null,
                maxAge: 0,
                timestampsToReturn: TimestampsToReturn.Neither,
                nodesToRead: readIds,
                ct: cancellationToken);

            for (var i = 0; i < response.Results.Count && i < map.Count; i++)
            {
                var dv = response.Results[i];
                if (StatusCode.IsBad(dv.StatusCode) || dv.Value is null)
                {
                    continue;
                }

                var (refIndex, attrId) = map[i];
                switch (attrId)
                {
                    case Attributes.Description:
                        if (dv.Value is LocalizedText lt && !string.IsNullOrWhiteSpace(lt.Text))
                        {
                            descriptions[refIndex] = lt.Text;
                        }
                        break;

                    case Attributes.DataType:
                        if (dv.Value is NodeId dtNodeId)
                        {
                            dataTypes[refIndex] = FormatDataType(dtNodeId);
                        }
                        break;

                    case Attributes.AccessLevel:
                        if (dv.Value is byte accessByte)
                        {
                            accessLevels[refIndex] = FormatAccessLevel(accessByte);
                        }
                        break;
                }
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Attribute enrichment is best-effort; never fail the entire browse.
        }
    }

    private static async Task EnrichHasChildrenBatchedAsync(
        UaSession session,
        List<(ReferenceDescription Ref, NodeId NodeId)> resolvedRefs,
        Dictionary<int, bool> hasChildrenMap,
        CancellationToken cancellationToken)
    {
        var probes = new BrowseDescriptionCollection(resolvedRefs.Count);
        for (var i = 0; i < resolvedRefs.Count; i++)
        {
            probes.Add(new BrowseDescription
            {
                NodeId = resolvedRefs[i].NodeId,
                BrowseDirection = BrowseDirection.Forward,
                ReferenceTypeId = ReferenceTypeIds.HierarchicalReferences,
                IncludeSubtypes = true,
                NodeClassMask = (uint)(NodeClass.Object | NodeClass.Variable | NodeClass.Method | NodeClass.View),
                ResultMask = (uint)BrowseResultMask.None
            });
        }

        try
        {
            var response = await session.BrowseAsync(
                requestHeader: null,
                view: null,
                requestedMaxReferencesPerNode: 1,
                nodesToBrowse: probes,
                ct: cancellationToken);

            var continuationPointsToRelease = new ByteStringCollection();
            for (var i = 0; i < response.Results.Count && i < resolvedRefs.Count; i++)
            {
                var result = response.Results[i];
                hasChildrenMap[i] = StatusCode.IsGood(result.StatusCode) &&
                                    result.References is { Count: > 0 };

                if (result.ContinuationPoint is { Length: > 0 })
                {
                    continuationPointsToRelease.Add(result.ContinuationPoint);
                }
            }

            if (continuationPointsToRelease.Count > 0)
            {
                await session.BrowseNextAsync(
                    requestHeader: null,
                    releaseContinuationPoints: true,
                    continuationPoints: continuationPointsToRelease,
                    ct: cancellationToken);
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Fallback heuristic if server rejects batched HasChildren probe
            for (var i = 0; i < resolvedRefs.Count; i++)
            {
                var nc = resolvedRefs[i].Ref.NodeClass;
                hasChildrenMap[i] = nc is NodeClass.Object or NodeClass.View;
            }
        }
    }

    private void OnMonitoredItemNotification(
        OpcUaSessionEntry entry,
        string nodeIdStr,
        MonitoredItem monitoredItem,
        MonitoredItemNotificationEventArgs args)
    {
        if (args.NotificationValue is not MonitoredItemNotification notification)
        {
            return;
        }

        var dto = MapDataValue(entry, nodeIdStr, notification.Value, monitoredItem.DisplayName);
        var batch = new[] { dto };

        TagValuesPublished?.Invoke(batch);
        _ = BroadcastTagValuesAsync(batch);
    }

    private void OnSessionKeepAlive(OpcUaSessionEntry entry, UaSession session, KeepAliveEventArgs e)
    {
        if (e.Status is null || ServiceResult.IsGood(e.Status))
        {
            if (entry.Snapshot.State != ServerSessionState.Connected)
            {
                var recovered = entry.Snapshot with
                {
                    State = ServerSessionState.Connected,
                    LastError = null
                };
                entry.UpdateSnapshot(recovered);
                _ = BroadcastSessionStateAsync(recovered);
            }

            return;
        }

        HubLog.OpcUaSessionKeepAliveFault(_logger, entry.SessionId, e.Status.ToString());
        var faulted = entry.Snapshot with
        {
            State = ServerSessionState.Faulted,
            LastError = e.Status.ToString()
        };
        entry.UpdateSnapshot(faulted);
        _ = BroadcastSessionStateAsync(faulted);
    }

    private async Task BroadcastTagValuesAsync(TagValueDto[] values)
    {
        try
        {
            await _hubContext.Clients.All.SendAsync(OpcRealtimeHub.TagValuesUpdatedEvent, values);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            HubLog.SignalRBroadcastFailed(_logger, OpcRealtimeHub.TagValuesUpdatedEvent, ex);
        }
    }

    private async Task BroadcastSessionStateAsync(ServerSessionDto session)
    {
        try
        {
            await _hubContext.Clients.All.SendAsync(OpcRealtimeHub.SessionStateChangedEvent, session);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            HubLog.SignalRBroadcastFailed(_logger, OpcRealtimeHub.SessionStateChangedEvent, ex);
        }
    }

    private OpcUaSessionEntry GetRequiredSession(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId) || !_sessions.TryGetValue(sessionId, out var entry))
        {
            throw new OpcOperationException(
                "session_not_found",
                $"Sessão OPC UA '{sessionId}' não encontrada.",
                HttpStatusCodes.Status404NotFound);
        }

        return entry;
    }

    private static async Task CloseSessionEntryAsync(OpcUaSessionEntry entry, CancellationToken cancellationToken)
    {
        var lockAcquired = await entry.AcquireForCloseAsync();
        try
        {
            if (entry.Subscription is not null)
            {
                try
                {
                    await entry.Subscription.DeleteAsync(silent: true, ct: cancellationToken);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    // Best-effort subscription cleanup during disconnect.
                }

                entry.Subscription = null;
            }

            if (entry.Session.Connected)
            {
                await entry.Session.CloseAsync(closeChannel: true, ct: cancellationToken);
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            // Best-effort session close.
        }
        finally
        {
            if (lockAcquired)
            {
                entry.ReleaseSubscriptionLock();
            }

            entry.Dispose();
        }
    }

    private static TagValueDto MapDataValue(
        OpcUaSessionEntry entry,
        string nodeId,
        DataValue dataValue,
        string? explicitDisplayName = null)
    {
        var quality = StatusCode.IsGood(dataValue.StatusCode)
            ? OpcQualityCategory.Good
            : StatusCode.IsUncertain(dataValue.StatusCode)
                ? OpcQualityCategory.Uncertain
                : OpcQualityCategory.Bad;

        var statusName = OpcStatusCodes.GetBrowseName(dataValue.StatusCode.Code);
        var formattedStatus = string.IsNullOrWhiteSpace(statusName)
            ? $"0x{dataValue.StatusCode.Code:X8}"
            : $"{statusName} (0x{dataValue.StatusCode.Code:X8})";

        DateTimeOffset? sourceTimestamp = dataValue.SourceTimestamp != DateTime.MinValue
            ? new DateTimeOffset(DateTime.SpecifyKind(dataValue.SourceTimestamp, DateTimeKind.Utc))
            : null;

        var serverTimestamp = dataValue.ServerTimestamp != DateTime.MinValue
            ? new DateTimeOffset(DateTime.SpecifyKind(dataValue.ServerTimestamp, DateTimeKind.Utc))
            : DateTimeOffset.UtcNow;

        var rawType = dataValue.WrappedValue.TypeInfo is { BuiltInType: not BuiltInType.Null } ti
            ? ti.BuiltInType.ToString()
            : dataValue.Value?.GetType().Name;

        return new TagValueDto
        {
            SessionId = entry.SessionId,
            NodeId = nodeId,
            DisplayName = !string.IsNullOrWhiteSpace(explicitDisplayName)
                ? explicitDisplayName
                : entry.GetDisplayName(nodeId),
            Value = FormatValue(dataValue.Value),
            RawType = rawType,
            Quality = quality,
            StatusCode = formattedStatus,
            SourceTimestampUtc = sourceTimestamp,
            ServerTimestampUtc = serverTimestamp,
            Protocol = OpcProtocol.OpcUa
        };
    }

    internal static string? FormatValue(object? value)
    {
        if (value is null)
        {
            return null;
        }

        if (value is byte[] bytes)
        {
            return Convert.ToBase64String(bytes);
        }

        if (value is Array array)
        {
            var elements = new List<string>(Math.Min(array.Length, 32));
            foreach (var element in array)
            {
                if (elements.Count >= 32)
                {
                    break;
                }

                elements.Add(FormatScalar(element));
            }

            var suffix = array.Length > 32 ? $", ... ({array.Length} itens)" : string.Empty;
            return $"[{string.Join(", ", elements)}{suffix}]";
        }

        return FormatScalar(value);
    }

    private static string FormatScalar(object? value)
    {
        return value switch
        {
            null => string.Empty,
            LocalizedText lt => lt.Text ?? string.Empty,
            QualifiedName qn => qn.ToString(),
            DateTime dt => dt.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
            IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture),
            _ => value.ToString() ?? string.Empty
        };
    }

    private static BrowseNodeClass MapNodeClass(ReferenceDescription reference)
    {
        return reference.NodeClass switch
        {
            NodeClass.Variable => BrowseNodeClass.Variable,
            NodeClass.Method => BrowseNodeClass.Method,
            NodeClass.Object => reference.TypeDefinition == ObjectTypeIds.FolderType
                ? BrowseNodeClass.Folder
                : BrowseNodeClass.Object,
            _ => BrowseNodeClass.Other
        };
    }

    private static string FormatDataType(NodeId dataTypeNodeId)
    {
        var builtIn = TypeInfo.GetBuiltInType(dataTypeNodeId);
        if (builtIn != BuiltInType.Null)
        {
            return builtIn.ToString();
        }

        if (dataTypeNodeId.NamespaceIndex == 0 && dataTypeNodeId.IdType == IdType.Numeric)
        {
            var name = DataTypes.GetBrowseName(unchecked((int)(uint)dataTypeNodeId.Identifier));
            if (!string.IsNullOrWhiteSpace(name))
            {
                return name;
            }
        }

        return dataTypeNodeId.ToString();
    }

    private static string FormatAccessLevel(byte accessLevel)
    {
        var canRead = (accessLevel & AccessLevels.CurrentRead) != 0;
        var canWrite = (accessLevel & AccessLevels.CurrentWrite) != 0;

        return (canRead, canWrite) switch
        {
            (true, true) => "Read/Write",
            (true, false) => "Read",
            (false, true) => "Write",
            _ => "None"
        };
    }

    private static OpcUaSecurityMode MapSecurityMode(MessageSecurityMode mode)
    {
        return mode switch
        {
            MessageSecurityMode.Sign => OpcUaSecurityMode.Sign,
            MessageSecurityMode.SignAndEncrypt => OpcUaSecurityMode.SignAndEncrypt,
            _ => OpcUaSecurityMode.None
        };
    }

    private static MessageSecurityMode MapToMessageSecurityMode(OpcUaSecurityMode mode)
    {
        return mode switch
        {
            OpcUaSecurityMode.Sign => MessageSecurityMode.Sign,
            OpcUaSecurityMode.SignAndEncrypt => MessageSecurityMode.SignAndEncrypt,
            _ => MessageSecurityMode.None
        };
    }

    private static string ExtractPolicyShortName(string? policyUri)
    {
        if (string.IsNullOrWhiteSpace(policyUri))
        {
            return "None";
        }

        var hashIndex = policyUri.LastIndexOf('#');
        return hashIndex >= 0 && hashIndex < policyUri.Length - 1
            ? policyUri[(hashIndex + 1)..]
            : policyUri;
    }

    private static int[] NormalizePorts(int[]? ports)
    {
        var source = ports is { Length: > 0 } ? ports : IpScanRequest.CreateDefaultUaPorts();
        var filtered = source
            .Where(p => p is >= 1 and <= 65535)
            .Distinct()
            .Take(32)
            .ToArray();

        return filtered.Length > 0 ? filtered : IpScanRequest.CreateDefaultUaPorts();
    }

    private static string BuildOpcTcpUrl(string host, int port)
    {
        var formattedHost = host.Contains(':', StringComparison.Ordinal) && !host.StartsWith('[')
            ? $"[{host}]"
            : host;

        return $"opc.tcp://{formattedHost}:{port}";
    }

    private static bool HasEndpointPath(string? endpointUrl)
    {
        if (string.IsNullOrWhiteSpace(endpointUrl) ||
            !Uri.TryCreate(endpointUrl, UriKind.Absolute, out var uri))
        {
            return false;
        }

        return !string.IsNullOrEmpty(uri.AbsolutePath) &&
               !string.Equals(uri.AbsolutePath, "/", StringComparison.Ordinal);
    }

    private static int ExtractEndpointPort(string? endpointUrl)
    {
        return !string.IsNullOrWhiteSpace(endpointUrl) &&
               Uri.TryCreate(endpointUrl, UriKind.Absolute, out var uri) &&
               uri.Port > 0
            ? uri.Port
            : DefaultLdsPort;
    }

    private static string RewriteUrlHost(string url, string targetHost, int fallbackPort)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri))
        {
            return BuildOpcTcpUrl(targetHost, fallbackPort);
        }

        var builder = new UriBuilder(uri)
        {
            Host = targetHost,
            Port = uri.Port > 0 ? uri.Port : fallbackPort
        };

        return builder.Uri.AbsoluteUri.TrimEnd('/');
    }

    private static string ComputeShortHash(string input)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(input));
        return Convert.ToHexString(hash)[..12].ToLowerInvariant();
    }

    private static string? BuildOpcUaErrorHint(ServiceResultException srex)
    {
        if (srex.StatusCode == OpcStatusCodes.BadCertificateUntrusted)
        {
            return "Aprove o certificado do servidor na aba Certificados (Rejeitados) ou marque AutoAcceptUntrustedCertificate.";
        }

        if (srex.StatusCode == OpcStatusCodes.BadUserAccessDenied ||
            srex.StatusCode == OpcStatusCodes.BadIdentityTokenRejected ||
            srex.StatusCode == OpcStatusCodes.BadIdentityTokenInvalid)
        {
            return "Verifique o usuário, senha e modo de autenticação aceitos pelo endpoint OPC UA.";
        }

        if (srex.StatusCode == OpcStatusCodes.BadSecurityChecksFailed)
        {
            return "O servidor pode não confiar ainda no certificado deste cliente. Exporte o certificado próprio (.der) e confie-o no servidor OPC UA.";
        }

        return null;
    }

    private sealed record DiscoveredEndpointBundle(
        string ProbedUrl,
        long LatencyMs,
        EndpointDescriptionCollection Endpoints);

    private sealed class ServerAccumulator(
        string Key,
        string Name,
        string? ApplicationUri,
        string? ProductUri,
        string PrimaryEndpointUrl,
        long LatencyMs)
    {
        private readonly HashSet<string> _endpointKeys = new(StringComparer.OrdinalIgnoreCase);

        public string Key { get; } = Key;
        public string Name { get; set; } = Name;
        public string? ApplicationUri { get; } = ApplicationUri;
        public string? ProductUri { get; set; } = ProductUri;
        public string PrimaryEndpointUrl { get; } = PrimaryEndpointUrl;
        public long LatencyMs { get; set; } = LatencyMs;
        public List<OpcUaEndpointInfo> Endpoints { get; } = [];

        public void AddEndpoint(OpcUaEndpointInfo ep)
        {
            var epKey = $"{ep.EndpointUrl}|{ep.SecurityMode}|{ep.SecurityPolicyUri}";
            if (_endpointKeys.Add(epKey))
            {
                Endpoints.Add(ep);
            }
        }
    }

    private sealed class OpcUaSessionEntry : IDisposable
    {
        private readonly ConcurrentDictionary<string, string> _displayNames = new(StringComparer.Ordinal);
        private readonly SemaphoreSlim _subscriptionLock = new(1, 1);
        private ServerSessionDto _snapshot;
        private int _closing;
        private int _disposed;

        public OpcUaSessionEntry(string sessionId, UaSession session, ServerSessionDto initialSnapshot)
        {
            SessionId = sessionId;
            Session = session;
            _snapshot = initialSnapshot;
        }

        public string SessionId { get; }
        public UaSession Session { get; }
        public Subscription? Subscription { get; set; }
        public ConcurrentDictionary<string, MonitoredItem> MonitoredItems { get; } = new(StringComparer.Ordinal);

        public ServerSessionDto Snapshot => Volatile.Read(ref _snapshot);

        public void UpdateSnapshot(ServerSessionDto snapshot) => Volatile.Write(ref _snapshot, snapshot);

        public async Task<bool> TryAcquireSubscriptionLockAsync(CancellationToken cancellationToken)
        {
            if (Volatile.Read(ref _closing) != 0 || Volatile.Read(ref _disposed) != 0)
            {
                return false;
            }

            try
            {
                await _subscriptionLock.WaitAsync(cancellationToken);
            }
            catch (ObjectDisposedException)
            {
                return false;
            }

            if (Volatile.Read(ref _closing) != 0 || Volatile.Read(ref _disposed) != 0)
            {
                ReleaseSubscriptionLock();
                return false;
            }

            return true;
        }

        public async Task<bool> AcquireForCloseAsync()
        {
            Interlocked.Exchange(ref _closing, 1);
            if (Volatile.Read(ref _disposed) != 0)
            {
                return false;
            }

            try
            {
                await _subscriptionLock.WaitAsync(CancellationToken.None);
                return true;
            }
            catch (ObjectDisposedException)
            {
                return false;
            }
        }

        public void ReleaseSubscriptionLock()
        {
            try
            {
                _subscriptionLock.Release();
            }
            catch (ObjectDisposedException)
            {
                // Disposed concurrently.
            }
        }

        public void RememberDisplayName(string nodeId, string displayName)
        {
            if (!string.IsNullOrWhiteSpace(nodeId) && !string.IsNullOrWhiteSpace(displayName))
            {
                _displayNames[nodeId] = displayName;
            }
        }

        public string GetDisplayName(string nodeId) =>
            _displayNames.TryGetValue(nodeId, out var name) ? name : nodeId;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0)
            {
                return;
            }

            Interlocked.Exchange(ref _closing, 1);

            try
            {
                Session.Dispose();
            }
            catch (ObjectDisposedException)
            {
                // Already disposed.
            }

            _subscriptionLock.Dispose();
        }
    }
}
