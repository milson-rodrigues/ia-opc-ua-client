namespace IaOpcClient.Hub.Services;

internal static partial class HubLog
{
    [LoggerMessage(Level = LogLevel.Information, Message = "Browser auto-launch disabled via --no-browser.")]
    public static partial void BrowserAutoLaunchDisabled(ILogger logger);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Could not launch default browser automatically. Open the URL shown above manually.")]
    public static partial void BrowserLaunchFailed(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Ignoring WorkerPathOverride in Production environment; using portable default worker path.")]
    public static partial void WorkerPathOverrideIgnoredInProduction(ILogger logger);

    [LoggerMessage(Level = LogLevel.Information, Message = "Started OpcClassicWorker (PID {Pid}) from {Path}")]
    public static partial void WorkerStarted(ILogger logger, int pid, string path);

    [LoggerMessage(Level = LogLevel.Warning, Message = "WorkerClassic stderr: {Line}")]
    public static partial void WorkerStderr(ILogger logger, string line);

    [LoggerMessage(Level = LogLevel.Warning, Message = "OpcClassicWorker (PID {Pid}) did not exit in time; terminating.")]
    public static partial void WorkerTerminationTimeout(ILogger logger, int pid);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Killing OpcClassicWorker after IPC protocol error or cancellation to prevent stdout desynchronization.")]
    public static partial void WorkerKilledAfterIpcDesync(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Error while shutting down WorkerClassic during disposal.")]
    public static partial void WorkerDisposeShutdownError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Graceful shutdown command to OpcClassicWorker did not complete cleanly.")]
    public static partial void WorkerGracefulShutdownError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Failed while force-killing OpcClassicWorker.")]
    public static partial void WorkerForceKillError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Error disposing OpcClassicWorker Process instance.")]
    public static partial void WorkerProcessDisposeError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Information, Message = "Shutdown requested via API.")]
    public static partial void ShutdownRequested(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "Error while triggering application shutdown.")]
    public static partial void ShutdownTriggerError(ILogger logger, Exception exception);
}
