using System.Diagnostics;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;

namespace IaOpcClient.Hub.Services;

public sealed partial class UnifiedScanService(
    OpcUaEngine opcUaEngine,
    IWorkerClassicHost workerClassicHost)
{
    private const string NonWindowsReason =
        "OPC DA/A&E requer COM/DCOM nativo do Windows e não é suportado neste sistema operacional.";

    public async Task<IpScanResponse> ScanAsync(
        IpScanRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var host = ValidateAndNormalizeHost(request.Host);
        var requestedProtocols = request.Protocols is { Count: > 0 }
            ? request.Protocols.Distinct().ToArray()
            : IpScanRequest.DefaultProtocols.ToArray();

        var totalSw = Stopwatch.StartNew();
        var scannedAt = DateTimeOffset.UtcNow;

        var scanUa = requestedProtocols.Contains(OpcProtocol.OpcUa);
        var classicProtocols = requestedProtocols
            .Where(p => p is OpcProtocol.OpcDa or OpcProtocol.OpcAe)
            .ToArray();

        Task<(IReadOnlyList<DiscoveredServerDto> Servers, ProtocolScanResult Result)>? uaTask = null;
        Task<(IReadOnlyList<DiscoveredServerDto> Servers, IReadOnlyList<ProtocolScanResult> Results)>? classicTask = null;

        if (scanUa)
        {
            uaTask = opcUaEngine.ScanAsync(host, request.UaPorts, request.TimeoutMs, cancellationToken);
        }

        if (classicProtocols.Length > 0)
        {
            classicTask = ScanClassicAsync(request with { Host = host, Protocols = classicProtocols }, classicProtocols, cancellationToken);
        }

        var servers = new List<DiscoveredServerDto>();
        var protocolResults = new List<ProtocolScanResult>();

        if (uaTask is not null)
        {
            var (uaServers, uaResult) = await uaTask;
            servers.AddRange(uaServers);
            protocolResults.Add(uaResult);
        }

        if (classicTask is not null)
        {
            var (classicServers, classicResults) = await classicTask;
            servers.AddRange(classicServers);
            protocolResults.AddRange(classicResults);
        }

        totalSw.Stop();

        return new IpScanResponse
        {
            Host = host,
            ScannedAtUtc = scannedAt,
            DurationMs = totalSw.ElapsedMilliseconds,
            Servers = servers,
            ProtocolResults = protocolResults
        };
    }

    public static string ValidateAndNormalizeHost(string? rawHost)
    {
        if (string.IsNullOrWhiteSpace(rawHost))
        {
            throw new OpcOperationException(
                "invalid_host",
                "Informe um endereço IP ou hostname alvo válido.",
                StatusCodes.Status400BadRequest);
        }

        var trimmed = rawHost.Trim();
        if (trimmed.Length > 253)
        {
            throw new OpcOperationException(
                "invalid_host",
                "Hostname excede o tamanho máximo permitido (253 caracteres).",
                StatusCodes.Status400BadRequest);
        }

        if (IPAddress.TryParse(trimmed, out _))
        {
            return trimmed;
        }

        if (SafeHostnameRegex().IsMatch(trimmed))
        {
            return trimmed;
        }

        throw new OpcOperationException(
            "invalid_host",
            $"Host/IP inválido: '{trimmed}'. Informe um IPv4, IPv6 ou hostname válido.",
            StatusCodes.Status400BadRequest);
    }

    private async Task<(IReadOnlyList<DiscoveredServerDto> Servers, IReadOnlyList<ProtocolScanResult> Results)> ScanClassicAsync(
        IpScanRequest request,
        OpcProtocol[] classicProtocols,
        CancellationToken cancellationToken)
    {
        if (!OperatingSystem.IsWindows())
        {
            var unsupported = classicProtocols
                .Select(p => new ProtocolScanResult
                {
                    Protocol = p,
                    Status = ProtocolScanStatus.Unsupported,
                    DurationMs = 0,
                    DiagnosticMessage = NonWindowsReason,
                    ErrorCode = "NON_WINDOWS_HOST"
                })
                .ToArray();

            return ([], unsupported);
        }

        if (!workerClassicHost.IsAvailable)
        {
            var unavailable = classicProtocols
                .Select(p => new ProtocolScanResult
                {
                    Protocol = p,
                    Status = ProtocolScanStatus.Error,
                    DurationMs = 0,
                    DiagnosticMessage = "OpcClassicWorker.exe não encontrado na pasta portable workers/.",
                    ErrorCode = "WORKER_UNAVAILABLE"
                })
                .ToArray();

            return ([], unavailable);
        }

        var sw = Stopwatch.StartNew();
        try
        {
            var (response, netCredDiag) = await workerClassicHost.ClassicScanAsync(request, cancellationToken);
            sw.Stop();

            if (!response.IsSuccess || !response.Result.HasValue)
            {
                var errMsg = CombineDiagnostics(
                    response.Error?.Message ?? "Worker Classic retornou erro no scan OPCEnum.",
                    netCredDiag);

                var errorResults = classicProtocols
                    .Select(p => new ProtocolScanResult
                    {
                        Protocol = p,
                        Status = ProtocolScanStatus.Error,
                        DurationMs = sw.ElapsedMilliseconds,
                        DiagnosticMessage = errMsg,
                        ErrorCode = response.Error is not null ? $"WORKER_{response.Error.Code}" : "WORKER_ERROR"
                    })
                    .ToArray();

                return ([], errorResults);
            }

            return ParseClassicScanResult(response.Result.Value, classicProtocols, sw.ElapsedMilliseconds, netCredDiag);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            sw.Stop();
            var errorResults = classicProtocols
                .Select(p => new ProtocolScanResult
                {
                    Protocol = p,
                    Status = ProtocolScanStatus.Error,
                    DurationMs = sw.ElapsedMilliseconds,
                    DiagnosticMessage = $"Falha ao consultar OPCEnum via Worker Classic: {ex.Message}",
                    ErrorCode = "WORKER_EXCEPTION"
                })
                .ToArray();

            return ([], errorResults);
        }
    }

    private static (IReadOnlyList<DiscoveredServerDto> Servers, IReadOnlyList<ProtocolScanResult> Results) ParseClassicScanResult(
        JsonElement resultElement,
        OpcProtocol[] classicProtocols,
        long elapsedMs,
        string? netCredDiag)
    {
        var servers = new List<DiscoveredServerDto>();
        var results = new List<ProtocolScanResult>();

        if (resultElement.ValueKind == JsonValueKind.Array)
        {
            var parsed = resultElement.Deserialize<DiscoveredServerDto[]>(WorkerIpcJson.SerializerOptions);
            if (parsed is not null)
            {
                servers.AddRange(parsed.Where(s => classicProtocols.Contains(s.Protocol)));
            }
        }
        else if (resultElement.ValueKind == JsonValueKind.Object)
        {
            if (resultElement.TryGetProperty("servers", out var serversProp) &&
                serversProp.ValueKind == JsonValueKind.Array)
            {
                var parsed = serversProp.Deserialize<DiscoveredServerDto[]>(WorkerIpcJson.SerializerOptions);
                if (parsed is not null)
                {
                    servers.AddRange(parsed.Where(s => classicProtocols.Contains(s.Protocol)));
                }
            }

            if (resultElement.TryGetProperty("protocolResults", out var resultsProp) &&
                resultsProp.ValueKind == JsonValueKind.Array)
            {
                var parsedResults = resultsProp.Deserialize<ProtocolScanResult[]>(WorkerIpcJson.SerializerOptions);
                if (parsedResults is not null)
                {
                    foreach (var pr in parsedResults.Where(r => classicProtocols.Contains(r.Protocol)))
                    {
                        results.Add(pr with { DiagnosticMessage = CombineDiagnostics(pr.DiagnosticMessage, netCredDiag) });
                    }
                }
            }
        }

        foreach (var protocol in classicProtocols)
        {
            if (!results.Any(r => r.Protocol == protocol))
            {
                var count = servers.Count(s => s.Protocol == protocol);
                results.Add(new ProtocolScanResult
                {
                    Protocol = protocol,
                    Status = ProtocolScanStatus.Ok,
                    DurationMs = elapsedMs,
                    DiagnosticMessage = CombineDiagnostics($"{count} servidor(es) encontrado(s) via OPCEnum.", netCredDiag)
                });
            }
        }

        return (servers, results);
    }

    private static string? CombineDiagnostics(string? primary, string? secondary)
    {
        if (string.IsNullOrWhiteSpace(primary))
        {
            return secondary;
        }

        if (string.IsNullOrWhiteSpace(secondary))
        {
            return primary;
        }

        return $"{primary} ({secondary})";
    }

    [GeneratedRegex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$", RegexOptions.CultureInvariant)]
    private static partial Regex SafeHostnameRegex();
}
