using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.WorkerClassic.Com;

namespace IaOpcClient.WorkerClassic.Engines;

internal sealed class OpcAeEngine(
    RegFreeComActivator regFreeActivator,
    OpcEnumScanner scanner,
    IpcStdoutWriter stdoutWriter) : IAsyncDisposable
{
    internal const string AreaBrowserNotImplementedMessage =
        "Este servidor OPC A&E não implementa navegação de áreas (CreateAreaBrowser / E_NOTIMPL). " +
        "Você pode assinar todos os alarmes normalmente na tela Alarmes (A&E) deixando o filtro de áreas vazio.";

    private readonly ConcurrentDictionary<string, AeSession> _sessions = new(StringComparer.Ordinal);
    private int _nextSubscriptionHandle;
    private int _disposed;

    public Task<ServerSessionDto> ConnectAsync(
        ServerConnectionRequest request,
        string? requestedSessionId,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);

        return Task.Run(() => ConnectSynchronously(request, requestedSessionId), cancellationToken);
    }

    public Task<object> DisconnectAsync(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            throw new ArgumentException("sessionId é obrigatório.", nameof(sessionId));
        }

        if (_sessions.TryRemove(sessionId.Trim(), out var session))
        {
            session.Dispose();
            return Task.FromResult<object>(new { sessionId = session.SessionId, disconnected = true });
        }

        return Task.FromResult<object>(new { sessionId = sessionId.Trim(), disconnected = false });
    }

    public Task<BrowseResponse> BrowseAreasAsync(BrowseRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var session = GetRequiredSession(request.SessionId);
        return Task.Run(() => BrowseAreasSynchronously(session, request), cancellationToken);
    }

    public Task<object> SubscribeAsync(SubscribeAlarmsRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var session = GetRequiredSession(request.SessionId);
        return Task.Run<object>(() => SubscribeSynchronously(session, request), cancellationToken);
    }

    public Task<object> UnsubscribeAsync(string sessionId)
    {
        var session = GetRequiredSession(sessionId);
        lock (session.ComLock)
        {
            session.ReleaseSubscriptionLocked();
        }

        return Task.FromResult<object>(new { sessionId = session.SessionId, subscribed = false });
    }

    public ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return ValueTask.CompletedTask;
        }

        var sessions = _sessions.Values.ToArray();
        _sessions.Clear();

        foreach (var session in sessions)
        {
            session.Dispose();
        }

        return ValueTask.CompletedTask;
    }

    private AeSession GetRequiredSession(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            throw new ArgumentException("sessionId é obrigatório.", nameof(sessionId));
        }

        if (!_sessions.TryGetValue(sessionId.Trim(), out var session))
        {
            throw new KeyNotFoundException($"Sessão OPC A&E '{sessionId}' não encontrada ou já desconectada.");
        }

        return session;
    }

    private ServerSessionDto ConnectSynchronously(ServerConnectionRequest request, string? requestedSessionId)
    {
        using var actCtx = regFreeActivator.EnterScope();

        var host = DcomInterop.NormalizeHost(request.Host);
        var isLocal = DcomInterop.IsLocalHost(host);
        var sessionId = string.IsNullOrWhiteSpace(requestedSessionId)
            ? $"ae-{Guid.NewGuid():N}"
            : requestedSessionId.Trim();

        CoAuthIdentityHandle? authIdentity = null;
        object? serverObj = null;

        try
        {
            authIdentity = CoAuthIdentityHandle.TryCreate(request.Credentials);
            var clsid = scanner.ResolveClsid(host, request.Clsid, request.EndpointOrProgId, request.Credentials, authIdentity);

            serverObj = DcomInterop.CreateRemoteInstance(
                clsid,
                host,
                request.Credentials,
                regFreeActivator,
                OpcGuids.IidOpcEventServer,
                authIdentity);

            var eventServer = DcomInterop.QueryInterfaceWithBlanket<IOPCEventServer>(
                serverObj,
                OpcGuids.IidOpcEventServer,
                request.Credentials,
                authIdentity);

            var vendorInfo = ValidateEventServerStatus(eventServer);
            var categories = TryLoadEventCategories(eventServer);

            var endpointLabel = !string.IsNullOrWhiteSpace(request.EndpointOrProgId)
                ? request.EndpointOrProgId.Trim()
                : clsid.ToString("B").ToUpperInvariant();

            var displayName = !string.IsNullOrWhiteSpace(request.DisplayName)
                ? request.DisplayName.Trim()
                : (!string.IsNullOrWhiteSpace(vendorInfo) ? $"{endpointLabel} ({vendorInfo})" : endpointLabel);

            var securitySummary = isLocal
                ? "COM Local · OPC A&E · Packet Integrity"
                : (authIdentity is not null
                    ? "DCOM Remoto · OPC A&E · NTLM Credenciais Explícitas · Packet Integrity (KB5004442)"
                    : "DCOM Remoto · OPC A&E · Identidade Windows Atual · Packet Integrity (KB5004442)");

            var session = new AeSession(
                sessionId,
                host,
                endpointLabel,
                request.Credentials,
                authIdentity,
                serverObj,
                eventServer,
                categories);

            if (!_sessions.TryAdd(sessionId, session))
            {
                session.Dispose();
                throw new InvalidOperationException($"Já existe uma sessão OPC A&E ativa com o id '{sessionId}'.");
            }

            return new ServerSessionDto
            {
                SessionId = sessionId,
                DisplayName = displayName,
                Protocol = OpcProtocol.OpcAe,
                Host = host,
                EndpointOrProgId = endpointLabel,
                State = ServerSessionState.Connected,
                ConnectedAtUtc = DateTimeOffset.UtcNow,
                SecuritySummary = securitySummary
            };
        }
        catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
        {
            DcomInterop.SafeReleaseComObject(serverObj);
            authIdentity?.Dispose();
            var diag = DcomDiagnostics.DescribeException(ex, $"conectar ao servidor OPC A&E '{request.EndpointOrProgId}' em '{host}'");
            throw new InvalidOperationException(diag.FullDiagnostic, ex);
        }
        catch
        {
            DcomInterop.SafeReleaseComObject(serverObj);
            authIdentity?.Dispose();
            throw;
        }
    }

    private BrowseResponse BrowseAreasSynchronously(AeSession session, BrowseRequest request)
    {
        lock (session.ComLock)
        {
            ObjectDisposedException.ThrowIf(session.IsDisposed, session);
            using var actCtx = regFreeActivator.EnterScope();

            var parentNodeId = string.IsNullOrWhiteSpace(request.NodeId) ? null : request.NodeId.Trim();
            object? browserObj = null;
            try
            {
                var iidBrowser = OpcGuids.IidOpcEventAreaBrowser;
                var createHr = session.EventServer.CreateAreaBrowser(ref iidBrowser, out browserObj);
                if (IsAreaBrowserUnsupportedHResult(createHr) || (createHr >= 0 && browserObj is null))
                {
                    Console.Error.WriteLine(
                        $"[OpcAeEngine][Info] Servidor OPC A&E da sessão '{session.SessionId}' não implementa navegação de áreas (CreateAreaBrowser retornou {DcomDiagnostics.FormatHResult(createHr)}).");
                    return BuildUnsupportedAreaBrowserResponse(session.SessionId, parentNodeId);
                }

                if (createHr < 0)
                {
                    Marshal.ThrowExceptionForHR(createHr);
                }

                var browser = DcomInterop.QueryInterfaceWithBlanket<IOPCEventAreaBrowser>(
                    browserObj!,
                    OpcGuids.IidOpcEventAreaBrowser,
                    session.Credentials,
                    session.AuthIdentity);

                if (!string.IsNullOrWhiteSpace(parentNodeId))
                {
                    if (!NavigateToArea(browser, parentNodeId))
                    {
                        Console.Error.WriteLine(
                            $"[OpcAeEngine][Info] Servidor OPC A&E da sessão '{session.SessionId}' não suporta navegação de posição de áreas (ChangeBrowsePosition).");
                        return BuildUnsupportedAreaBrowserResponse(session.SessionId, parentNodeId);
                    }
                }

                var allNodes = new List<BrowseNodeDto>();

                var (areas, areasUnsupported) = EnumerateAreas(browser, OpcAeBrowseType.Area, session.Credentials, session.AuthIdentity);
                if (areasUnsupported)
                {
                    Console.Error.WriteLine(
                        $"[OpcAeEngine][Info] Servidor OPC A&E da sessão '{session.SessionId}' não implementa BrowseOPCAreas (E_NOTIMPL/E_NOINTERFACE).");
                    return BuildUnsupportedAreaBrowserResponse(session.SessionId, parentNodeId);
                }

                foreach (var area in areas)
                {
                    var qualifiedHr = browser.GetQualifiedAreaName(area, out var qualifiedName);
                    var nodeId = qualifiedHr >= 0 && !string.IsNullOrWhiteSpace(qualifiedName)
                        ? qualifiedName
                        : (string.IsNullOrWhiteSpace(parentNodeId) ? area : $"{parentNodeId}.{area}");

                    allNodes.Add(new BrowseNodeDto
                    {
                        NodeId = nodeId,
                        DisplayName = area,
                        BrowseName = area,
                        NodeClass = BrowseNodeClass.Area,
                        HasChildren = true
                    });
                }

                var (sources, sourcesUnsupported) = EnumerateAreas(browser, OpcAeBrowseType.Source, session.Credentials, session.AuthIdentity);
                if (sourcesUnsupported && allNodes.Count == 0)
                {
                    Console.Error.WriteLine(
                        $"[OpcAeEngine][Info] Servidor OPC A&E da sessão '{session.SessionId}' não implementa BrowseOPCAreas para sources (E_NOTIMPL/E_NOINTERFACE).");
                    return BuildUnsupportedAreaBrowserResponse(session.SessionId, parentNodeId);
                }

                foreach (var source in sources)
                {
                    var qualifiedHr = browser.GetQualifiedSourceName(source, out var qualifiedName);
                    var nodeId = qualifiedHr >= 0 && !string.IsNullOrWhiteSpace(qualifiedName)
                        ? qualifiedName
                        : (string.IsNullOrWhiteSpace(parentNodeId) ? source : $"{parentNodeId}.{source}");

                    allNodes.Add(new BrowseNodeDto
                    {
                        NodeId = nodeId,
                        DisplayName = source,
                        BrowseName = source,
                        NodeClass = BrowseNodeClass.Source,
                        HasChildren = false
                    });
                }

                var startOffset = ParseContinuationOffset(request.ContinuationPoint);
                var page = allNodes
                    .Skip(startOffset)
                    .Take(request.MaxResults)
                    .ToArray();

                var nextOffset = startOffset + page.Length;
                var continuationPoint = nextOffset < allNodes.Count
                    ? nextOffset.ToString(CultureInfo.InvariantCulture)
                    : null;

                return new BrowseResponse
                {
                    SessionId = session.SessionId,
                    ParentNodeId = parentNodeId,
                    Nodes = page,
                    ContinuationPoint = continuationPoint
                };
            }
            catch (Exception ex) when (IsAreaBrowserUnsupportedException(ex))
            {
                Console.Error.WriteLine(
                    $"[OpcAeEngine][Info] Navegação de áreas OPC A&E não suportada na sessão '{session.SessionId}' ({DcomDiagnostics.FormatHResult(ex.HResult)}: {ex.Message}).");
                return BuildUnsupportedAreaBrowserResponse(session.SessionId, parentNodeId);
            }
            catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
            {
                var diag = DcomDiagnostics.DescribeException(ex, $"navegar áreas OPC A&E na sessão '{session.SessionId}'");
                throw new InvalidOperationException(diag.FullDiagnostic, ex);
            }
            finally
            {
                DcomInterop.SafeReleaseComObject(browserObj);
            }
        }
    }

    private static bool IsAreaBrowserUnsupportedHResult(int hr) =>
        hr == DcomDiagnostics.E_NOTIMPL || hr == DcomDiagnostics.E_NOINTERFACE;

    private static bool IsAreaBrowserUnsupportedException(Exception ex) =>
        ex is NotImplementedException
        || ex is InvalidCastException
        || (ex is COMException comEx && IsAreaBrowserUnsupportedHResult(comEx.HResult))
        || (ex is OpcComException opcEx && IsAreaBrowserUnsupportedHResult(opcEx.HResult));

    private static BrowseResponse BuildUnsupportedAreaBrowserResponse(string sessionId, string? parentNodeId) =>
        new()
        {
            SessionId = sessionId,
            ParentNodeId = parentNodeId,
            Nodes = [],
            ContinuationPoint = null,
            DiagnosticMessage = AreaBrowserNotImplementedMessage
        };

    private object SubscribeSynchronously(AeSession session, SubscribeAlarmsRequest request)
    {
        lock (session.ComLock)
        {
            ObjectDisposedException.ThrowIf(session.IsDisposed, session);
            using var actCtx = regFreeActivator.EnterScope();

            session.ReleaseSubscriptionLocked();

            object? subObj = null;
            IConnectionPoint? connectionPoint = null;
            var adviseCookie = 0;

            try
            {
                var iidSubMgt = OpcGuids.IidOpcEventSubscriptionMgt;
                var clientSubHandle = Interlocked.Increment(ref _nextSubscriptionHandle);

                session.EventServer.CreateEventSubscription(
                    bActive: true,
                    dwBufferTime: 500,
                    dwMaxSize: request.MaxBufferSize,
                    hClientSubscription: clientSubHandle,
                    ref iidSubMgt,
                    out subObj,
                    out var revisedBufferTime,
                    out var revisedMaxSize);

                DcomInterop.ApplyProxyBlanket(subObj, session.Credentials, session.AuthIdentity);
                var subMgt = DcomInterop.QueryInterfaceWithBlanket<IOPCEventSubscriptionMgt>(
                    subObj,
                    OpcGuids.IidOpcEventSubscriptionMgt,
                    session.Credentials,
                    session.AuthIdentity);

                var lowSeverity = Math.Clamp(request.MinSeverity, 1, AlarmEventDto.MaxSeverity);
                using (var filterArgs = OpcAeFilterMarshalBuffer.Create(
                    categories: null,
                    areas: request.Areas,
                    sources: null))
                {
                    subMgt.SetFilter(
                        OpcAeConstants.AllEvents,
                        dwNumCategories: filterArgs.NumCategories,
                        pdwEventCategories: filterArgs.CategoriesPtr,
                        dwLowSeverity: lowSeverity,
                        dwHighSeverity: AlarmEventDto.MaxSeverity,
                        dwNumAreas: filterArgs.NumAreas,
                        pszAreaList: filterArgs.AreaListPtr,
                        dwNumSources: filterArgs.NumSources,
                        pszSourceList: filterArgs.SourceListPtr);
                }

                var cpc = DcomInterop.QueryInterfaceWithBlanket<IConnectionPointContainer>(
                    subObj,
                    OpcGuids.IidIConnectionPointContainer,
                    session.Credentials,
                    session.AuthIdentity);

                var sinkIid = OpcGuids.IidOpcEventSink;
                cpc.FindConnectionPoint(ref sinkIid, out connectionPoint);
                if (connectionPoint is null)
                {
                    throw new OpcComException(
                        "Servidor OPC A&E não expõe ConnectionPoint para IOPCEventSink.",
                        DcomDiagnostics.E_NOINTERFACE);
                }

                DcomInterop.ApplyProxyBlanketForInterface(
                    connectionPoint,
                    OpcGuids.IidIConnectionPoint,
                    session.Credentials,
                    session.AuthIdentity);

                var sink = new OpcAeEventSink(session.SessionId, session.Categories, stdoutWriter);

                try
                {
                    connectionPoint.Advise(sink, out adviseCookie);
                }
                catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
                {
                    var diag = DcomDiagnostics.DescribeException(
                        ex,
                        $"registrar IOPCEventSink::Advise na sessão '{session.SessionId}'",
                        isCallbackAdvise: true);
                    throw new InvalidOperationException(diag.FullDiagnostic, ex);
                }

                session.SubscriptionObject = subObj;
                session.SubscriptionMgt = subMgt;
                session.ConnectionPoint = connectionPoint;
                session.EventSink = sink;
                session.AdviseCookie = adviseCookie;

                return new
                {
                    sessionId = session.SessionId,
                    subscribed = true,
                    revisedBufferTimeMs = revisedBufferTime,
                    revisedMaxSize,
                    minSeverity = lowSeverity
                };
            }
            catch
            {
                if (connectionPoint is not null && adviseCookie != 0)
                {
                    try
                    {
                        connectionPoint.Unadvise(adviseCookie);
                    }
                    catch (COMException)
                    {
                        // Ignore cleanup failure.
                    }
                }

                DcomInterop.SafeReleaseComObject(connectionPoint);
                DcomInterop.SafeReleaseComObject(subObj);
                throw;
            }
        }
    }

    private static string? ValidateEventServerStatus(IOPCEventServer eventServer)
    {
        var statusPtr = IntPtr.Zero;
        try
        {
            eventServer.GetStatus(out statusPtr);
            if (statusPtr == IntPtr.Zero)
            {
                return null;
            }

            var status = Marshal.PtrToStructure<OPCEVENTSERVERSTATUS>(statusPtr);
            var vendor = status.szVendorInfo != IntPtr.Zero
                ? Marshal.PtrToStringUni(status.szVendorInfo)
                : null;

            if (status.szVendorInfo != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(status.szVendorInfo);
            }

            return vendor;
        }
        finally
        {
            if (statusPtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(statusPtr);
            }
        }
    }

    private static Dictionary<int, string> TryLoadEventCategories(IOPCEventServer eventServer)
    {
        var map = new Dictionary<int, string>();
        var ppCategories = IntPtr.Zero;
        var ppDescriptions = IntPtr.Zero;

        try
        {
            var hr = eventServer.QueryEventCategories(
                OpcAeConstants.AllEvents,
                out var count,
                out ppCategories,
                out ppDescriptions);

            if (hr < 0 || count <= 0 || ppCategories == IntPtr.Zero)
            {
                return map;
            }

            for (var i = 0; i < count; i++)
            {
                var catId = Marshal.ReadInt32(ppCategories, i * sizeof(int));
                string? desc = null;
                if (ppDescriptions != IntPtr.Zero)
                {
                    var strPtr = Marshal.ReadIntPtr(ppDescriptions, i * IntPtr.Size);
                    if (strPtr != IntPtr.Zero)
                    {
                        desc = Marshal.PtrToStringUni(strPtr);
                        Marshal.FreeCoTaskMem(strPtr);
                    }
                }

                if (!string.IsNullOrWhiteSpace(desc))
                {
                    map[catId] = desc;
                }
            }
        }
        catch (COMException)
        {
            // Optional metadata; safe to proceed without category descriptions.
        }
        finally
        {
            if (ppCategories != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(ppCategories);
            }

            if (ppDescriptions != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(ppDescriptions);
            }
        }

        return map;
    }

    private static bool NavigateToArea(IOPCEventAreaBrowser browser, string areaPath)
    {
        var hr = browser.ChangeBrowsePosition(OpcAeBrowseDirection.To, areaPath);
        if (hr >= 0)
        {
            return true;
        }

        if (IsAreaBrowserUnsupportedHResult(hr))
        {
            return false;
        }

        var segments = areaPath.Split(['.', '/', '\\'], StringSplitOptions.RemoveEmptyEntries);
        foreach (var segment in segments)
        {
            var downHr = browser.ChangeBrowsePosition(OpcAeBrowseDirection.Down, segment);
            if (IsAreaBrowserUnsupportedHResult(downHr))
            {
                return false;
            }

            if (downHr < 0)
            {
                Marshal.ThrowExceptionForHR(downHr);
            }
        }

        return true;
    }

    private static (List<string> Names, bool Unsupported) EnumerateAreas(
        IOPCEventAreaBrowser browser,
        OpcAeBrowseType browseType,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity)
    {
        var names = new List<string>();
        IOpcEnumString? enumerator = null;
        try
        {
            var hr = browser.BrowseOPCAreas(browseType, string.Empty, out enumerator);
            if (IsAreaBrowserUnsupportedHResult(hr))
            {
                return (names, true);
            }

            if (hr < 0 || enumerator is null)
            {
                return (names, false);
            }

            DcomInterop.ApplyProxyBlanketForInterface(enumerator, OpcGuids.IidIEnumString, credentials, authIdentity);
            var batch = new string[64];
            while (true)
            {
                var nextHr = enumerator.Next(batch.Length, batch, out var fetched);
                if (nextHr < 0 || fetched <= 0)
                {
                    break;
                }

                for (var i = 0; i < fetched; i++)
                {
                    if (!string.IsNullOrWhiteSpace(batch[i]))
                    {
                        names.Add(batch[i]);
                    }
                }

                if (nextHr == 1)
                {
                    break;
                }
            }
        }
        finally
        {
            DcomInterop.SafeReleaseComObject(enumerator);
        }

        return (names, false);
    }

    private static int ParseContinuationOffset(string? continuationPoint)
    {
        if (int.TryParse(continuationPoint, NumberStyles.Integer, CultureInfo.InvariantCulture, out var offset) && offset > 0)
        {
            return offset;
        }

        return 0;
    }

    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.None)]
    private sealed class OpcAeEventSink(
        string sessionId,
        IReadOnlyDictionary<int, string> categories,
        IpcStdoutWriter stdoutWriter) : IOPCEventSink
    {
        public int OnEvent(int hClientSubscription, bool bRefresh, bool bLastRefresh, int dwCount, IntPtr pEvents)
        {
            if (dwCount <= 0 || pEvents == IntPtr.Zero)
            {
                return 0; // S_OK
            }

            try
            {
                var structSize = Marshal.SizeOf<ONEVENTSTRUCT>();
                var events = new List<AlarmEventDto>(dwCount);

                for (var i = 0; i < dwCount; i++)
                {
                    var itemPtr = IntPtr.Add(pEvents, i * structSize);
                    var raw = Marshal.PtrToStructure<ONEVENTSTRUCT>(itemPtr);

                    var source = raw.szSource != IntPtr.Zero ? Marshal.PtrToStringUni(raw.szSource) ?? string.Empty : string.Empty;
                    var message = raw.szMessage != IntPtr.Zero ? Marshal.PtrToStringUni(raw.szMessage) ?? string.Empty : string.Empty;
                    var conditionName = raw.szConditionName != IntPtr.Zero ? Marshal.PtrToStringUni(raw.szConditionName) : null;
                    var subConditionName = raw.szSubconditionName != IntPtr.Zero ? Marshal.PtrToStringUni(raw.szSubconditionName) : null;

                    var eventType = raw.dwEventType switch
                    {
                        OpcAeConstants.ConditionEvent => OpcAlarmEventType.Condition,
                        OpcAeConstants.TrackingEvent => OpcAlarmEventType.Tracking,
                        _ => OpcAlarmEventType.Simple
                    };

                    bool? active = eventType == OpcAlarmEventType.Condition
                        ? (raw.wNewState & OpcAeConstants.ConditionActive) != 0
                        : null;

                    bool? acknowledged = eventType == OpcAlarmEventType.Condition
                        ? (raw.wNewState & OpcAeConstants.ConditionAcked) != 0
                        : null;

                    var categoryName = categories.TryGetValue(raw.dwEventCategory, out var label)
                        ? label
                        : raw.dwEventCategory.ToString(CultureInfo.InvariantCulture);

                    var occurredAt = DcomInterop.FileTimeToDateTimeOffset(raw.ftTime) ?? DateTimeOffset.UtcNow;

                    events.Add(new AlarmEventDto
                    {
                        EventId = $"ae-{sessionId}-{Guid.NewGuid():N}",
                        SessionId = sessionId,
                        Source = source,
                        Area = ExtractAreaFromSource(source),
                        Message = message,
                        Severity = raw.dwSeverity,
                        EventType = eventType,
                        EventCategory = categoryName,
                        ConditionName = string.IsNullOrWhiteSpace(conditionName) ? null : conditionName,
                        SubConditionName = string.IsNullOrWhiteSpace(subConditionName) ? null : subConditionName,
                        Active = active,
                        Acknowledged = acknowledged,
                        Quality = OpcDaEngine.MapOpcQuality(raw.wQuality),
                        OccurredAtUtc = occurredAt,
                        Cookie = raw.dwCookie != 0 ? raw.dwCookie.ToString(CultureInfo.InvariantCulture) : null
                    });
                }

                if (events.Count > 0)
                {
                    stdoutWriter.EnqueueNotification(
                        WorkerNotification.Create(WorkerNotificationMethods.AeEvents, events));
                }
            }
            catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
            {
                // Never propagate managed exceptions across COM callback boundary.
                Console.Error.WriteLine($"[OpcAeEventSink] Erro ao processar OnEvent: {ex.Message}");
            }

            return 0; // S_OK
        }

        private static string? ExtractAreaFromSource(string source)
        {
            if (string.IsNullOrWhiteSpace(source))
            {
                return null;
            }

            var idx = source.LastIndexOfAny(['.', '/', '\\']);
            return idx > 0 ? source[..idx] : null;
        }
    }

    private sealed class AeSession(
        string sessionId,
        string host,
        string endpointOrProgId,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity,
        object serverObject,
        IOPCEventServer eventServer,
        IReadOnlyDictionary<int, string> categories) : IDisposable
    {
        private int _disposed;

        public string SessionId { get; } = sessionId;
        public string Host { get; } = host;
        public string EndpointOrProgId { get; } = endpointOrProgId;
        public ConnectionCredentials? Credentials { get; } = credentials;
        public CoAuthIdentityHandle? AuthIdentity { get; } = authIdentity;
        public object ServerObject { get; } = serverObject;
        public IOPCEventServer EventServer { get; } = eventServer;
        public IReadOnlyDictionary<int, string> Categories { get; } = categories;

        public object ComLock { get; } = new();
        public object? SubscriptionObject { get; set; }
        public IOPCEventSubscriptionMgt? SubscriptionMgt { get; set; }
        public IConnectionPoint? ConnectionPoint { get; set; }
        public OpcAeEventSink? EventSink { get; set; }
        public int AdviseCookie { get; set; }
        public bool IsDisposed => Volatile.Read(ref _disposed) != 0;

        public void ReleaseSubscriptionLocked()
        {
            if (ConnectionPoint is not null && AdviseCookie != 0)
            {
                try
                {
                    ConnectionPoint.Unadvise(AdviseCookie);
                }
                catch (COMException)
                {
                    // Ignore teardown errors when remote server is already gone.
                }
            }

            AdviseCookie = 0;
            EventSink = null;

            DcomInterop.SafeReleaseComObject(ConnectionPoint);
            ConnectionPoint = null;

            DcomInterop.SafeReleaseComObject(SubscriptionObject);
            SubscriptionObject = null;
            SubscriptionMgt = null;
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0)
            {
                return;
            }

            lock (ComLock)
            {
                ReleaseSubscriptionLocked();
                DcomInterop.SafeReleaseComObject(ServerObject);
                AuthIdentity?.Dispose();
            }
        }
    }
}
