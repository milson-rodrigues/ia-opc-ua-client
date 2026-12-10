using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;

namespace IaOpcClient.Hub.Services;

public interface IWorkerClassicHost : IAsyncDisposable
{
    bool IsAvailable { get; }
    bool IsRunning { get; }
    string Status { get; }
    string? ExecutablePath { get; }

    event Func<WorkerNotification, Task>? NotificationReceived;

    Task StartWorkerAsync(CancellationToken cancellationToken = default);
    Task<WorkerResponse> SendRequestAsync(string method, object? parameters = null, CancellationToken cancellationToken = default);
    Task<WorkerResponse> SendSessionRequestAsync(string sessionId, string method, object? parameters = null, CancellationToken cancellationToken = default);
    Task<bool> PingAsync(CancellationToken cancellationToken = default);
    Task<WorkerCapabilities> GetCapabilitiesAsync(CancellationToken cancellationToken = default);
    Task ShutdownAsync(CancellationToken cancellationToken = default);

    Task<(WorkerResponse Response, string? Diagnostic)> ClassicScanAsync(IpScanRequest request, CancellationToken cancellationToken = default);

    Task<(WorkerResponse Response, string? Diagnostic)> DaConnectAsync(ServerConnectionRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> DaDisconnectAsync(string sessionId, CancellationToken cancellationToken = default);
    Task<WorkerResponse> DaBrowseAsync(BrowseRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> DaReadAsync(ReadTagsRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> DaSubscribeAsync(SubscribeTagsRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> DaUnsubscribeAsync(UnsubscribeTagsRequest request, CancellationToken cancellationToken = default);

    Task<(WorkerResponse Response, string? Diagnostic)> AeConnectAsync(ServerConnectionRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> AeDisconnectAsync(string sessionId, CancellationToken cancellationToken = default);
    Task<WorkerResponse> AeBrowseAreasAsync(BrowseRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> AeSubscribeAsync(SubscribeAlarmsRequest request, CancellationToken cancellationToken = default);
    Task<WorkerResponse> AeUnsubscribeAsync(string sessionId, CancellationToken cancellationToken = default);
}
