using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.WorkerClassic.Com;

namespace IaOpcClient.WorkerClassic.Engines;

internal sealed class OpcEnumScanner(RegFreeComActivator regFreeActivator)
{
    private static readonly (Guid Catid, string Label)[] DaCategories =
    [
        (OpcGuids.CatidOpcDaServer10, "DA 1.0"),
        (OpcGuids.CatidOpcDaServer20, "DA 2.0"),
        (OpcGuids.CatidOpcDaServer30, "DA 3.0")
    ];

    public async Task<IpScanResponse> ScanAsync(IpScanRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);

        var totalStopwatch = Stopwatch.StartNew();
        var host = DcomInterop.NormalizeHost(request.Host);
        var requestedProtocols = (request.Protocols is { Count: > 0 } ? request.Protocols : IpScanRequest.DefaultProtocols)
            .Where(p => p is OpcProtocol.OpcDa or OpcProtocol.OpcAe)
            .Distinct()
            .ToArray();

        if (requestedProtocols.Length == 0)
        {
            return new IpScanResponse
            {
                Host = host,
                ScannedAtUtc = DateTimeOffset.UtcNow,
                DurationMs = totalStopwatch.ElapsedMilliseconds,
                Servers = [],
                ProtocolResults = []
            };
        }

        var timeout = TimeSpan.FromMilliseconds(request.TimeoutMs);
        var scanTask = Task.Run(() => ScanSynchronously(host, requestedProtocols, request.Credentials), CancellationToken.None);

        try
        {
            using var linkedCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            linkedCts.CancelAfter(timeout);

            var (servers, results) = await scanTask.WaitAsync(linkedCts.Token);
            totalStopwatch.Stop();

            return new IpScanResponse
            {
                Host = host,
                ScannedAtUtc = DateTimeOffset.UtcNow,
                DurationMs = totalStopwatch.ElapsedMilliseconds,
                Servers = servers,
                ProtocolResults = results
            };
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            totalStopwatch.Stop();
            var timeoutResults = requestedProtocols
                .Select(protocol => new ProtocolScanResult
                {
                    Protocol = protocol,
                    Status = ProtocolScanStatus.Error,
                    DurationMs = totalStopwatch.ElapsedMilliseconds,
                    ErrorCode = "OPCEnum_TIMEOUT",
                    DiagnosticMessage = $"Tempo limite ({request.TimeoutMs} ms) excedido ao consultar OPCEnum em '{host}'. Verifique conectividade IP, porta TCP 135 (RPC) e Firewall do Windows."
                })
                .ToArray();

            return new IpScanResponse
            {
                Host = host,
                ScannedAtUtc = DateTimeOffset.UtcNow,
                DurationMs = totalStopwatch.ElapsedMilliseconds,
                Servers = [],
                ProtocolResults = timeoutResults
            };
        }
    }

    public Guid ResolveClsid(
        string host,
        string? explicitClsid,
        string? progId,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitClsid) && Guid.TryParse(explicitClsid.Trim(), out var parsedClsid) && parsedClsid != Guid.Empty)
        {
            return parsedClsid;
        }

        if (!string.IsNullOrWhiteSpace(progId) && Guid.TryParse(progId.Trim(), out var progAsClsid) && progAsClsid != Guid.Empty)
        {
            return progAsClsid;
        }

        if (string.IsNullOrWhiteSpace(progId))
        {
            throw new ArgumentException("Informe o CLSID ou ProgID do servidor OPC Classic.");
        }

        var cleanProgId = progId.Trim();
        var isLocal = DcomInterop.IsLocalHost(host);

        // Try OPCEnum::CLSIDFromProgID first (essential for remote hosts and works locally too).
        Exception? opcEnumError = null;
        try
        {
            using var actCtx = regFreeActivator.EnterScope();
            using var ownedAuth = authIdentity is null ? CoAuthIdentityHandle.TryCreate(credentials) : null;
            var activeAuth = authIdentity ?? ownedAuth;

            object? opcEnumObj = null;
            try
            {
                opcEnumObj = CreateOpcEnumInstance(host, credentials, activeAuth, out var list2, out var list1);
                if (list2 is not null)
                {
                    list2.CLSIDFromProgID(cleanProgId, out var resolved);
                    if (resolved != Guid.Empty)
                    {
                        return resolved;
                    }
                }
                else if (list1 is not null)
                {
                    list1.CLSIDFromProgID(cleanProgId, out var resolved);
                    if (resolved != Guid.Empty)
                    {
                        return resolved;
                    }
                }
            }
            finally
            {
                DcomInterop.SafeReleaseComObject(opcEnumObj);
            }
        }
        catch (Exception ex) when (ex is COMException or UnauthorizedAccessException or InvalidCastException or OpcComException)
        {
            opcEnumError = ex;
        }

        if (isLocal && DcomInterop.TryResolveLocalClsidFromProgId(cleanProgId, out var localClsid))
        {
            return localClsid;
        }

        if (opcEnumError is not null)
        {
            var diag = DcomDiagnostics.DescribeException(opcEnumError, $"OPCEnum::CLSIDFromProgID('{cleanProgId}') em '{host}'");
            throw new InvalidOperationException(diag.FullDiagnostic, opcEnumError);
        }

        var notFound = DcomDiagnostics.DescribeHResult(
            DcomDiagnostics.CO_E_CLASSSTRING,
            $"resolver ProgID '{cleanProgId}' em '{host}'");
        throw new InvalidOperationException(notFound.FullDiagnostic);
    }

    private (IReadOnlyList<DiscoveredServerDto> Servers, IReadOnlyList<ProtocolScanResult> Results) ScanSynchronously(
        string host,
        OpcProtocol[] requestedProtocols,
        ConnectionCredentials? credentials)
    {
        using var actCtx = regFreeActivator.EnterScope();
        using var authIdentity = CoAuthIdentityHandle.TryCreate(credentials);

        var isLocal = DcomInterop.IsLocalHost(host);
        var servers = new List<DiscoveredServerDto>();
        var protocolResults = new List<ProtocolScanResult>(requestedProtocols.Length);

        object? opcEnumObj = null;
        IOPCServerList2? list2 = null;
        IOPCServerList? list1 = null;

        var activationWatch = Stopwatch.StartNew();
        try
        {
            opcEnumObj = CreateOpcEnumInstance(host, credentials, authIdentity, out list2, out list1);
            activationWatch.Stop();
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            activationWatch.Stop();
            var diag = DcomDiagnostics.DescribeException(ex, $"conectar ao OPCEnum em '{host}'");
            foreach (var protocol in requestedProtocols)
            {
                protocolResults.Add(new ProtocolScanResult
                {
                    Protocol = protocol,
                    Status = ProtocolScanStatus.Error,
                    DurationMs = activationWatch.ElapsedMilliseconds,
                    ErrorCode = diag.ErrorCode,
                    DiagnosticMessage = diag.FullDiagnostic
                });
            }

            return (servers, protocolResults);
        }

        try
        {
            foreach (var protocol in requestedProtocols)
            {
                var protoWatch = Stopwatch.StartNew();
                try
                {
                    if (protocol == OpcProtocol.OpcDa)
                    {
                        var daServers = EnumerateDaServers(host, isLocal, list2, list1, credentials, authIdentity, activationWatch.ElapsedMilliseconds);
                        servers.AddRange(daServers);
                        protoWatch.Stop();

                        protocolResults.Add(new ProtocolScanResult
                        {
                            Protocol = OpcProtocol.OpcDa,
                            Status = ProtocolScanStatus.Ok,
                            DurationMs = protoWatch.ElapsedMilliseconds,
                            DiagnosticMessage = daServers.Count > 0
                                ? $"{daServers.Count} servidor(es) OPC DA encontrado(s) via OPCEnum ({(list2 is not null ? "IOPCServerList2" : "IOPCServerList")})."
                                : "OPCEnum consultado com sucesso; nenhum servidor OPC DA registrado neste host."
                        });
                    }
                    else if (protocol == OpcProtocol.OpcAe)
                    {
                        var aeServers = EnumerateAeServers(host, isLocal, list2, list1, credentials, authIdentity, activationWatch.ElapsedMilliseconds);
                        servers.AddRange(aeServers);
                        protoWatch.Stop();

                        protocolResults.Add(new ProtocolScanResult
                        {
                            Protocol = OpcProtocol.OpcAe,
                            Status = ProtocolScanStatus.Ok,
                            DurationMs = protoWatch.ElapsedMilliseconds,
                            DiagnosticMessage = aeServers.Count > 0
                                ? $"{aeServers.Count} servidor(es) OPC A&E encontrado(s) via OPCEnum ({(list2 is not null ? "IOPCServerList2" : "IOPCServerList")})."
                                : "OPCEnum consultado com sucesso; nenhum servidor OPC A&E registrado neste host."
                        });
                    }
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    protoWatch.Stop();
                    var diag = DcomDiagnostics.DescribeException(ex, $"enumerar servidores {protocol} via OPCEnum em '{host}'");
                    protocolResults.Add(new ProtocolScanResult
                    {
                        Protocol = protocol,
                        Status = ProtocolScanStatus.Error,
                        DurationMs = protoWatch.ElapsedMilliseconds,
                        ErrorCode = diag.ErrorCode,
                        DiagnosticMessage = diag.FullDiagnostic
                    });
                }
            }
        }
        finally
        {
            DcomInterop.SafeReleaseComObject(opcEnumObj);
        }

        return (servers, protocolResults);
    }

    private object CreateOpcEnumInstance(
        string host,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity,
        out IOPCServerList2? list2,
        out IOPCServerList? list1)
    {
        list2 = null;
        list1 = null;

        try
        {
            var obj2 = DcomInterop.CreateRemoteInstance(
                OpcGuids.ClsidOpcServerList,
                host,
                credentials,
                regFreeActivator,
                OpcGuids.IidOpcServerList2,
                authIdentity);

            DcomInterop.ApplyProxyBlanketForInterface(obj2, OpcGuids.IidOpcServerList2, credentials, authIdentity);
            if (obj2 is IOPCServerList2 typedList2)
            {
                list2 = typedList2;
                return obj2;
            }

            DcomInterop.SafeReleaseComObject(obj2);
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or OpcComException && ex.HResult == DcomDiagnostics.E_NOINTERFACE)
        {
            // Fallback to legacy IOPCServerList (OPC Common 1.0) below.
        }

        var obj1 = DcomInterop.CreateRemoteInstance(
            OpcGuids.ClsidOpcServerList,
            host,
            credentials,
            regFreeActivator,
            OpcGuids.IidOpcServerList,
            authIdentity);

        DcomInterop.ApplyProxyBlanketForInterface(obj1, OpcGuids.IidOpcServerList, credentials, authIdentity);
        if (obj1 is IOPCServerList typedList1)
        {
            list1 = typedList1;
            return obj1;
        }

        DcomInterop.SafeReleaseComObject(obj1);
        throw new OpcComException(
            "OPCEnum não expõe IOPCServerList2 nem IOPCServerList (verifique proxy/stub opccomn_ps.dll).",
            DcomDiagnostics.E_NOINTERFACE);
    }

    private static List<DiscoveredServerDto> EnumerateDaServers(
        string host,
        bool isLocal,
        IOPCServerList2? list2,
        IOPCServerList? list1,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity,
        long latencyMs)
    {
        var specsByClsid = new Dictionary<Guid, List<string>>();

        foreach (var (catid, label) in DaCategories)
        {
            var clsids = EnumerateCategory(catid, list2, list1, credentials, authIdentity);
            foreach (var clsid in clsids)
            {
                if (!specsByClsid.TryGetValue(clsid, out var specs))
                {
                    specs = [];
                    specsByClsid[clsid] = specs;
                }

                if (!specs.Contains(label, StringComparer.Ordinal))
                {
                    specs.Add(label);
                }
            }
        }

        var result = new List<DiscoveredServerDto>(specsByClsid.Count);
        foreach (var (clsid, specs) in specsByClsid)
        {
            var details = TryGetClassDetails(clsid, list2, list1);
            var progId = ResolveEndpointOrProgId(clsid, details.ProgId, details.VerIndProgId);
            var displayName = ResolveFriendlyName(clsid, details.UserType, details.VerIndProgId, details.ProgId);
            var specArray = specs.ToArray();

            var descriptionParts = new List<string>();
            if (!string.IsNullOrWhiteSpace(details.UserType))
            {
                descriptionParts.Add(details.UserType.Trim());
            }

            if (!string.IsNullOrWhiteSpace(details.ProgId) &&
                !string.Equals(details.ProgId.Trim(), details.UserType?.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                descriptionParts.Add($"ProgID: {details.ProgId.Trim()}");
            }

            if (!string.IsNullOrWhiteSpace(details.VerIndProgId) &&
                !string.Equals(details.VerIndProgId.Trim(), details.ProgId?.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                descriptionParts.Add($"VerIndProgID: {details.VerIndProgId.Trim()}");
            }

            descriptionParts.Add($"Servidor OPC DA ({string.Join(", ", specArray)}) — acesso clássico a tags em tempo real via COM/DCOM.");

            result.Add(new DiscoveredServerDto
            {
                Id = $"da:{host}:{clsid:D}",
                Protocol = OpcProtocol.OpcDa,
                Name = displayName,
                Host = host,
                EndpointOrProgId = progId,
                Clsid = clsid.ToString("B").ToUpperInvariant(),
                OpcSpecifications = specArray,
                RequiresCredentialsHint = !isLocal,
                Description = string.Join(" · ", descriptionParts),
                Reachable = true,
                LatencyMs = latencyMs
            });
        }

        result.Sort((a, b) => string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        return result;
    }

    private static List<DiscoveredServerDto> EnumerateAeServers(
        string host,
        bool isLocal,
        IOPCServerList2? list2,
        IOPCServerList? list1,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity,
        long latencyMs)
    {
        var clsids = EnumerateCategory(OpcGuids.CatidOpcEventServer, list2, list1, credentials, authIdentity);
        var result = new List<DiscoveredServerDto>(clsids.Count);

        foreach (var clsid in clsids)
        {
            var details = TryGetClassDetails(clsid, list2, list1);
            var progId = ResolveEndpointOrProgId(clsid, details.ProgId, details.VerIndProgId);
            var displayName = ResolveFriendlyName(clsid, details.UserType, details.VerIndProgId, details.ProgId);
            string[] specArray = ["A&E 1.0", "A&E 1.10"];

            var descriptionParts = new List<string>();
            if (!string.IsNullOrWhiteSpace(details.UserType))
            {
                descriptionParts.Add(details.UserType.Trim());
            }

            if (!string.IsNullOrWhiteSpace(details.ProgId) &&
                !string.Equals(details.ProgId.Trim(), details.UserType?.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                descriptionParts.Add($"ProgID: {details.ProgId.Trim()}");
            }

            descriptionParts.Add("Servidor OPC A&E (Alarmes e Eventos 1.0/1.10) — assinatura de eventos via COM/DCOM.");

            result.Add(new DiscoveredServerDto
            {
                Id = $"ae:{host}:{clsid:D}",
                Protocol = OpcProtocol.OpcAe,
                Name = displayName,
                Host = host,
                EndpointOrProgId = progId,
                Clsid = clsid.ToString("B").ToUpperInvariant(),
                OpcSpecifications = specArray,
                RequiresCredentialsHint = !isLocal,
                Description = string.Join(" · ", descriptionParts),
                Reachable = true,
                LatencyMs = latencyMs
            });
        }

        result.Sort((a, b) => string.Compare(a.Name, b.Name, StringComparison.OrdinalIgnoreCase));
        return result;
    }

    private static List<Guid> EnumerateCategory(
        Guid catid,
        IOPCServerList2? list2,
        IOPCServerList? list1,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? authIdentity)
    {
        var results = new List<Guid>();
        Guid[] implemented = [catid];

        if (list2 is not null)
        {
            IOPCEnumGUID? enumerator = null;
            try
            {
                list2.EnumClassesOfCategories(1, implemented, 0, null, out enumerator);
                if (enumerator is null)
                {
                    return results;
                }

                DcomInterop.ApplyProxyBlanketForInterface(enumerator, OpcGuids.IidOpcEnumGuid, credentials, authIdentity);
                var batch = new Guid[32];
                while (true)
                {
                    var hr = enumerator.Next(batch.Length, batch, out var fetched);
                    if (hr < 0)
                    {
                        Marshal.ThrowExceptionForHR(hr);
                    }

                    if (fetched <= 0)
                    {
                        break;
                    }

                    for (var i = 0; i < fetched; i++)
                    {
                        if (batch[i] != Guid.Empty && !results.Contains(batch[i]))
                        {
                            results.Add(batch[i]);
                        }
                    }

                    if (hr == 1) // S_FALSE: no more items
                    {
                        break;
                    }
                }
            }
            finally
            {
                DcomInterop.SafeReleaseComObject(enumerator);
            }

            return results;
        }

        if (list1 is not null)
        {
            IEnumGUID? enumerator = null;
            try
            {
                list1.EnumClassesOfCategories(1, implemented, 0, null, out enumerator);
                if (enumerator is null)
                {
                    return results;
                }

                DcomInterop.ApplyProxyBlanketForInterface(enumerator, OpcGuids.IidIEnumGuid, credentials, authIdentity);
                var batch = new Guid[32];
                while (true)
                {
                    var hr = enumerator.Next(batch.Length, batch, out var fetched);
                    if (hr < 0)
                    {
                        Marshal.ThrowExceptionForHR(hr);
                    }

                    if (fetched <= 0)
                    {
                        break;
                    }

                    for (var i = 0; i < fetched; i++)
                    {
                        if (batch[i] != Guid.Empty && !results.Contains(batch[i]))
                        {
                            results.Add(batch[i]);
                        }
                    }

                    if (hr == 1)
                    {
                        break;
                    }
                }
            }
            finally
            {
                DcomInterop.SafeReleaseComObject(enumerator);
            }
        }

        return results;
    }

    private static (string? ProgId, string? UserType, string? VerIndProgId) TryGetClassDetails(
        Guid clsid,
        IOPCServerList2? list2,
        IOPCServerList? list1)
    {
        try
        {
            var id = clsid;
            if (list2 is not null)
            {
                list2.GetClassDetails(ref id, out var progId, out var userType, out var verIndProgId);
                return (progId, userType, verIndProgId);
            }

            if (list1 is not null)
            {
                list1.GetClassDetails(ref id, out var progId, out var userType);
                return (progId, userType, null);
            }
        }
        catch (COMException)
        {
            // Some third-party servers omit optional registry strings; fall back to CLSID.
        }

        return (null, null, null);
    }

    private static string ResolveEndpointOrProgId(Guid clsid, string? progId, string? verIndProgId)
    {
        if (!string.IsNullOrWhiteSpace(progId))
        {
            return progId.Trim();
        }

        if (!string.IsNullOrWhiteSpace(verIndProgId))
        {
            return verIndProgId.Trim();
        }

        return clsid.ToString("B").ToUpperInvariant();
    }

    private static string ResolveFriendlyName(Guid clsid, string? userType, string? verIndProgId, string? progId)
    {
        if (!string.IsNullOrWhiteSpace(userType))
        {
            return userType.Trim();
        }

        if (!string.IsNullOrWhiteSpace(verIndProgId))
        {
            return verIndProgId.Trim();
        }

        if (!string.IsNullOrWhiteSpace(progId))
        {
            return progId.Trim();
        }

        return string.Create(CultureInfo.InvariantCulture, $"OPC Server {clsid:B}");
    }
}
