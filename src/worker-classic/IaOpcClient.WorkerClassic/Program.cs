using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.WorkerClassic;
using IaOpcClient.WorkerClassic.Com;
using IaOpcClient.WorkerClassic.Engines;

const int MaxLineChars = 1024 * 1024; // 1 MB safety limit per JSON-RPC request line

var dcomSecurity = DcomInterop.InitializeProcessSecurity();
using var regFreeActivator = RegFreeComActivator.Initialize();

var utf8NoBom = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
using var stdin = new StreamReader(Console.OpenStandardInput(), utf8NoBom, detectEncodingFromByteOrderMarks: false);
using var stdout = new StreamWriter(Console.OpenStandardOutput(), utf8NoBom) { AutoFlush = true };
using var stderr = new StreamWriter(Console.OpenStandardError(), utf8NoBom) { AutoFlush = true };
Console.SetError(TextWriter.Synchronized(stderr));
await using var stdoutWriter = new IpcStdoutWriter(stdout);

var scanner = new OpcEnumScanner(regFreeActivator);
await using var daEngine = new OpcDaEngine(regFreeActivator, scanner, stdoutWriter);
await using var aeEngine = new OpcAeEngine(regFreeActivator, scanner, stdoutWriter);
using var shutdownCts = new CancellationTokenSource();

var lineReader = new BoundedLineReader(stdin, MaxLineChars);
var workerVersion = ResolveVersion();

try
{
    while (!shutdownCts.IsCancellationRequested)
    {
        var readResult = await lineReader.ReadLineAsync();
        if (readResult.EndOfStream)
        {
            break;
        }

        if (readResult.TooLarge)
        {
            var tooLargeError = WorkerResponse.Failure(
                string.Empty,
                -32600,
                $"Request line exceeds maximum allowed size ({MaxLineChars} characters).");
            await stdoutWriter.WriteResponseAsync(tooLargeError);
            continue;
        }

        var line = readResult.Line;
        if (string.IsNullOrWhiteSpace(line))
        {
            continue;
        }

        WorkerRequest? request;
        try
        {
            request = JsonSerializer.Deserialize<WorkerRequest>(line, WorkerIpcJson.SerializerOptions);
        }
        catch (JsonException ex)
        {
            var parseError = WorkerResponse.Failure(string.Empty, -32700, "Parse error", ex.Message);
            await stdoutWriter.WriteResponseAsync(parseError);
            continue;
        }

        var requestId = request?.Id ?? string.Empty;
        if (request is null || string.IsNullOrWhiteSpace(request.Method))
        {
            var invalidError = WorkerResponse.Failure(requestId, -32600, "Invalid Request");
            await stdoutWriter.WriteResponseAsync(invalidError);
            continue;
        }

        var shouldExit = false;
        WorkerResponse response;

        try
        {
            var method = request.Method.Trim();
            response = method.ToLowerInvariant() switch
            {
                WorkerIpcMethods.Ping => WorkerResponse.Success(requestId, new
                {
                    pong = true,
                    timestampUtc = DateTimeOffset.UtcNow,
                    pid = Environment.ProcessId
                }),

                WorkerIpcMethods.Capabilities => WorkerResponse.Success(
                    requestId,
                    BuildCapabilities(workerVersion, regFreeActivator, dcomSecurity)),

                WorkerIpcMethods.Shutdown => await HandleShutdownAsync(requestId, shutdownCts, daEngine, aeEngine, () => shouldExit = true),

                WorkerIpcMethods.ClassicScan => await HandleClassicScanAsync(requestId, request.Params, scanner, shutdownCts.Token),

                WorkerIpcMethods.DaConnect => await HandleDaConnectAsync(requestId, request.Params, daEngine, shutdownCts.Token),
                WorkerIpcMethods.DaDisconnect => await HandleDaDisconnectAsync(requestId, request.Params, daEngine),
                WorkerIpcMethods.DaBrowse => await HandleDaBrowseAsync(requestId, request.Params, daEngine, shutdownCts.Token),
                WorkerIpcMethods.DaRead => await HandleDaReadAsync(requestId, request.Params, daEngine, shutdownCts.Token),
                WorkerIpcMethods.DaSubscribe => await HandleDaSubscribeAsync(requestId, request.Params, daEngine, shutdownCts.Token),
                WorkerIpcMethods.DaUnsubscribe => await HandleDaUnsubscribeAsync(requestId, request.Params, daEngine),

                WorkerIpcMethods.AeConnect => await HandleAeConnectAsync(requestId, request.Params, aeEngine, shutdownCts.Token),
                WorkerIpcMethods.AeDisconnect => await HandleAeDisconnectAsync(requestId, request.Params, aeEngine),
                "ae.browseareas" => await HandleAeBrowseAreasAsync(requestId, request.Params, aeEngine, shutdownCts.Token),
                WorkerIpcMethods.AeSubscribe => await HandleAeSubscribeAsync(requestId, request.Params, aeEngine, shutdownCts.Token),
                WorkerIpcMethods.AeUnsubscribe => await HandleAeUnsubscribeAsync(requestId, request.Params, aeEngine),

                _ => WorkerResponse.Failure(requestId, -32601, $"Method '{request.Method}' not found.")
            };
        }
        catch (JsonException ex)
        {
            response = WorkerResponse.Failure(requestId, -32602, "Invalid params", ex.Message);
        }
        catch (ArgumentException ex)
        {
            response = WorkerResponse.Failure(requestId, -32602, "Invalid params", ex.Message);
        }
        catch (KeyNotFoundException ex)
        {
            response = WorkerResponse.Failure(requestId, -32004, ex.Message);
        }
        catch (InvalidOperationException ex)
        {
            response = WorkerResponse.Failure(requestId, -32000, ex.Message, ex.InnerException?.Message);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            var diag = DcomDiagnostics.DescribeException(ex, request.Method);
            response = WorkerResponse.Failure(requestId, -32603, diag.Message, diag.FullDiagnostic);
        }

        await stdoutWriter.WriteResponseAsync(response);

        if (shouldExit)
        {
            break;
        }
    }
}
finally
{
    await shutdownCts.CancelAsync();
}

return 0;

static async Task<WorkerResponse> HandleShutdownAsync(
    string requestId,
    CancellationTokenSource shutdownCts,
    OpcDaEngine daEngine,
    OpcAeEngine aeEngine,
    Action markExit)
{
    markExit();
    await shutdownCts.CancelAsync();
    await daEngine.DisposeAsync();
    await aeEngine.DisposeAsync();
    return WorkerResponse.Success(requestId, new
    {
        status = "shutting_down"
    });
}

static async Task<WorkerResponse> HandleClassicScanAsync(
    string requestId,
    JsonElement? parameters,
    OpcEnumScanner scanner,
    CancellationToken cancellationToken)
{
    var scanRequest = parameters.HasValue
        ? DeserializeRequired<IpScanRequest>(parameters)
        : new IpScanRequest { Host = "127.0.0.1", Protocols = [OpcProtocol.OpcDa, OpcProtocol.OpcAe] };

    var result = await scanner.ScanAsync(scanRequest, cancellationToken);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleDaConnectAsync(
    string requestId,
    JsonElement? parameters,
    OpcDaEngine daEngine,
    CancellationToken cancellationToken)
{
    var connectRequest = DeserializeRequired<ServerConnectionRequest>(parameters);
    var requestedSessionId = ExtractOptionalString(parameters, "sessionId");
    var session = await daEngine.ConnectAsync(connectRequest, requestedSessionId, cancellationToken);
    return WorkerResponse.Success(requestId, session);
}

static async Task<WorkerResponse> HandleDaDisconnectAsync(
    string requestId,
    JsonElement? parameters,
    OpcDaEngine daEngine)
{
    var sessionId = ExtractRequiredSessionId(parameters);
    var result = await daEngine.DisconnectAsync(sessionId);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleDaBrowseAsync(
    string requestId,
    JsonElement? parameters,
    OpcDaEngine daEngine,
    CancellationToken cancellationToken)
{
    var browseRequest = DeserializeRequired<BrowseRequest>(parameters);
    var result = await daEngine.BrowseAsync(browseRequest, cancellationToken);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleDaReadAsync(
    string requestId,
    JsonElement? parameters,
    OpcDaEngine daEngine,
    CancellationToken cancellationToken)
{
    var readRequest = DeserializeRequired<ReadTagsRequest>(parameters);
    var result = await daEngine.ReadAsync(readRequest, cancellationToken);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleDaSubscribeAsync(
    string requestId,
    JsonElement? parameters,
    OpcDaEngine daEngine,
    CancellationToken cancellationToken)
{
    var subscribeRequest = DeserializeRequired<SubscribeTagsRequest>(parameters);
    var result = await daEngine.SubscribeAsync(subscribeRequest, cancellationToken);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleDaUnsubscribeAsync(
    string requestId,
    JsonElement? parameters,
    OpcDaEngine daEngine)
{
    var unsubscribeRequest = DeserializeRequired<UnsubscribeTagsRequest>(parameters);
    var result = await daEngine.UnsubscribeAsync(unsubscribeRequest);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleAeConnectAsync(
    string requestId,
    JsonElement? parameters,
    OpcAeEngine aeEngine,
    CancellationToken cancellationToken)
{
    var connectRequest = DeserializeRequired<ServerConnectionRequest>(parameters);
    var requestedSessionId = ExtractOptionalString(parameters, "sessionId");
    var session = await aeEngine.ConnectAsync(connectRequest, requestedSessionId, cancellationToken);
    return WorkerResponse.Success(requestId, session);
}

static async Task<WorkerResponse> HandleAeDisconnectAsync(
    string requestId,
    JsonElement? parameters,
    OpcAeEngine aeEngine)
{
    var sessionId = ExtractRequiredSessionId(parameters);
    var result = await aeEngine.DisconnectAsync(sessionId);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleAeBrowseAreasAsync(
    string requestId,
    JsonElement? parameters,
    OpcAeEngine aeEngine,
    CancellationToken cancellationToken)
{
    var browseRequest = DeserializeRequired<BrowseRequest>(parameters);
    var result = await aeEngine.BrowseAreasAsync(browseRequest, cancellationToken);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleAeSubscribeAsync(
    string requestId,
    JsonElement? parameters,
    OpcAeEngine aeEngine,
    CancellationToken cancellationToken)
{
    var subscribeRequest = DeserializeRequired<SubscribeAlarmsRequest>(parameters);
    var result = await aeEngine.SubscribeAsync(subscribeRequest, cancellationToken);
    return WorkerResponse.Success(requestId, result);
}

static async Task<WorkerResponse> HandleAeUnsubscribeAsync(
    string requestId,
    JsonElement? parameters,
    OpcAeEngine aeEngine)
{
    var sessionId = ExtractRequiredSessionId(parameters);
    var result = await aeEngine.UnsubscribeAsync(sessionId);
    return WorkerResponse.Success(requestId, result);
}

static T DeserializeRequired<T>(JsonElement? parameters)
{
    if (!parameters.HasValue || parameters.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
    {
        throw new ArgumentException($"Parâmetros obrigatórios ({typeof(T).Name}) não informados.");
    }

    return parameters.Value.Deserialize<T>(WorkerIpcJson.SerializerOptions)
           ?? throw new ArgumentException($"Não foi possível desserializar '{typeof(T).Name}'.");
}

static string? ExtractOptionalString(JsonElement? parameters, string propertyName)
{
    if (!parameters.HasValue || parameters.Value.ValueKind != JsonValueKind.Object)
    {
        return null;
    }

    foreach (var prop in parameters.Value.EnumerateObject())
    {
        if (prop.Name.Equals(propertyName, StringComparison.OrdinalIgnoreCase) &&
            prop.Value.ValueKind == JsonValueKind.String)
        {
            return prop.Value.GetString();
        }
    }

    return null;
}

static string ExtractRequiredSessionId(JsonElement? parameters)
{
    if (parameters.HasValue)
    {
        if (parameters.Value.ValueKind == JsonValueKind.String)
        {
            var raw = parameters.Value.GetString();
            if (!string.IsNullOrWhiteSpace(raw))
            {
                return raw.Trim();
            }
        }

        var propValue = ExtractOptionalString(parameters, "sessionId");
        if (!string.IsNullOrWhiteSpace(propValue))
        {
            return propValue.Trim();
        }
    }

    throw new ArgumentException("Parâmetro 'sessionId' é obrigatório.");
}

static ExtendedWorkerCapabilities BuildCapabilities(
    string workerVersion,
    RegFreeComActivator regFreeActivator,
    DcomProcessSecurityStatus dcomSecurity)
{
    var regFreeStatus = new ExtendedRegFreeComStatus(
        ComDirectory: regFreeActivator.ComDirectory,
        DirectoryExists: regFreeActivator.DirectoryExists,
        ManifestEmbedded: true,
        DetectedDlls: regFreeActivator.DetectedDlls,
        Mode: regFreeActivator.Mode,
        ManifestPath: regFreeActivator.ManifestPath,
        ActivationContextActive: regFreeActivator.ActivationContextActive,
        MissingDlls: regFreeActivator.MissingDlls,
        RegisteredSystemInterfaces: regFreeActivator.RegisteredSystemInterfaces,
        Diagnostic: regFreeActivator.Diagnostic);

    return new ExtendedWorkerCapabilities(
        Architecture: RuntimeInformation.ProcessArchitecture.ToString(),
        OsDescription: RuntimeInformation.OSDescription,
        RuntimeIdentifier: RuntimeInformation.RuntimeIdentifier,
        WorkerVersion: workerVersion,
        SupportsOpcEnum: true,
        SupportsOpcDa: true,
        SupportsOpcAe: true,
        ImplementationStage: "opc-classic-engine",
        PlannedFeatures: [],
        RegFreeCom: regFreeStatus,
        RegFreeComMode: regFreeActivator.Mode,
        DcomSecurity: dcomSecurity);
}

static string ResolveVersion()
{
    var informational = typeof(WorkerCapabilities).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()
        ?.InformationalVersion;

    if (!string.IsNullOrWhiteSpace(informational))
    {
        var plusIndex = informational.IndexOf('+', StringComparison.Ordinal);
        return plusIndex > 0 ? informational[..plusIndex] : informational;
    }

    return Assembly.GetExecutingAssembly().GetName().Version?.ToString() ?? "2.0.0-dev";
}

internal sealed record ExtendedRegFreeComStatus(
    string ComDirectory,
    bool DirectoryExists,
    bool ManifestEmbedded,
    IReadOnlyList<string> DetectedDlls,
    string Mode,
    string? ManifestPath,
    bool ActivationContextActive,
    IReadOnlyList<string> MissingDlls,
    IReadOnlyList<string> RegisteredSystemInterfaces,
    string Diagnostic);

internal sealed record ExtendedWorkerCapabilities(
    string Architecture,
    string OsDescription,
    string RuntimeIdentifier,
    string WorkerVersion,
    bool SupportsOpcEnum,
    bool SupportsOpcDa,
    bool SupportsOpcAe,
    string ImplementationStage,
    IReadOnlyList<string> PlannedFeatures,
    ExtendedRegFreeComStatus RegFreeCom,
    string RegFreeComMode,
    DcomProcessSecurityStatus DcomSecurity);

internal readonly record struct BoundedLineResult(string? Line, bool TooLarge, bool EndOfStream);

internal sealed class BoundedLineReader(StreamReader reader, int maxLineChars)
{
    private readonly char[] _buffer = new char[4096];
    private int _pos;
    private int _len;

    public async Task<BoundedLineResult> ReadLineAsync()
    {
        var sb = new StringBuilder();
        var tooLarge = false;
        var sawAnyChar = false;

        while (true)
        {
            if (_pos >= _len)
            {
                _len = await reader.ReadAsync(_buffer.AsMemory(0, _buffer.Length));
                _pos = 0;

                if (_len == 0)
                {
                    if (!sawAnyChar)
                    {
                        return new BoundedLineResult(null, TooLarge: false, EndOfStream: true);
                    }

                    return tooLarge
                        ? new BoundedLineResult(null, TooLarge: true, EndOfStream: false)
                        : new BoundedLineResult(TrimTrailingCarriageReturn(sb), TooLarge: false, EndOfStream: false);
                }
            }

            sawAnyChar = true;
            var newlineIndex = Array.IndexOf(_buffer, '\n', _pos, _len - _pos);
            if (newlineIndex >= 0)
            {
                var chunkLen = newlineIndex - _pos;
                if (!tooLarge)
                {
                    if (sb.Length + chunkLen > maxLineChars)
                    {
                        tooLarge = true;
                        sb.Clear();
                    }
                    else if (chunkLen > 0)
                    {
                        sb.Append(_buffer, _pos, chunkLen);
                    }
                }

                _pos = newlineIndex + 1;
                return tooLarge
                    ? new BoundedLineResult(null, TooLarge: true, EndOfStream: false)
                    : new BoundedLineResult(TrimTrailingCarriageReturn(sb), TooLarge: false, EndOfStream: false);
            }

            var remaining = _len - _pos;
            if (!tooLarge)
            {
                if (sb.Length + remaining > maxLineChars)
                {
                    tooLarge = true;
                    sb.Clear();
                }
                else if (remaining > 0)
                {
                    sb.Append(_buffer, _pos, remaining);
                }
            }

            _pos = _len;
        }
    }

    private static string TrimTrailingCarriageReturn(StringBuilder sb)
    {
        if (sb.Length > 0 && sb[^1] == '\r')
        {
            sb.Length--;
        }

        return sb.ToString();
    }
}
