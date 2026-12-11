using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using IaOpcClient.Hub.Configuration;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.Shared.Paths;

namespace IaOpcClient.Hub.Services;

public sealed class WorkerClassicHost : IWorkerClassicHost, IHostedService
{
    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);

    private readonly SemaphoreSlim _lifecycleLock = new(1, 1);
    private readonly ConcurrentDictionary<string, WorkerProcessChannel> _sessionChannels = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<WorkerProcessChannel, byte> _transientChannels = new();
    private readonly ILogger<WorkerClassicHost> _logger;
    private readonly AppLogStore? _appLogStore;
    private readonly string? _configuredPath;

    private WorkerProcessChannel? _defaultChannel;
    private long _nextRequestId;
    private bool _disposed;

    public WorkerClassicHost(
        PortablePaths portablePaths,
        HubLaunchOptions launchOptions,
        IHostEnvironment environment,
        ILogger<WorkerClassicHost> logger,
        AppLogStore? appLogStore = null)
    {
        _logger = logger;
        _appLogStore = appLogStore;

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

    public event Func<WorkerNotification, Task>? NotificationReceived;

    public string? ExecutablePath => _configuredPath;

    public bool IsAvailable =>
        OperatingSystem.IsWindows() &&
        !string.IsNullOrWhiteSpace(_configuredPath) &&
        File.Exists(_configuredPath);

    public bool IsRunning
    {
        get
        {
            var channel = Volatile.Read(ref _defaultChannel);
            if (channel is not null && channel.IsRunning)
            {
                return true;
            }

            foreach (var sessionChannel in _sessionChannels.Values)
            {
                if (sessionChannel.IsRunning)
                {
                    return true;
                }
            }

            return false;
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
        await AcquireLifecycleLockOrThrowDisposedAsync(cancellationToken);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            EnsureDefaultChannelStartedLocked();
        }
        finally
        {
            _lifecycleLock.Release();
        }
    }

    public async Task<WorkerResponse> SendRequestAsync(
        string method,
        object? parameters = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(method);

        var channel = await GetOrStartDefaultChannelAsync(cancellationToken);
        return await SendOnChannelAsync(channel, method, parameters, cancellationToken);
    }

    public async Task<WorkerResponse> SendSessionRequestAsync(
        string sessionId,
        string method,
        object? parameters = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sessionId);
        ArgumentException.ThrowIfNullOrWhiteSpace(method);

        if (_sessionChannels.TryGetValue(sessionId, out var dedicatedChannel) && dedicatedChannel.IsRunning)
        {
            return await SendOnChannelAsync(dedicatedChannel, method, parameters, cancellationToken);
        }

        return await SendRequestAsync(method, parameters, cancellationToken);
    }

    public async Task<bool> PingAsync(CancellationToken cancellationToken = default)
    {
        var response = await SendRequestAsync(WorkerIpcMethods.Ping, null, cancellationToken);
        return response.IsSuccess &&
               response.Result.HasValue &&
               response.Result.Value.TryGetProperty("pong", out var pongProp) &&
               pongProp.GetBoolean();
    }

    public async Task<WorkerCapabilities> GetCapabilitiesAsync(CancellationToken cancellationToken = default)
    {
        var response = await SendRequestAsync(WorkerIpcMethods.Capabilities, null, cancellationToken);
        if (!response.IsSuccess || !response.Result.HasValue)
        {
            throw new InvalidOperationException(
                $"Worker capabilities request failed: {response.Error?.Message ?? "empty response"}");
        }

        return response.Result.Value.Deserialize<WorkerCapabilities>(WorkerIpcJson.SerializerOptions)
               ?? throw new InvalidOperationException("Failed to deserialize WorkerCapabilities.");
    }

    public async Task<(WorkerResponse Response, string? Diagnostic)> ClassicScanAsync(
        IpScanRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        return await SendWithOptionalNetCredentialsAsync(
            WorkerIpcMethods.ClassicScan,
            request,
            request.Credentials,
            bindToReturnedSession: false,
            cancellationToken);
    }

    public async Task<(WorkerResponse Response, string? Diagnostic)> DaConnectAsync(
        ServerConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var useNetCreds = request.AuthMode == OpcAuthMode.WindowsCredentials &&
                          request.Credentials is { IsAnonymous: false };

        return await SendWithOptionalNetCredentialsAsync(
            WorkerIpcMethods.DaConnect,
            request,
            useNetCreds ? request.Credentials : null,
            bindToReturnedSession: true,
            cancellationToken);
    }

    public async Task<WorkerResponse> DaDisconnectAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        return await DisconnectClassicSessionAsync(sessionId, WorkerIpcMethods.DaDisconnect, cancellationToken);
    }

    public Task<WorkerResponse> DaBrowseAsync(BrowseRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendSessionRequestAsync(request.SessionId, WorkerIpcMethods.DaBrowse, request, cancellationToken);
    }

    public Task<WorkerResponse> DaReadAsync(ReadTagsRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendSessionRequestAsync(request.SessionId, WorkerIpcMethods.DaRead, request, cancellationToken);
    }

    public Task<WorkerResponse> DaSubscribeAsync(SubscribeTagsRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendSessionRequestAsync(request.SessionId, WorkerIpcMethods.DaSubscribe, request, cancellationToken);
    }

    public Task<WorkerResponse> DaUnsubscribeAsync(UnsubscribeTagsRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendSessionRequestAsync(request.SessionId, WorkerIpcMethods.DaUnsubscribe, request, cancellationToken);
    }

    public async Task<(WorkerResponse Response, string? Diagnostic)> AeConnectAsync(
        ServerConnectionRequest request,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var useNetCreds = request.AuthMode == OpcAuthMode.WindowsCredentials &&
                          request.Credentials is { IsAnonymous: false };

        return await SendWithOptionalNetCredentialsAsync(
            WorkerIpcMethods.AeConnect,
            request,
            useNetCreds ? request.Credentials : null,
            bindToReturnedSession: true,
            cancellationToken);
    }

    public async Task<WorkerResponse> AeDisconnectAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        return await DisconnectClassicSessionAsync(sessionId, WorkerIpcMethods.AeDisconnect, cancellationToken);
    }

    public Task<WorkerResponse> AeBrowseAreasAsync(BrowseRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendSessionRequestAsync(request.SessionId, WorkerIpcMethods.AeBrowseAreas, request, cancellationToken);
    }

    public Task<WorkerResponse> AeSubscribeAsync(SubscribeAlarmsRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        return SendSessionRequestAsync(request.SessionId, WorkerIpcMethods.AeSubscribe, request, cancellationToken);
    }

    public Task<WorkerResponse> AeUnsubscribeAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sessionId);
        return SendSessionRequestAsync(sessionId, WorkerIpcMethods.AeUnsubscribe, new { sessionId }, cancellationToken);
    }

    public async Task ShutdownAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            await _lifecycleLock.WaitAsync(cancellationToken);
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

            await ShutdownAllChannelsLockedAsync(cancellationToken);
        }
        finally
        {
            _lifecycleLock.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            await _lifecycleLock.WaitAsync(CancellationToken.None);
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
            await ShutdownAllChannelsLockedAsync(CancellationToken.None);
        }
        catch (Exception ex)
        {
            HubLog.WorkerDisposeShutdownError(_logger, ex);
        }
        finally
        {
            _lifecycleLock.Release();
        }

        _lifecycleLock.Dispose();
    }

    private async Task<(WorkerResponse Response, string? Diagnostic)> SendWithOptionalNetCredentialsAsync(
        string method,
        object parameters,
        ConnectionCredentials? credentials,
        bool bindToReturnedSession,
        CancellationToken cancellationToken)
    {
        string? diagnostic = null;

        if (OperatingSystem.IsWindows() &&
            credentials is { IsAnonymous: false } &&
            IsAvailable &&
            !string.IsNullOrWhiteSpace(_configuredPath))
        {
            var workingDir = Path.GetDirectoryName(_configuredPath) ?? AppContext.BaseDirectory;
            WorkerProcessChannel? auxChannel = null;
            var win32Error = 0;
            string? win32Message = null;

            await AcquireLifecycleLockOrThrowDisposedAsync(cancellationToken);
            try
            {
                ObjectDisposedException.ThrowIf(_disposed, this);

                if (WindowsNetCredentialsProcess.TryStart(
                    _configuredPath,
                    workingDir,
                    credentials,
                    RecordWorkerStderr,
                    out var netCredProcess,
                    out win32Error,
                    out win32Message) && netCredProcess is not null)
                {
                    auxChannel = new WorkerProcessChannel(
                        netCredProcess,
                        NextRequestId,
                        DispatchNotificationAsync,
                        _logger);

                    _transientChannels[auxChannel] = 0;
                    HubLog.WorkerStarted(_logger, netCredProcess.ProcessId, _configuredPath);
                }
            }
            finally
            {
                _lifecycleLock.Release();
            }

            if (auxChannel is not null)
            {
                var transferredToSession = false;
                try
                {
                    var response = await SendOnChannelAsync(auxChannel, method, parameters, cancellationToken);
                    if (bindToReturnedSession && response.IsSuccess)
                    {
                        var sessionId = TryExtractSessionId(response.Result);
                        if (!string.IsNullOrWhiteSpace(sessionId))
                        {
                            await AcquireLifecycleLockOrThrowDisposedAsync(cancellationToken);
                            try
                            {
                                if (!_disposed && _transientChannels.TryRemove(auxChannel, out _))
                                {
                                    _sessionChannels[sessionId] = auxChannel;
                                    transferredToSession = true;
                                }
                            }
                            finally
                            {
                                _lifecycleLock.Release();
                            }
                        }
                    }

                    return (response, diagnostic);
                }
                finally
                {
                    if (!transferredToSession)
                    {
                        _transientChannels.TryRemove(auxChannel, out _);
                        await auxChannel.ShutdownAndDisposeAsync(CancellationToken.None);
                    }
                }
            }

            HubLog.WorkerNetCredentialsFallback(_logger, win32Error);
            diagnostic = $"LOGON_NETCREDENTIALS_ONLY indisponível (Win32 {win32Error}: {win32Message}); utilizando credenciais via COAUTHINFO/CoSetProxyBlanket no worker padrão.";
        }

        var fallbackResponse = await SendRequestAsync(method, parameters, cancellationToken);
        return (fallbackResponse, diagnostic);
    }

    private async Task<WorkerResponse> DisconnectClassicSessionAsync(
        string sessionId,
        string method,
        CancellationToken cancellationToken)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sessionId);

        if (_sessionChannels.TryRemove(sessionId, out var dedicatedChannel))
        {
            try
            {
                if (dedicatedChannel.IsRunning)
                {
                    return await SendOnChannelAsync(dedicatedChannel, method, new { sessionId }, cancellationToken);
                }

                return WorkerResponse.Success(NextRequestId(), new { disconnected = true, sessionId });
            }
            finally
            {
                await dedicatedChannel.ShutdownAndDisposeAsync(CancellationToken.None);
            }
        }

        return await SendRequestAsync(method, new { sessionId }, cancellationToken);
    }

    private async Task<WorkerProcessChannel> GetOrStartDefaultChannelAsync(CancellationToken cancellationToken)
    {
        var existing = Volatile.Read(ref _defaultChannel);
        if (existing is not null && existing.IsRunning)
        {
            return existing;
        }

        await AcquireLifecycleLockOrThrowDisposedAsync(cancellationToken);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            return EnsureDefaultChannelStartedLocked();
        }
        finally
        {
            _lifecycleLock.Release();
        }
    }

    private WorkerProcessChannel EnsureDefaultChannelStartedLocked()
    {
        if (!OperatingSystem.IsWindows())
        {
            throw new PlatformNotSupportedException("OPC Classic Worker is only supported on Windows.");
        }

        var existing = Volatile.Read(ref _defaultChannel);
        if (existing is not null && existing.IsRunning)
        {
            return existing;
        }

        if (existing is not null)
        {
            Interlocked.Exchange(ref _defaultChannel, null);
            _ = existing.ShutdownAndDisposeAsync(CancellationToken.None);
        }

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
                RecordWorkerStderr(e.Data);
            }
        };

        if (!process.Start())
        {
            process.Dispose();
            throw new InvalidOperationException("Failed to start OpcClassicWorker process.");
        }

        process.BeginErrorReadLine();
        var channel = new WorkerProcessChannel(
            process,
            NextRequestId,
            DispatchNotificationAsync,
            _logger);

        Interlocked.Exchange(ref _defaultChannel, channel);
        HubLog.WorkerStarted(_logger, process.Id, _configuredPath);
        return channel;
    }

    private async Task<WorkerResponse> SendOnChannelAsync(
        WorkerProcessChannel channel,
        string method,
        object? parameters,
        CancellationToken cancellationToken)
    {
        try
        {
            return await channel.SendRequestAsync(method, parameters, cancellationToken);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or JsonException)
        {
            HubLog.WorkerKilledAfterIpcDesync(_logger, ex);
            if (ReferenceEquals(Volatile.Read(ref _defaultChannel), channel))
            {
                Interlocked.CompareExchange(ref _defaultChannel, null, channel);
            }

            await channel.ShutdownAndDisposeAsync(CancellationToken.None);
            throw;
        }
    }

    private async Task ShutdownAllChannelsLockedAsync(CancellationToken cancellationToken)
    {
        var channelsToClose = new List<WorkerProcessChannel>();

        var defaultChannel = Interlocked.Exchange(ref _defaultChannel, null);
        if (defaultChannel is not null)
        {
            channelsToClose.Add(defaultChannel);
        }

        foreach (var kvp in _sessionChannels.ToArray())
        {
            if (_sessionChannels.TryRemove(kvp.Key, out var ch))
            {
                channelsToClose.Add(ch);
            }
        }

        foreach (var ch in _transientChannels.Keys.ToArray())
        {
            if (_transientChannels.TryRemove(ch, out _))
            {
                channelsToClose.Add(ch);
            }
        }

        foreach (var channel in channelsToClose)
        {
            await channel.ShutdownAndDisposeAsync(cancellationToken);
        }
    }

    private async Task DispatchNotificationAsync(WorkerNotification notification)
    {
        var handlers = NotificationReceived;
        if (handlers is null)
        {
            return;
        }

        foreach (var del in handlers.GetInvocationList())
        {
            if (del is Func<WorkerNotification, Task> handler)
            {
                try
                {
                    await handler(notification);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    HubLog.WorkerNotificationHandlerError(_logger, notification.Method, ex);
                }
            }
        }
    }

    private void RecordWorkerStderr(string line)
    {
        if (string.IsNullOrWhiteSpace(line))
        {
            return;
        }

        var redacted = AppLogStore.RedactSensitiveText(line.Trim());
        var level = InferWorkerLogLevel(redacted);
        _appLogStore?.Add(level, "WorkerClassic", redacted);
        HubLog.WorkerStderr(_logger, redacted);
    }

    private static string InferWorkerLogLevel(string line)
    {
        if (line.Contains("[Info]", StringComparison.OrdinalIgnoreCase))
        {
            return "info";
        }

        if (line.Contains("[Debug]", StringComparison.OrdinalIgnoreCase))
        {
            return "debug";
        }

        if (line.Contains("[Error]", StringComparison.OrdinalIgnoreCase) ||
            line.Contains("Erro ", StringComparison.OrdinalIgnoreCase) ||
            line.Contains("Exception", StringComparison.OrdinalIgnoreCase))
        {
            return "error";
        }

        return "warn";
    }

    private string NextRequestId() =>
        Interlocked.Increment(ref _nextRequestId).ToString(CultureInfo.InvariantCulture);

    private async Task AcquireLifecycleLockOrThrowDisposedAsync(CancellationToken cancellationToken)
    {
        try
        {
            await _lifecycleLock.WaitAsync(cancellationToken);
        }
        catch (ObjectDisposedException)
        {
            throw new ObjectDisposedException(nameof(WorkerClassicHost));
        }
    }

    private static string? TryExtractSessionId(JsonElement? result)
    {
        if (!result.HasValue || result.Value.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        if (result.Value.TryGetProperty("sessionId", out var prop) && prop.ValueKind == JsonValueKind.String)
        {
            return prop.GetString();
        }

        return null;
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

    private sealed class WorkerProcessChannel : IAsyncDisposable
    {
        private readonly Process? _standardProcess;
        private readonly WindowsNetCredentialsProcess? _netCredProcess;
        private readonly StreamWriter _stdin;
        private readonly StreamReader _stdout;
        private readonly Func<string> _nextId;
        private readonly Func<WorkerNotification, Task> _onNotification;
        private readonly ILogger _logger;
        private readonly SemaphoreSlim _writeLock = new(1, 1);
        private readonly ConcurrentDictionary<string, TaskCompletionSource<WorkerResponse>> _pending = new(StringComparer.Ordinal);
        private readonly CancellationTokenSource _readerCts = new();
        private readonly Task _readerTask;
        private int _closed;

        public WorkerProcessChannel(
            Process process,
            Func<string> nextId,
            Func<WorkerNotification, Task> onNotification,
            ILogger logger)
        {
            _standardProcess = process;
            _stdin = process.StandardInput;
            _stdout = process.StandardOutput;
            _nextId = nextId;
            _onNotification = onNotification;
            _logger = logger;
            ProcessId = process.Id;
            _readerTask = Task.Run(() => ReadStdoutLoopAsync(_readerCts.Token));
        }

        [SupportedOSPlatform("windows")]
        public WorkerProcessChannel(
            WindowsNetCredentialsProcess process,
            Func<string> nextId,
            Func<WorkerNotification, Task> onNotification,
            ILogger logger)
        {
            _netCredProcess = process;
            _stdin = process.StandardInput;
            _stdout = process.StandardOutput;
            _nextId = nextId;
            _onNotification = onNotification;
            _logger = logger;
            ProcessId = process.ProcessId;
            _readerTask = Task.Run(() => ReadStdoutLoopAsync(_readerCts.Token));
        }

        public int ProcessId { get; }

        public bool IsRunning
        {
            get
            {
                if (Volatile.Read(ref _closed) != 0)
                {
                    return false;
                }

                if (_standardProcess is not null)
                {
                    return !SafeHasExited(_standardProcess);
                }

                if (_netCredProcess is not null && OperatingSystem.IsWindows())
                {
                    return !_netCredProcess.HasExited;
                }

                return false;
            }
        }

        public async Task<WorkerResponse> SendRequestAsync(
            string method,
            object? parameters,
            CancellationToken cancellationToken)
        {
            var requestId = _nextId();
            var tcs = new TaskCompletionSource<WorkerResponse>(TaskCreationOptions.RunContinuationsAsynchronously);
            _pending[requestId] = tcs;

            try
            {
                JsonElement? paramsElement = parameters is null
                    ? null
                    : JsonSerializer.SerializeToElement(parameters, WorkerIpcJson.SerializerOptions);

                var request = new WorkerRequest(Id: requestId, Method: method, Params: paramsElement);
                var payload = JsonSerializer.Serialize(request, WorkerIpcJson.SerializerOptions);

                await _writeLock.WaitAsync(cancellationToken);
                try
                {
                    await _stdin.WriteLineAsync(payload.AsMemory(), cancellationToken);
                    await _stdin.FlushAsync(cancellationToken);
                }
                finally
                {
                    _writeLock.Release();
                }

                return await tcs.Task.WaitAsync(cancellationToken);
            }
            finally
            {
                _pending.TryRemove(requestId, out _);
            }
        }

        public async Task ShutdownAndDisposeAsync(CancellationToken cancellationToken)
        {
            if (Interlocked.Exchange(ref _closed, 1) != 0)
            {
                return;
            }

            try
            {
                if (IsProcessAliveRaw())
                {
                    using var gracefulCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    gracefulCts.CancelAfter(TimeSpan.FromSeconds(3));

                    try
                    {
                        _ = await SendRequestAsync(WorkerIpcMethods.Shutdown, null, gracefulCts.Token);
                    }
                    catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                    {
                        HubLog.WorkerGracefulShutdownError(_logger, ex);
                    }

                    try
                    {
                        using var waitCts = new CancellationTokenSource(TimeSpan.FromSeconds(3));
                        if (_standardProcess is not null)
                        {
                            await _standardProcess.WaitForExitAsync(waitCts.Token);
                        }
                        else if (_netCredProcess is not null && OperatingSystem.IsWindows())
                        {
                            await _netCredProcess.WaitForExitAsync(waitCts.Token);
                        }
                    }
                    catch (Exception ex) when (ex is OperationCanceledException or InvalidOperationException or ObjectDisposedException)
                    {
                        HubLog.WorkerGracefulShutdownError(_logger, ex);
                    }
                }
            }
            finally
            {
                _readerCts.Cancel();
                ForceKillRaw();
                FailAllPending(new IOException("OpcClassicWorker foi encerrado."));

                try
                {
                    await _readerTask.WaitAsync(TimeSpan.FromSeconds(2), CancellationToken.None);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
                {
                    // Reader already exiting.
                }

                SafeDisposeProcessRaw();
                _writeLock.Dispose();
                _readerCts.Dispose();
            }
        }

        public ValueTask DisposeAsync()
        {
            return new ValueTask(ShutdownAndDisposeAsync(CancellationToken.None));
        }

        private async Task ReadStdoutLoopAsync(CancellationToken cancellationToken)
        {
            try
            {
                while (!cancellationToken.IsCancellationRequested)
                {
                    var line = await _stdout.ReadLineAsync(cancellationToken);
                    if (line is null)
                    {
                        FailAllPending(new IOException("OpcClassicWorker closed stdout unexpectedly."));
                        break;
                    }

                    if (string.IsNullOrWhiteSpace(line))
                    {
                        continue;
                    }

                    ProcessIncomingLine(line);
                }
            }
            catch (OperationCanceledException)
            {
                // Normal shutdown.
            }
            catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
            {
                HubLog.WorkerStdoutReaderError(_logger, ex);
                FailAllPending(new IOException("Erro de leitura do stdout do OpcClassicWorker.", ex));
            }
        }

        private void ProcessIncomingLine(string line)
        {
            try
            {
                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object)
                {
                    return;
                }

                var hasId = root.TryGetProperty("id", out var idProp) &&
                            idProp.ValueKind is not JsonValueKind.Null and not JsonValueKind.Undefined;
                var hasMethod = root.TryGetProperty("method", out var methodProp) &&
                                methodProp.ValueKind == JsonValueKind.String;

                if (!hasId && hasMethod)
                {
                    var notification = JsonSerializer.Deserialize<WorkerNotification>(line, WorkerIpcJson.SerializerOptions);
                    if (notification is not null && !string.IsNullOrWhiteSpace(notification.Method))
                    {
                        _ = Task.Run(() => _onNotification(notification));
                    }

                    return;
                }

                var response = JsonSerializer.Deserialize<WorkerResponse>(line, WorkerIpcJson.SerializerOptions);
                if (response is not null && !string.IsNullOrEmpty(response.Id))
                {
                    if (_pending.TryRemove(response.Id, out var tcs))
                    {
                        tcs.TrySetResult(response);
                    }
                }
            }
            catch (JsonException ex)
            {
                HubLog.WorkerStdoutReaderError(_logger, ex);
            }
        }

        private void FailAllPending(Exception exception)
        {
            foreach (var kvp in _pending.ToArray())
            {
                if (_pending.TryRemove(kvp.Key, out var tcs))
                {
                    tcs.TrySetException(exception);
                }
            }
        }

        private bool IsProcessAliveRaw()
        {
            if (_standardProcess is not null)
            {
                return !SafeHasExited(_standardProcess);
            }

            if (_netCredProcess is not null && OperatingSystem.IsWindows())
            {
                return !_netCredProcess.HasExited;
            }

            return false;
        }

        private void ForceKillRaw()
        {
            if (!IsProcessAliveRaw())
            {
                return;
            }

            try
            {
                HubLog.WorkerTerminationTimeout(_logger, ProcessId);
                if (_standardProcess is not null)
                {
                    _standardProcess.Kill(entireProcessTree: true);
                    _standardProcess.WaitForExit(3000);
                }
                else if (_netCredProcess is not null && OperatingSystem.IsWindows())
                {
                    _netCredProcess.Kill();
                }
            }
            catch (Exception ex) when (ex is not OutOfMemoryException and not StackOverflowException)
            {
                HubLog.WorkerForceKillError(_logger, ex);
            }
        }

        private void SafeDisposeProcessRaw()
        {
            try
            {
                _standardProcess?.Dispose();
                if (_netCredProcess is not null && OperatingSystem.IsWindows())
                {
                    _netCredProcess.Dispose();
                }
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
    }
}
