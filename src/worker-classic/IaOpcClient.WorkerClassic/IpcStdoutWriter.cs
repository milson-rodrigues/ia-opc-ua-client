using System.Text.Json;
using System.Threading.Channels;
using IaOpcClient.Shared.Ipc;

namespace IaOpcClient.WorkerClassic;

internal sealed class IpcStdoutWriter : IAsyncDisposable
{
    private readonly StreamWriter _writer;
    private readonly SemaphoreSlim _writeLock = new(1, 1);
    private readonly Channel<WorkerNotification> _notificationChannel;
    private readonly CancellationTokenSource _pumpCts = new();
    private readonly Task _pumpTask;
    private int _disposed;

    public IpcStdoutWriter(StreamWriter writer)
    {
        _writer = writer ?? throw new ArgumentNullException(nameof(writer));
        _notificationChannel = Channel.CreateBounded<WorkerNotification>(new BoundedChannelOptions(256)
        {
            FullMode = BoundedChannelFullMode.DropOldest,
            SingleReader = true,
            SingleWriter = false
        });
        _pumpTask = Task.Run(PumpNotificationsAsync);
    }

    public async Task WriteResponseAsync(WorkerResponse response, CancellationToken cancellationToken = default)
    {
        var json = JsonSerializer.Serialize(response, WorkerIpcJson.SerializerOptions);
        await WriteLineLockedAsync(json, cancellationToken);
    }

    public async Task WriteNotificationAsync(WorkerNotification notification, CancellationToken cancellationToken = default)
    {
        if (Volatile.Read(ref _disposed) != 0)
        {
            return;
        }

        var json = JsonSerializer.Serialize(notification, WorkerIpcJson.SerializerOptions);
        await WriteLineLockedAsync(json, cancellationToken);
    }

    /// <summary>
    /// Non-blocking enqueue for COM callback threads (such as IOPCEventSink.OnEvent)
    /// so DCOM RPC callback threads return immediately without blocking on stdout I/O.
    /// </summary>
    public void EnqueueNotification(WorkerNotification notification)
    {
        if (Volatile.Read(ref _disposed) != 0)
        {
            return;
        }

        _ = _notificationChannel.Writer.TryWrite(notification);
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        _notificationChannel.Writer.TryComplete();
        await _pumpCts.CancelAsync();

        try
        {
            await _pumpTask.WaitAsync(TimeSpan.FromSeconds(2));
        }
        catch (Exception ex) when (ex is OperationCanceledException or TimeoutException)
        {
            // Shutdown timeout reached; exit cleanly.
        }

        _pumpCts.Dispose();
        _writeLock.Dispose();
    }

    private async Task PumpNotificationsAsync()
    {
        try
        {
            await foreach (var notification in _notificationChannel.Reader.ReadAllAsync(_pumpCts.Token))
            {
                var json = JsonSerializer.Serialize(notification, WorkerIpcJson.SerializerOptions);
                await WriteLineLockedAsync(json, _pumpCts.Token);
            }
        }
        catch (OperationCanceledException)
        {
            // Normal shutdown.
        }
        catch (ObjectDisposedException)
        {
            // Normal shutdown.
        }
        catch (IOException)
        {
            // Parent closed pipe.
        }
    }

    private async Task WriteLineLockedAsync(string jsonLine, CancellationToken cancellationToken)
    {
        await _writeLock.WaitAsync(cancellationToken);
        try
        {
            await _writer.WriteLineAsync(jsonLine.AsMemory(), cancellationToken);
            await _writer.FlushAsync(cancellationToken);
        }
        finally
        {
            _writeLock.Release();
        }
    }
}
