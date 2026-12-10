using System.Diagnostics;
using System.Globalization;
using System.Text;
using System.Text.Json;
using IaOpcClient.Hub.Configuration;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.Shared.Paths;

namespace IaOpcClient.Hub.Services;

public sealed class WorkerClassicHost : IWorkerClassicHost, IHostedService
{
    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);

    private readonly SemaphoreSlim _ipcLock = new(1, 1);
    private readonly ILogger<WorkerClassicHost> _logger;
    private readonly string? _configuredPath;

    private Process? _process;
    private long _nextRequestId;
    private bool _disposed;

    public WorkerClassicHost(
        PortablePaths portablePaths,
        HubLaunchOptions launchOptions,
        IHostEnvironment environment,
        ILogger<WorkerClassicHost> logger)
    {
        _logger = logger;

        if (!OperatingSystem.IsWindows())
        {
            _configuredPath = null;
            return;
        }

        var allowOverride = environment.IsDevelopment() || environment.IsEnvironment("Testing");
        if (!allowOverride && !string.IsNullOrWhiteSpace(launchOptions.WorkerPathOverride))
        {
            HubLog.WorkerPathOverrideIgnoredInProduction(logger);
            _configuredPath = portablePaths.ClassicWorkerExecutablePath;
        }
        else
        {
            _configuredPath = ResolveWorkerPath(portablePaths, allowOverride ? launchOptions.WorkerPathOverride : null);
        }
    }

    public string? ExecutablePath => _configuredPath;

    public bool IsAvailable =>
        OperatingSystem.IsWindows() &&
        !string.IsNullOrWhiteSpace(_configuredPath) &&
        File.Exists(_configuredPath);

    public bool IsRunning
    {
        get
        {
            var process = Volatile.Read(ref _process);
            return process is not null && !SafeHasExited(process);
        }
    }

    public string Status
    {
        get
        {
            if (!OperatingSystem.IsWindows())
            {
                return "unsupported";
            }

            if (IsRunning)
            {
                return "running";
            }

            return IsAvailable ? "stopped" : "unavailable";
        }
    }

    Task IHostedService.StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    async Task IHostedService.StopAsync(CancellationToken cancellationToken)
    {
        await ShutdownAsync(cancellationToken);
    }

    public async Task StartWorkerAsync(CancellationToken cancellationToken = default)
    {
        await AcquireLockOrThrowDisposedAsync(cancellationToken);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            EnsureProcessStartedLocked();
        }
        finally
        {
            _ipcLock.Release();
        }
    }

    public async Task<WorkerResponse> SendRequestAsync(
        string method,
        object? parameters = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(method);

        await AcquireLockOrThrowDisposedAsync(cancellationToken);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            return await SendRequestLockedAsync(method, parameters, cancellationToken);
        }
        finally
        {
            _ipcLock.Release();
        }
    }

    public async Task<bool> PingAsync(CancellationToken cancellationToken = default)
    {
        var response = await SendRequestAsync("ping", null, cancellationToken);
        return response.IsSuccess &&
               response.Result.HasValue &&
               response.Result.Value.TryGetProperty("pong", out var pongProp) &&
               pongProp.GetBoolean();
    }

    public async Task<WorkerCapabilities> GetCapabilitiesAsync(CancellationToken cancellationToken = default)
    {
        var response = await SendRequestAsync("capabilities", null, cancellationToken);
        if (!response.IsSuccess || !response.Result.HasValue)
        {
            throw new InvalidOperationException(
                $"Worker capabilities request failed: {response.Error?.Message ?? "empty response"}");
        }

        return response.Result.Value.Deserialize<WorkerCapabilities>(WorkerIpcJson.SerializerOptions)
               ?? throw new InvalidOperationException("Failed to deserialize WorkerCapabilities.");
    }

    public async Task ShutdownAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            await _ipcLock.WaitAsync(cancellationToken);
        }
        catch (ObjectDisposedException)
        {
            return;
        }

        try
        {
            if (_disposed)
            {
                return;
            }

            await ShutdownLockedAsync(cancellationToken);
        }
        finally
        {
            _ipcLock.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            await _ipcLock.WaitAsync(CancellationToken.None);
        }
        catch (ObjectDisposedException)
        {
            return;
        }

        try
        {
            if (_disposed)
            {
                return;
            }

            _disposed = true;
            await ShutdownLockedAsync(CancellationToken.None);
        }
        catch (Exception ex)
        {
            HubLog.WorkerDisposeShutdownError(_logger, ex);
        }
        finally
        {
            _ipcLock.Release();
        }

        _ipcLock.Dispose();
    }

    private async Task AcquireLockOrThrowDisposedAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _ipcLock.WaitAsync(cancellationToken);
        }
        catch (ObjectDisposedException)
        {
            throw new ObjectDisposedException(nameof(WorkerClassicHost));
        }
    }

    private void EnsureProcessStartedLocked()
    {
        if (!OperatingSystem.IsWindows())
        {
            throw new PlatformNotSupportedException("OPC Classic Worker is only supported on Windows.");
        }

        var existing = Volatile.Read(ref _process);
        if (existing is not null && !SafeHasExited(existing))
        {
            return;
        }

        ForceKillAndCleanupLocked();

        if (string.IsNullOrWhiteSpace(_configuredPath) || !File.Exists(_configuredPath))
        {
            throw new FileNotFoundException(
                "OPC Classic Worker executable was not found.",
                _configuredPath);
        }

        var workingDirectory = Path.GetDirectoryName(_configuredPath) ?? AppContext.BaseDirectory;
        var startInfo = new ProcessStartInfo
        {
            FileName = _configuredPath,
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = Utf8NoBom,
            StandardOutputEncoding = Utf8NoBom,
            StandardErrorEncoding = Utf8NoBom
        };

        var process = new Process
        {
            StartInfo = startInfo,
            EnableRaisingEvents = true
        };

        process.ErrorDataReceived += (_, e) =>
        {
            if (!string.IsNullOrWhiteSpace(e.Data))
            {
                HubLog.WorkerStderr(_logger, e.Data);
            }
        };

        if (!process.Start())
        {
            process.Dispose();
            throw new InvalidOperationException("Failed to start OpcClassicWorker process.");
        }

        process.BeginErrorReadLine();
        Interlocked.Exchange(ref _process, process);
        HubLog.WorkerStarted(_logger, process.Id, _configuredPath);
    }

    private async Task<WorkerResponse> SendRequestLockedAsync(
        string method,
        object? parameters,
        CancellationToken cancellationToken)
    {
        EnsureProcessStartedLocked();

        var process = Volatile.Read(ref _process)
            ?? throw new InvalidOperationException("OpcClassicWorker process is not running.");

        var requestId = Interlocked.Increment(ref _nextRequestId).ToString(CultureInfo.InvariantCulture);
        JsonElement? paramsElement = parameters is null
            ? null
            : JsonSerializer.SerializeToElement(parameters, WorkerIpcJson.SerializerOptions);

        var request = new WorkerRequest(Id: requestId, Method: method, Params: paramsElement);
        var payload = JsonSerializer.Serialize(request, WorkerIpcJson.SerializerOptions);

        var requestSent = false;
        try
        {
            await process.StandardInput.WriteLineAsync(payload.AsMemory(), cancellationToken);
            requestSent = true;
            await process.StandardInput.FlushAsync(cancellationToken);

            var responseLine = await process.StandardOutput.ReadLineAsync(cancellationToken);
            if (responseLine is null)
            {
                throw new IOException("OpcClassicWorker closed stdout unexpectedly before sending a response.");
            }

            var response = JsonSerializer.Deserialize<WorkerResponse>(responseLine, WorkerIpcJson.SerializerOptions)
                           ?? throw new InvalidDataException("Received invalid JSON-RPC response from OpcClassicWorker.");

            if (!string.Equals(response.Id, requestId, StringComparison.Ordinal))
            {
                throw new InvalidDataException(
                    $"JSON-RPC response id mismatch: expected '{requestId}', received '{response.Id}'.");
            }

            return response;
        }
        catch (Exception ex) when (requestSent &&
            ex is OperationCanceledException or IOException or InvalidDataException or JsonException or InvalidOperationException)
        {
            HubLog.WorkerKilledAfterIpcDesync(_logger, ex);
            ForceKillAndCleanupLocked();
            throw;
        }
    }

    private async Task ShutdownLockedAsync(CancellationToken cancellationToken)
    {
        var process = Interlocked.Exchange(ref _process, null);
        if (process is null)
        {
            return;
        }

        try
        {
            if (!SafeHasExited(process))
            {
                using var gracefulCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                gracefulCts.CancelAfter(TimeSpan.FromSeconds(3));

                try
                {
                    await TrySendShutdownCommandAsync(process, gracefulCts.Token);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    HubLog.WorkerGracefulShutdownError(_logger, ex);
                }

                try
                {
                    using var waitCts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
                    await process.WaitForExitAsync(waitCts.Token);
                }
                catch (Exception ex) when (ex is OperationCanceledException or InvalidOperationException or ObjectDisposedException)
                {
                    HubLog.WorkerGracefulShutdownError(_logger, ex);
                }
            }
        }
        finally
        {
            ForceKillProcessInstance(process);
            SafeDisposeProcess(process);
        }
    }

    private async Task TrySendShutdownCommandAsync(Process process, CancellationToken cancellationToken)
    {
        var requestId = Interlocked.Increment(ref _nextRequestId).ToString(CultureInfo.InvariantCulture);
        var request = new WorkerRequest(Id: requestId, Method: "shutdown");
        var payload = JsonSerializer.Serialize(request, WorkerIpcJson.SerializerOptions);

        await process.StandardInput.WriteLineAsync(payload.AsMemory(), cancellationToken);
        await process.StandardInput.FlushAsync(cancellationToken);

        var responseLine = await process.StandardOutput.ReadLineAsync(cancellationToken);
        if (!string.IsNullOrWhiteSpace(responseLine))
        {
            _ = JsonSerializer.Deserialize<WorkerResponse>(responseLine, WorkerIpcJson.SerializerOptions);
        }
    }

    private void ForceKillAndCleanupLocked()
    {
        var process = Interlocked.Exchange(ref _process, null);
        if (process is null)
        {
            return;
        }

        try
        {
            ForceKillProcessInstance(process);
        }
        finally
        {
            SafeDisposeProcess(process);
        }
    }

    private void ForceKillProcessInstance(Process process)
    {
        if (SafeHasExited(process))
        {
            return;
        }

        try
        {
            HubLog.WorkerTerminationTimeout(_logger, process.Id);
            process.Kill(entireProcessTree: true);
            process.WaitForExit(3000);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
        {
            HubLog.WorkerForceKillError(_logger, ex);
        }
    }

    private void SafeDisposeProcess(Process process)
    {
        try
        {
            process.Dispose();
        }
        catch (Exception ex)
        {
            HubLog.WorkerProcessDisposeError(_logger, ex);
        }
    }

    private static bool SafeHasExited(Process process)
    {
        try
        {
            return process.HasExited;
        }
        catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException)
        {
            return true;
        }
    }

    private static string ResolveWorkerPath(PortablePaths portablePaths, string? overridePath)
    {
        if (string.IsNullOrWhiteSpace(overridePath))
        {
            return portablePaths.ClassicWorkerExecutablePath;
        }

        return Path.IsPathRooted(overridePath)
            ? Path.GetFullPath(overridePath)
            : Path.GetFullPath(Path.Combine(portablePaths.BaseDirectory, overridePath));
    }
}
