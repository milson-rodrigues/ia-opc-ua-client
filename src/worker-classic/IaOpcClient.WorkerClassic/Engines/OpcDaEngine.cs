using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.InteropServices;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.WorkerClassic.Com;

namespace IaOpcClient.WorkerClassic.Engines;

internal sealed class OpcDaEngine(
    RegFreeComActivator regFreeActivator,
    OpcEnumScanner scanner,
    IpcStdoutWriter stdoutWriter) : IAsyncDisposable
{
    private readonly ConcurrentDictionary<string, DaSession> _sessions = new(StringComparer.Ordinal);
    private int _nextClientHandle;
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

    public async Task<object> DisconnectAsync(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            throw new ArgumentException("sessionId é obrigatório.", nameof(sessionId));
        }

        if (_sessions.TryRemove(sessionId.Trim(), out var session))
        {
            await session.DisposeAsync();
            return new { sessionId = session.SessionId, disconnected = true };
        }

        return new { sessionId = sessionId.Trim(), disconnected = false };
    }

    public Task<BrowseResponse> BrowseAsync(BrowseRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var session = GetRequiredSession(request.SessionId);
        return Task.Run(() => BrowseSynchronously(session, request), cancellationToken);
    }

    public Task<TagValueDto[]> ReadAsync(ReadTagsRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var session = GetRequiredSession(request.SessionId);
        return Task.Run(() => ReadSynchronously(session, request.NodeIds, OpcDataSource.Device), cancellationToken);
    }

    public Task<object> SubscribeAsync(SubscribeTagsRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var session = GetRequiredSession(request.SessionId);

        return Task.Run<object>(() =>
        {
            var validNodeIds = (request.NodeIds ?? [])
                .Where(id => !string.IsNullOrWhiteSpace(id))
                .Select(id => id.Trim())
                .Distinct(StringComparer.Ordinal)
                .ToArray();

            if (validNodeIds.Length == 0)
            {
                throw new ArgumentException("Informe ao menos um NodeId para assinatura OPC DA.");
            }

            lock (session.ComLock)
            {
                ObjectDisposedException.ThrowIf(session.IsDisposed, session);
                using var actCtx = regFreeActivator.EnterScope();
                EnsureItemsAddedLocked(session, validNodeIds);

                foreach (var nodeId in validNodeIds)
                {
                    session.SubscribedNodeIds.Add(nodeId);
                }

                session.SamplingIntervalMs = request.SamplingIntervalMs;
                StartOrRestartPollingLocked(session);

                return new
                {
                    sessionId = session.SessionId,
                    subscribedCount = session.SubscribedNodeIds.Count,
                    samplingIntervalMs = session.SamplingIntervalMs
                };
            }
        }, cancellationToken);
    }

    public async Task<object> UnsubscribeAsync(UnsubscribeTagsRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var session = GetRequiredSession(request.SessionId);

        Task? oldTask = null;
        CancellationTokenSource? oldCts = null;
        int remainingCount;

        lock (session.ComLock)
        {
            if (request.NodeIds is null || request.NodeIds.Count == 0)
            {
                session.SubscribedNodeIds.Clear();
            }
            else
            {
                foreach (var nodeId in request.NodeIds)
                {
                    if (!string.IsNullOrWhiteSpace(nodeId))
                    {
                        session.SubscribedNodeIds.Remove(nodeId.Trim());
                    }
                }
            }

            remainingCount = session.SubscribedNodeIds.Count;
            if (remainingCount == 0)
            {
                oldCts = session.PollCts;
                oldTask = session.PollTask;
                session.PollCts = null;
                session.PollTask = null;
            }
        }

        if (oldCts is not null)
        {
            await oldCts.CancelAsync();
            oldCts.Dispose();
        }

        if (oldTask is not null)
        {
            try
            {
                await oldTask.WaitAsync(TimeSpan.FromSeconds(2));
            }
            catch (Exception ex) when (ex is OperationCanceledException or TimeoutException)
            {
                // Poll loop exited.
            }
        }

        return new
        {
            sessionId = session.SessionId,
            remainingCount
        };
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        var sessions = _sessions.Values.ToArray();
        _sessions.Clear();

        foreach (var session in sessions)
        {
            await session.DisposeAsync();
        }
    }

    private DaSession GetRequiredSession(string sessionId)
    {
        if (string.IsNullOrWhiteSpace(sessionId))
        {
            throw new ArgumentException("sessionId é obrigatório.", nameof(sessionId));
        }

        if (!_sessions.TryGetValue(sessionId.Trim(), out var session))
        {
            throw new KeyNotFoundException($"Sessão OPC DA '{sessionId}' não encontrada ou já desconectada.");
        }

        return session;
    }

    private ServerSessionDto ConnectSynchronously(ServerConnectionRequest request, string? requestedSessionId)
    {
        using var actCtx = regFreeActivator.EnterScope();

        var host = DcomInterop.NormalizeHost(request.Host);
        var isLocal = DcomInterop.IsLocalHost(host);
        var sessionId = string.IsNullOrWhiteSpace(requestedSessionId)
            ? $"da-{Guid.NewGuid():N}"
            : requestedSessionId.Trim();

        CoAuthIdentityHandle? authIdentity = null;
        object? serverObj = null;
        object? groupObj = null;
        IOPCServer? server = null;
        var serverGroupHandle = 0;

        try
        {
            authIdentity = CoAuthIdentityHandle.TryCreate(request.Credentials);
            var clsid = scanner.ResolveClsid(host, request.Clsid, request.EndpointOrProgId, request.Credentials, authIdentity);

            serverObj = DcomInterop.CreateRemoteInstance(
                clsid,
                host,
                request.Credentials,
                regFreeActivator,
                OpcGuids.IidOpcServer,
                authIdentity);

            server = DcomInterop.QueryInterfaceWithBlanket<IOPCServer>(
                serverObj,
                OpcGuids.IidOpcServer,
                request.Credentials,
                authIdentity);

            var vendorInfo = ValidateServerStatus(server);

            var iidItemMgt = OpcGuids.IidOpcItemMgt;
            var groupName = $"IaOpcClient_{sessionId[..Math.Min(12, sessionId.Length)]}";
            server.AddGroup(
                groupName,
                bActive: true,
                dwRequestedUpdateRate: 1000,
                hClientGroup: 1,
                pTimeBias: IntPtr.Zero,
                pPercentDeadband: IntPtr.Zero,
                dwLCID: 0x0409,
                out serverGroupHandle,
                out _,
                ref iidItemMgt,
                out groupObj);

            DcomInterop.ApplyProxyBlanket(groupObj, request.Credentials, authIdentity);
            var itemMgt = DcomInterop.QueryInterfaceWithBlanket<IOPCItemMgt>(
                groupObj,
                OpcGuids.IidOpcItemMgt,
                request.Credentials,
                authIdentity);
            var syncIo = DcomInterop.QueryInterfaceWithBlanket<IOPCSyncIO>(
                groupObj,
                OpcGuids.IidOpcSyncIo,
                request.Credentials,
                authIdentity);
            DcomInterop.ApplyProxyBlanketForInterface(groupObj, OpcGuids.IidOpcGroupStateMgt, request.Credentials, authIdentity);

            var endpointLabel = !string.IsNullOrWhiteSpace(request.EndpointOrProgId)
                ? request.EndpointOrProgId.Trim()
                : clsid.ToString("B").ToUpperInvariant();

            var displayName = !string.IsNullOrWhiteSpace(request.DisplayName)
                ? request.DisplayName.Trim()
                : (!string.IsNullOrWhiteSpace(vendorInfo) ? $"{endpointLabel} ({vendorInfo})" : endpointLabel);

            var securitySummary = isLocal
                ? "COM Local · Packet Integrity"
                : (authIdentity is not null
                    ? "DCOM Remoto · NTLM Credenciais Explícitas · Packet Integrity (KB5004442)"
                    : "DCOM Remoto · Identidade Windows Atual · Packet Integrity (KB5004442)");

            var diagnosticHint = request.DaUseAsync
                ? "Modo assíncrono solicitado (DaUseAsync=true): o worker OPC Classic utiliza leitura Sync em lote (sem callback reverso DCOM) para garantir compatibilidade entre redes Workgroup e firewalls restritivos."
                : null;

            var sessionInfo = new ServerSessionDto
            {
                SessionId = sessionId,
                DisplayName = displayName,
                Protocol = OpcProtocol.OpcDa,
                Host = host,
                EndpointOrProgId = endpointLabel,
                State = ServerSessionState.Connected,
                ConnectedAtUtc = DateTimeOffset.UtcNow,
                DiagnosticHint = diagnosticHint,
                SecuritySummary = securitySummary
            };

            var session = new DaSession(
                sessionInfo,
                request.Credentials,
                authIdentity,
                serverObj,
                server,
                groupObj,
                itemMgt,
                syncIo,
                serverGroupHandle);

            if (!_sessions.TryAdd(sessionId, session))
            {
                session.DisposeAsync().AsTask().GetAwaiter().GetResult();
                throw new InvalidOperationException($"Já existe uma sessão OPC DA ativa com o id '{sessionId}'.");
            }

            return sessionInfo;
        }
        catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
        {
            CleanupFailedConnection(server, serverGroupHandle, groupObj, serverObj, authIdentity);
            var diag = DcomDiagnostics.DescribeException(ex, $"conectar ao servidor OPC DA '{request.EndpointOrProgId}' em '{host}'");
            throw new InvalidOperationException(diag.FullDiagnostic, ex);
        }
        catch
        {
            CleanupFailedConnection(server, serverGroupHandle, groupObj, serverObj, authIdentity);
            throw;
        }
    }

    private BrowseResponse BrowseSynchronously(DaSession session, BrowseRequest request)
    {
        lock (session.ComLock)
        {
            ObjectDisposedException.ThrowIf(session.IsDisposed, session);
            using var actCtx = regFreeActivator.EnterScope();

            try
            {
                if (session.BrowseSpace is null)
                {
                    session.BrowseSpace = DcomInterop.QueryInterfaceWithBlanket<IOPCBrowseServerAddressSpace>(
                        session.ServerObject,
                        OpcGuids.IidOpcBrowseServerAddressSpace,
                        session.Credentials,
                        session.AuthIdentity);
                }

                var browser = session.BrowseSpace;
                browser.QueryOrganization(out var nsType);

                var allNodes = new List<BrowseNodeDto>();
                var parentNodeId = string.IsNullOrWhiteSpace(request.NodeId) ? null : request.NodeId.Trim();

                if (nsType == OpcNamespaceType.Flat)
                {
                    var flatNames = EnumerateBrowseStrings(browser, OpcBrowseType.Flat, session.Credentials, session.AuthIdentity);
                    foreach (var name in flatNames)
                    {
                        var itemId = TryGetFullItemId(browser, name, parentNodeId);
                        allNodes.Add(new BrowseNodeDto
                        {
                            NodeId = itemId,
                            DisplayName = name,
                            BrowseName = name,
                            NodeClass = BrowseNodeClass.Leaf,
                            HasChildren = false
                        });
                    }
                }
                else
                {
                    NavigateToBrowseRoot(browser);

                    if (!string.IsNullOrWhiteSpace(parentNodeId))
                    {
                        NavigateToBrowseNode(browser, parentNodeId);
                    }

                    var branches = EnumerateBrowseStrings(browser, OpcBrowseType.Branch, session.Credentials, session.AuthIdentity);
                    foreach (var branch in branches)
                    {
                        var fullBranchId = TryGetFullItemId(browser, branch, parentNodeId);
                        allNodes.Add(new BrowseNodeDto
                        {
                            NodeId = fullBranchId,
                            DisplayName = branch,
                            BrowseName = branch,
                            NodeClass = BrowseNodeClass.Branch,
                            HasChildren = true
                        });
                    }

                    var leaves = EnumerateBrowseStrings(browser, OpcBrowseType.Leaf, session.Credentials, session.AuthIdentity);
                    foreach (var leaf in leaves)
                    {
                        var fullLeafId = TryGetFullItemId(browser, leaf, parentNodeId);
                        allNodes.Add(new BrowseNodeDto
                        {
                            NodeId = fullLeafId,
                            DisplayName = leaf,
                            BrowseName = leaf,
                            NodeClass = BrowseNodeClass.Leaf,
                            HasChildren = false
                        });
                    }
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
            catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
            {
                var diag = DcomDiagnostics.DescribeException(ex, $"navegar espaço de endereços OPC DA na sessão '{session.SessionId}'");
                throw new InvalidOperationException(diag.FullDiagnostic, ex);
            }
        }
    }

    private TagValueDto[] ReadSynchronously(
        DaSession session,
        IReadOnlyList<string> requestedNodeIds,
        OpcDataSource dataSource)
    {
        var nodeIds = (requestedNodeIds ?? [])
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Select(id => id.Trim())
            .Distinct(StringComparer.Ordinal)
            .ToArray();

        if (nodeIds.Length == 0)
        {
            return [];
        }

        lock (session.ComLock)
        {
            ObjectDisposedException.ThrowIf(session.IsDisposed, session);
            using var actCtx = regFreeActivator.EnterScope();

            try
            {
                EnsureItemsAddedLocked(session, nodeIds);

                var nowUtc = DateTimeOffset.UtcNow;
                var resultsByNodeId = new Dictionary<string, TagValueDto>(StringComparer.Ordinal);
                var validEntries = new List<DaItemEntry>(nodeIds.Length);

                foreach (var nodeId in nodeIds)
                {
                    if (session.ItemsByNodeId.TryGetValue(nodeId, out var entry) && entry.ServerHandle != 0)
                    {
                        validEntries.Add(entry);
                    }
                    else
                    {
                        var addHr = session.ItemAddErrors.TryGetValue(nodeId, out var hr) ? hr : DcomDiagnostics.E_FAIL;
                        resultsByNodeId[nodeId] = new TagValueDto
                        {
                            SessionId = session.SessionId,
                            NodeId = nodeId,
                            DisplayName = ExtractShortName(nodeId),
                            Value = null,
                            RawType = null,
                            Quality = OpcQualityCategory.Bad,
                            StatusCode = $"AddItemError ({DcomDiagnostics.FormatHResult(addHr)})",
                            SourceTimestampUtc = null,
                            ServerTimestampUtc = nowUtc,
                            Protocol = OpcProtocol.OpcDa
                        };
                    }
                }

                if (validEntries.Count > 0)
                {
                    var serverHandles = validEntries.Select(e => e.ServerHandle).ToArray();
                    var readValues = ExecuteSyncReadLocked(session, validEntries, serverHandles, dataSource, nowUtc);
                    foreach (var dto in readValues)
                    {
                        resultsByNodeId[dto.NodeId] = dto;
                    }
                }

                return nodeIds
                    .Select(id => resultsByNodeId[id])
                    .ToArray();
            }
            catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
            {
                var diag = DcomDiagnostics.DescribeException(ex, $"ler tags OPC DA na sessão '{session.SessionId}'");
                throw new InvalidOperationException(diag.FullDiagnostic, ex);
            }
        }
    }

    private static List<TagValueDto> ExecuteSyncReadLocked(
        DaSession session,
        List<DaItemEntry> entries,
        int[] serverHandles,
        OpcDataSource dataSource,
        DateTimeOffset serverTimestampUtc)
    {
        var ppItemValues = IntPtr.Zero;
        var ppErrors = IntPtr.Zero;
        var output = new List<TagValueDto>(entries.Count);
        var itemStride = OPCITEMSTATE_HEADER.NativeStructSize;
        var variantsToClearCount = 0;
        var nextToClear = 0;

        try
        {
            var hr = session.SyncIo.Read(
                dataSource,
                serverHandles.Length,
                serverHandles,
                out ppItemValues,
                out ppErrors);

            if (hr < 0)
            {
                Marshal.ThrowExceptionForHR(hr);
            }

            if (ppItemValues != IntPtr.Zero)
            {
                variantsToClearCount = entries.Count;
            }

            for (var i = 0; i < entries.Count; i++)
            {
                var entry = entries[i];
                var itemHr = ppErrors != IntPtr.Zero ? Marshal.ReadInt32(ppErrors, i * sizeof(int)) : 0;

                if (itemHr < 0 || ppItemValues == IntPtr.Zero)
                {
                    nextToClear = i + 1;
                    output.Add(new TagValueDto
                    {
                        SessionId = session.SessionId,
                        NodeId = entry.NodeId,
                        DisplayName = ExtractShortName(entry.NodeId),
                        Value = null,
                        RawType = ResolveVariantTypeName(entry.CanonicalDataType),
                        Quality = OpcQualityCategory.Bad,
                        StatusCode = $"ReadError ({DcomDiagnostics.FormatHResult(itemHr)})",
                        SourceTimestampUtc = null,
                        ServerTimestampUtc = serverTimestampUtc,
                        Protocol = OpcProtocol.OpcDa
                    });
                    continue;
                }

                var itemPtr = IntPtr.Add(ppItemValues, i * itemStride);
                var header = Marshal.PtrToStructure<OPCITEMSTATE_HEADER>(itemPtr);
                var variantPtr = IntPtr.Add(itemPtr, OPCITEMSTATE_HEADER.VariantOffset);

                object? managedValue = null;
                try
                {
                    managedValue = Marshal.GetObjectForNativeVariant(variantPtr);
                }
                finally
                {
                    DcomInterop.ClearVariant(variantPtr);
                    nextToClear = i + 1;
                }

                var (formattedValue, rawType) = FormatVariantValue(managedValue, entry.CanonicalDataType);
                var quality = MapOpcQuality(header.wQuality);
                var qualityLabel = quality switch
                {
                    OpcQualityCategory.Good => "Good",
                    OpcQualityCategory.Uncertain => "Uncertain",
                    _ => "Bad"
                };

                output.Add(new TagValueDto
                {
                    SessionId = session.SessionId,
                    NodeId = entry.NodeId,
                    DisplayName = ExtractShortName(entry.NodeId),
                    Value = formattedValue,
                    RawType = rawType,
                    Quality = quality,
                    StatusCode = $"0x{header.wQuality:X4} ({qualityLabel})",
                    SourceTimestampUtc = DcomInterop.FileTimeToDateTimeOffset(header.ftTimeStamp),
                    ServerTimestampUtc = serverTimestampUtc,
                    Protocol = OpcProtocol.OpcDa
                });
            }

            return output;
        }
        finally
        {
            if (ppItemValues != IntPtr.Zero)
            {
                for (var j = nextToClear; j < variantsToClearCount; j++)
                {
                    var remainingHr = ppErrors != IntPtr.Zero ? Marshal.ReadInt32(ppErrors, j * sizeof(int)) : 0;
                    if (remainingHr >= 0)
                    {
                        var remainingVariantPtr = IntPtr.Add(ppItemValues, (j * itemStride) + OPCITEMSTATE_HEADER.VariantOffset);
                        DcomInterop.ClearVariant(remainingVariantPtr);
                    }
                }

                Marshal.FreeCoTaskMem(ppItemValues);
            }

            if (ppErrors != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(ppErrors);
            }
        }
    }

    private void EnsureItemsAddedLocked(DaSession session, string[] nodeIds)
    {
        var missing = nodeIds
            .Where(id => !session.ItemsByNodeId.ContainsKey(id))
            .ToArray();

        if (missing.Length == 0)
        {
            return;
        }

        var defs = new OPCITEMDEF[missing.Length];
        for (var i = 0; i < missing.Length; i++)
        {
            defs[i] = new OPCITEMDEF
            {
                szAccessPath = string.Empty,
                szItemID = missing[i],
                bActive = true,
                hClient = Interlocked.Increment(ref _nextClientHandle),
                dwBlobSize = 0,
                pBlob = IntPtr.Zero,
                vtRequestedDataType = 0, // VT_EMPTY = server canonical type
                wReserved = 0
            };
        }

        var ppAddResults = IntPtr.Zero;
        var ppErrors = IntPtr.Zero;

        try
        {
            var hr = session.ItemMgt.AddItems(defs.Length, defs, out ppAddResults, out ppErrors);
            if (hr < 0)
            {
                Marshal.ThrowExceptionForHR(hr);
            }

            var resultSize = Marshal.SizeOf<OPCITEMRESULT>();

            for (var i = 0; i < defs.Length; i++)
            {
                var itemHr = ppErrors != IntPtr.Zero ? Marshal.ReadInt32(ppErrors, i * sizeof(int)) : 0;
                var nodeId = missing[i];

                if (ppAddResults != IntPtr.Zero)
                {
                    var resultPtr = IntPtr.Add(ppAddResults, i * resultSize);
                    var itemResult = Marshal.PtrToStructure<OPCITEMRESULT>(resultPtr);
                    if (itemResult.pBlob != IntPtr.Zero)
                    {
                        Marshal.FreeCoTaskMem(itemResult.pBlob);
                    }

                    if (itemHr >= 0 && itemResult.hServer != 0)
                    {
                        session.ItemsByNodeId[nodeId] = new DaItemEntry(
                            nodeId,
                            defs[i].hClient,
                            itemResult.hServer,
                            itemResult.vtCanonicalDataType);
                        session.ItemAddErrors.Remove(nodeId);
                        continue;
                    }
                }

                session.ItemAddErrors[nodeId] = itemHr < 0 ? itemHr : DcomDiagnostics.E_FAIL;
            }
        }
        finally
        {
            if (ppAddResults != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(ppAddResults);
            }

            if (ppErrors != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(ppErrors);
            }
        }
    }

    private void StartOrRestartPollingLocked(DaSession session)
    {
        if (session.PollCts is not null)
        {
            try
            {
                session.PollCts.Cancel();
                session.PollCts.Dispose();
            }
            catch (ObjectDisposedException)
            {
                // Ignore.
            }
        }

        var cts = new CancellationTokenSource();
        session.PollCts = cts;
        var intervalMs = session.SamplingIntervalMs;
        session.PollTask = Task.Run(() => RunPollingLoopAsync(session, intervalMs, cts.Token), CancellationToken.None);
    }

    private async Task RunPollingLoopAsync(DaSession session, int intervalMs, CancellationToken cancellationToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(Math.Max(50, intervalMs)));

        // Perform an immediate initial read before waiting for the first tick.
        var firstRead = true;
        while (!cancellationToken.IsCancellationRequested)
        {
            if (!firstRead)
            {
                try
                {
                    if (!await timer.WaitForNextTickAsync(cancellationToken))
                    {
                        break;
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }

            var dataSource = firstRead ? OpcDataSource.Device : OpcDataSource.Cache;
            firstRead = false;

            string[] snapshot;
            lock (session.ComLock)
            {
                if (session.IsDisposed || session.SubscribedNodeIds.Count == 0)
                {
                    break;
                }

                snapshot = session.SubscribedNodeIds.ToArray();
            }

            try
            {
                var values = ReadSynchronously(session, snapshot, dataSource);

                ServerSessionDto? recoveredState = null;
                lock (session.ComLock)
                {
                    if (session.WasFaulted)
                    {
                        session.WasFaulted = false;
                        recoveredState = session.SessionInfo with
                        {
                            State = ServerSessionState.Connected,
                            LastError = null
                        };
                    }
                }

                if (recoveredState is not null && !cancellationToken.IsCancellationRequested)
                {
                    await stdoutWriter.WriteNotificationAsync(
                        WorkerNotification.Create(WorkerNotificationMethods.SessionState, recoveredState),
                        cancellationToken);
                }

                if (values.Length > 0 && !cancellationToken.IsCancellationRequested)
                {
                    await stdoutWriter.WriteNotificationAsync(
                        WorkerNotification.Create(WorkerNotificationMethods.DaValues, values),
                        cancellationToken);
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
            {
                ServerSessionDto? faultedState = null;
                lock (session.ComLock)
                {
                    if (!session.WasFaulted)
                    {
                        session.WasFaulted = true;
                        faultedState = session.SessionInfo with
                        {
                            State = ServerSessionState.Faulted,
                            LastError = ex.Message
                        };
                    }
                }

                if (faultedState is not null)
                {
                    stdoutWriter.EnqueueNotification(
                        WorkerNotification.Create(WorkerNotificationMethods.SessionState, faultedState));
                }
            }
        }
    }

    private static string? ValidateServerStatus(IOPCServer server)
    {
        var statusPtr = IntPtr.Zero;
        try
        {
            server.GetStatus(out statusPtr);
            if (statusPtr == IntPtr.Zero)
            {
                return null;
            }

            var status = Marshal.PtrToStructure<OPCSERVERSTATUS>(statusPtr);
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

    private static void NavigateToBrowseRoot(IOPCBrowseServerAddressSpace browser)
    {
        var hr = browser.ChangeBrowsePosition(OpcBrowseDirection.To, string.Empty);
        if (hr >= 0)
        {
            return;
        }

        for (var depth = 0; depth < 64; depth++)
        {
            var upHr = browser.ChangeBrowsePosition(OpcBrowseDirection.Up, string.Empty);
            if (upHr < 0)
            {
                break;
            }
        }
    }

    private static void NavigateToBrowseNode(IOPCBrowseServerAddressSpace browser, string nodeId)
    {
        var hr = browser.ChangeBrowsePosition(OpcBrowseDirection.To, nodeId);
        if (hr >= 0)
        {
            return;
        }

        var segments = nodeId.Split(['.', '/', '\\'], StringSplitOptions.RemoveEmptyEntries);
        foreach (var segment in segments)
        {
            var downHr = browser.ChangeBrowsePosition(OpcBrowseDirection.Down, segment);
            if (downHr < 0)
            {
                Marshal.ThrowExceptionForHR(downHr);
            }
        }
    }

    private static List<string> EnumerateBrowseStrings(
        IOPCBrowseServerAddressSpace browser,
        OpcBrowseType browseType,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity)
    {
        var names = new List<string>();
        IOpcEnumString? enumerator = null;
        try
        {
            var hr = browser.BrowseOPCItemIDs(browseType, string.Empty, 0, 0, out enumerator);
            if (hr < 0 || enumerator is null)
            {
                return names;
            }

            DcomInterop.ApplyProxyBlanketForInterface(enumerator, OpcGuids.IidIEnumString, credentials, authIdentity);
            var batch = new string[64];
            while (true)
            {
                var nextHr = enumerator.Next(batch.Length, batch, out var fetched);
                if (nextHr < 0)
                {
                    break;
                }

                if (fetched <= 0)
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

                if (nextHr == 1) // S_FALSE
                {
                    break;
                }
            }
        }
        finally
        {
            DcomInterop.SafeReleaseComObject(enumerator);
        }

        return names;
    }

    private static string TryGetFullItemId(IOPCBrowseServerAddressSpace browser, string shortName, string? parentNodeId)
    {
        var hr = browser.GetItemID(shortName, out var fullId);
        if (hr >= 0 && !string.IsNullOrWhiteSpace(fullId))
        {
            return fullId;
        }

        return string.IsNullOrWhiteSpace(parentNodeId)
            ? shortName
            : $"{parentNodeId}.{shortName}";
    }

    internal static OpcQualityCategory MapOpcQuality(ushort wQuality)
    {
        return (wQuality & OpcDaQualityConstants.QualityMask) switch
        {
            OpcDaQualityConstants.QualityGood => OpcQualityCategory.Good,
            OpcDaQualityConstants.QualityUncertain => OpcQualityCategory.Uncertain,
            _ => OpcQualityCategory.Bad
        };
    }

    private static (string? Value, string? RawType) FormatVariantValue(object? value, short canonicalVt)
    {
        if (value is null)
        {
            return (null, ResolveVariantTypeName(canonicalVt));
        }

        if (value is Array array)
        {
            var items = new List<string>(array.Length);
            foreach (var element in array)
            {
                items.Add(FormatScalar(element));
            }

            return ($"[{string.Join(", ", items)}]", $"{array.GetType().GetElementType()?.Name ?? "Variant"}[]");
        }

        return (FormatScalar(value), value.GetType().Name);
    }

    private static string FormatScalar(object? value) => value switch
    {
        null => string.Empty,
        DateTime dt => dt.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture),
        IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString() ?? string.Empty
    };

    private static string ResolveVariantTypeName(short vt)
    {
        var baseVt = vt & 0x0FFF;
        var isArray = (vt & 0x2000) != 0;
        var name = baseVt switch
        {
            2 => "Int16",
            3 => "Int32",
            4 => "Single",
            5 => "Double",
            6 => "Decimal",
            7 => "DateTime",
            8 => "String",
            11 => "Boolean",
            16 => "SByte",
            17 => "Byte",
            18 => "UInt16",
            19 => "UInt32",
            20 => "Int64",
            21 => "UInt64",
            _ => "Variant"
        };

        return isArray ? $"{name}[]" : name;
    }

    private static string ExtractShortName(string nodeId)
    {
        var idx = nodeId.LastIndexOfAny(['.', '/', '\\']);
        return idx >= 0 && idx < nodeId.Length - 1 ? nodeId[(idx + 1)..] : nodeId;
    }

    private static int ParseContinuationOffset(string? continuationPoint)
    {
        if (int.TryParse(continuationPoint, NumberStyles.Integer, CultureInfo.InvariantCulture, out var offset) && offset > 0)
        {
            return offset;
        }

        return 0;
    }

    private static void CleanupFailedConnection(
        IOPCServer? server,
        int serverGroupHandle,
        object? groupObj,
        object? serverObj,
        CoAuthIdentityHandle? authIdentity)
    {
        if (server is not null && serverGroupHandle != 0)
        {
            try
            {
                server.RemoveGroup(serverGroupHandle, bForce: true);
            }
            catch (COMException)
            {
                // Ignore cleanup failure.
            }
        }

        DcomInterop.SafeReleaseComObject(groupObj);
        DcomInterop.SafeReleaseComObject(serverObj);
        authIdentity?.Dispose();
    }

    private sealed record DaItemEntry(string NodeId, int ClientHandle, int ServerHandle, short CanonicalDataType);

    private sealed class DaSession(
        ServerSessionDto sessionInfo,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity,
        object serverObject,
        IOPCServer server,
        object groupObject,
        IOPCItemMgt itemMgt,
        IOPCSyncIO syncIo,
        int serverGroupHandle) : IAsyncDisposable
    {
        private int _disposed;

        public ServerSessionDto SessionInfo { get; } = sessionInfo;
        public string SessionId => SessionInfo.SessionId;
        public string Host => SessionInfo.Host;
        public string EndpointOrProgId => SessionInfo.EndpointOrProgId;
        public ConnectionCredentials? Credentials { get; } = credentials;
        public CoAuthIdentityHandle? AuthIdentity { get; } = authIdentity;
        public object ServerObject { get; } = serverObject;
        public IOPCServer Server { get; } = server;
        public object GroupObject { get; } = groupObject;
        public IOPCItemMgt ItemMgt { get; } = itemMgt;
        public IOPCSyncIO SyncIo { get; } = syncIo;
        public int ServerGroupHandle { get; } = serverGroupHandle;

        public IOPCBrowseServerAddressSpace? BrowseSpace { get; set; }
        public object ComLock { get; } = new();
        public Dictionary<string, DaItemEntry> ItemsByNodeId { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, int> ItemAddErrors { get; } = new(StringComparer.Ordinal);
        public HashSet<string> SubscribedNodeIds { get; } = new(StringComparer.Ordinal);
        public int SamplingIntervalMs { get; set; } = SubscribeTagsRequest.DefaultSamplingIntervalMs;
        public bool WasFaulted { get; set; }
        public CancellationTokenSource? PollCts { get; set; }
        public Task? PollTask { get; set; }
        public bool IsDisposed => Volatile.Read(ref _disposed) != 0;

        public async ValueTask DisposeAsync()
        {
            if (Interlocked.Exchange(ref _disposed, 1) != 0)
            {
                return;
            }

            CancellationTokenSource? cts;
            Task? pollTask;
            lock (ComLock)
            {
                cts = PollCts;
                pollTask = PollTask;
                PollCts = null;
                PollTask = null;
                SubscribedNodeIds.Clear();
            }

            if (cts is not null)
            {
                await cts.CancelAsync();
                cts.Dispose();
            }

            if (pollTask is not null)
            {
                try
                {
                    await pollTask.WaitAsync(TimeSpan.FromSeconds(2));
                }
                catch (Exception ex) when (ex is OperationCanceledException or TimeoutException)
                {
                    // Ignore shutdown wait timeout.
                }
            }

            lock (ComLock)
            {
                try
                {
                    if (ServerGroupHandle != 0)
                    {
                        Server.RemoveGroup(ServerGroupHandle, bForce: true);
                    }
                }
                catch (COMException)
                {
                    // Ignore server teardown error.
                }

                DcomInterop.SafeReleaseComObject(BrowseSpace);
                BrowseSpace = null;
                DcomInterop.SafeReleaseComObject(GroupObject);
                DcomInterop.SafeReleaseComObject(ServerObject);
                AuthIdentity?.Dispose();
            }
        }
    }
}
