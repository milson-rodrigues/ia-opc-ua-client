using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using IaOpcClient.Shared.Ipc;

const int MaxLineChars = 1024 * 1024; // 1 MB safety limit per JSON-RPC request line

var utf8NoBom = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
using var stdin = new StreamReader(Console.OpenStandardInput(), utf8NoBom, detectEncodingFromByteOrderMarks: false);
using var stdout = new StreamWriter(Console.OpenStandardOutput(), utf8NoBom) { AutoFlush = true };

var lineReader = new BoundedLineReader(stdin, MaxLineChars);
var workerVersion = ResolveVersion();

while (true)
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
        await WriteResponseAsync(stdout, tooLargeError);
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
        await WriteResponseAsync(stdout, parseError);
        continue;
    }

    var requestId = request?.Id ?? string.Empty;
    if (request is null || string.IsNullOrWhiteSpace(request.Method))
    {
        var invalidError = WorkerResponse.Failure(requestId, -32600, "Invalid Request");
        await WriteResponseAsync(stdout, invalidError);
        continue;
    }

    var shouldExit = false;
    WorkerResponse response;

    try
    {
        switch (request.Method.Trim().ToLowerInvariant())
        {
            case "ping":
                response = WorkerResponse.Success(requestId, new
                {
                    pong = true,
                    timestampUtc = DateTimeOffset.UtcNow,
                    pid = Environment.ProcessId
                });
                break;

            case "capabilities":
                response = WorkerResponse.Success(requestId, BuildCapabilities(workerVersion));
                break;

            case "shutdown":
                response = WorkerResponse.Success(requestId, new
                {
                    status = "shutting_down"
                });
                shouldExit = true;
                break;

            default:
                response = WorkerResponse.Failure(
                    requestId,
                    -32601,
                    $"Method '{request.Method}' not found.");
                break;
        }
    }
    catch (Exception ex)
    {
        response = WorkerResponse.Failure(requestId, -32603, "Internal error", ex.Message);
    }

    await WriteResponseAsync(stdout, response);

    if (shouldExit)
    {
        break;
    }
}

return 0;

static async Task WriteResponseAsync(StreamWriter writer, WorkerResponse response)
{
    var json = JsonSerializer.Serialize(response, WorkerIpcJson.SerializerOptions);
    await writer.WriteLineAsync(json);
    await writer.FlushAsync();
}

static WorkerCapabilities BuildCapabilities(string workerVersion)
{
    var comDirectory = Path.Combine(AppContext.BaseDirectory, "com");
    var dirExists = Directory.Exists(comDirectory);
    var dlls = dirExists
        ? Directory.EnumerateFiles(comDirectory, "*.dll", SearchOption.TopDirectoryOnly)
            .Select(Path.GetFileName)
            .Where(name => !string.IsNullOrWhiteSpace(name))
            .Select(name => name!)
            .OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
            .ToArray()
        : Array.Empty<string>();

    var regFreeStatus = new RegFreeComStatus(
        ComDirectory: comDirectory,
        DirectoryExists: dirExists,
        ManifestEmbedded: true,
        DetectedDlls: dlls);

    return new WorkerCapabilities(
        Architecture: RuntimeInformation.ProcessArchitecture.ToString(),
        OsDescription: RuntimeInformation.OSDescription,
        RuntimeIdentifier: RuntimeInformation.RuntimeIdentifier,
        WorkerVersion: workerVersion,
        SupportsOpcEnum: true,
        SupportsOpcDa: true,
        SupportsOpcAe: true,
        ImplementationStage: "ipc-scaffold",
        PlannedFeatures: ["OPCEnum", "OPC-DA", "OPC-AE", "RegFree-COM"],
        RegFreeCom: regFreeStatus);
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
