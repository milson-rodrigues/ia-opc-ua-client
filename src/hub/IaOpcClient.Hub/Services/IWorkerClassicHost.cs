using IaOpcClient.Shared.Ipc;

namespace IaOpcClient.Hub.Services;

public interface IWorkerClassicHost : IAsyncDisposable
{
    bool IsAvailable { get; }
    bool IsRunning { get; }
    string Status { get; }
    string? ExecutablePath { get; }

    Task StartWorkerAsync(CancellationToken cancellationToken = default);
    Task<WorkerResponse> SendRequestAsync(string method, object? parameters = null, CancellationToken cancellationToken = default);
    Task<bool> PingAsync(CancellationToken cancellationToken = default);
    Task<WorkerCapabilities> GetCapabilitiesAsync(CancellationToken cancellationToken = default);
    Task ShutdownAsync(CancellationToken cancellationToken = default);
}
