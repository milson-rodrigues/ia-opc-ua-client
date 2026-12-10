using System.Text.Json;
using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Ipc;

public static class WorkerIpcJson
{
    public static JsonSerializerOptions SerializerOptions { get; } = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        WriteIndented = false
    };
}

public sealed record WorkerRequest(
    string Id,
    string Method,
    JsonElement? Params = null,
    string Jsonrpc = "2.0");

public sealed record WorkerError(
    int Code,
    string Message,
    string? Details = null);

public sealed record WorkerResponse(
    string Id,
    JsonElement? Result = null,
    WorkerError? Error = null,
    string Jsonrpc = "2.0")
{
    public bool IsSuccess => Error is null;

    public static WorkerResponse Success(string id, object? result)
    {
        var element = result is null
            ? (JsonElement?)null
            : JsonSerializer.SerializeToElement(result, WorkerIpcJson.SerializerOptions);

        return new WorkerResponse(Id: id, Result: element, Error: null);
    }

    public static WorkerResponse Failure(string id, int code, string message, string? details = null)
    {
        return new WorkerResponse(Id: id, Result: null, Error: new WorkerError(code, message, details));
    }
}

public sealed record RegFreeComStatus(
    string ComDirectory,
    bool DirectoryExists,
    bool ManifestEmbedded,
    IReadOnlyList<string> DetectedDlls);

public sealed record WorkerCapabilities(
    string Architecture,
    string OsDescription,
    string RuntimeIdentifier,
    string WorkerVersion,
    bool SupportsOpcEnum,
    bool SupportsOpcDa,
    bool SupportsOpcAe,
    string ImplementationStage,
    IReadOnlyList<string> PlannedFeatures,
    RegFreeComStatus RegFreeCom);
