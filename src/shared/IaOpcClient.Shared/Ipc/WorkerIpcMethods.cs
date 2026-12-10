using System.Text.Json;

namespace IaOpcClient.Shared.Ipc;

public static class WorkerIpcMethods
{
    public const string Ping = "ping";
    public const string Capabilities = "capabilities";
    public const string Shutdown = "shutdown";

    public const string ClassicScan = "classic.scan";

    public const string DaConnect = "da.connect";
    public const string DaDisconnect = "da.disconnect";
    public const string DaBrowse = "da.browse";
    public const string DaRead = "da.read";
    public const string DaSubscribe = "da.subscribe";
    public const string DaUnsubscribe = "da.unsubscribe";

    public const string AeConnect = "ae.connect";
    public const string AeDisconnect = "ae.disconnect";
    public const string AeBrowseAreas = "ae.browseAreas";
    public const string AeSubscribe = "ae.subscribe";
    public const string AeUnsubscribe = "ae.unsubscribe";
}

public static class WorkerNotificationMethods
{
    public const string DaValues = "da.values";
    public const string AeEvents = "ae.events";
    public const string SessionState = "session.state";
}

public sealed record WorkerNotification(
    string Method,
    JsonElement? Params = null,
    string Jsonrpc = "2.0")
{
    public static WorkerNotification Create(string method, object? payload)
    {
        var element = payload is null
            ? (JsonElement?)null
            : JsonSerializer.SerializeToElement(payload, WorkerIpcJson.SerializerOptions);

        return new WorkerNotification(Method: method, Params: element);
    }
}
