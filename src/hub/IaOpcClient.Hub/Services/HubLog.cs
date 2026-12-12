using IaOpcClient.Shared.Contracts;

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

    [LoggerMessage(Level = LogLevel.Warning, Message = "WorkerClassic stdout reader terminated unexpectedly.")]
    public static partial void WorkerStdoutReaderError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Error handling WorkerClassic notification '{Method}'.")]
    public static partial void WorkerNotificationHandlerError(ILogger logger, string method, Exception exception);

    [LoggerMessage(Level = LogLevel.Warning, Message = "CreateProcessWithLogonW (LOGON_NETCREDENTIALS_ONLY) failed with Win32 error {ErrorCode}; falling back to default worker with COAUTHINFO credentials.")]
    public static partial void WorkerNetCredentialsFallback(ILogger logger, int errorCode);

    [LoggerMessage(Level = LogLevel.Information, Message = "Shutdown requested via API.")]
    public static partial void ShutdownRequested(ILogger logger);

    [LoggerMessage(Level = LogLevel.Error, Message = "Error while triggering application shutdown.")]
    public static partial void ShutdownTriggerError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Information, Message = "Regenerated own OPC UA application certificate (Thumbprint {Thumbprint}).")]
    public static partial void OwnCertificateRegenerated(ILogger logger, string thumbprint);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Own OPC UA certificate in '{StorePath}' has no accessible private key ({Reason}). Possible cause: portable folder copied without data/pki/own/private, corrupted .pfx, or invalid keyset/ACL. Cleaning own store and regenerating automatically.")]
    public static partial void OwnCertificatePrivateKeyRecovery(ILogger logger, string storePath, string reason, Exception? exception);

    [LoggerMessage(Level = LogLevel.Warning, Message = "Failed to save rejected OPC UA server certificate.")]
    public static partial void RejectedCertificateSaveError(ILogger logger, Exception exception);

    [LoggerMessage(Level = LogLevel.Information, Message = "Connected OPC UA session {SessionId} to {Endpoint} ({SecuritySummary}).")]
    public static partial void OpcUaSessionConnected(ILogger logger, string sessionId, string endpoint, string securitySummary);

    [LoggerMessage(Level = LogLevel.Information, Message = "Disconnected OPC UA session {SessionId}.")]
    public static partial void OpcUaSessionDisconnected(ILogger logger, string sessionId);

    [LoggerMessage(Level = LogLevel.Warning, Message = "OPC UA session {SessionId} KeepAlive faulted: {Status}.")]
    public static partial void OpcUaSessionKeepAliveFault(ILogger logger, string sessionId, string status);

    [LoggerMessage(Level = LogLevel.Debug, Message = "Failed to push SignalR notification '{EventName}'.")]
    public static partial void SignalRBroadcastFailed(ILogger logger, string eventName, Exception exception);

    [LoggerMessage(Level = LogLevel.Information, Message = "OPC Classic session {SessionId} ({Protocol}) connected to {Endpoint} on {Host}.")]
    public static partial void ClassicSessionConnected(ILogger logger, string sessionId, OpcProtocol protocol, string endpoint, string host);

    [LoggerMessage(Level = LogLevel.Information, Message = "OPC Classic session {SessionId} ({Protocol}) disconnected.")]
    public static partial void ClassicSessionDisconnected(ILogger logger, string sessionId, OpcProtocol protocol);

    [LoggerMessage(Level = LogLevel.Information, Message = "OPC A&E session {SessionId} area browsing unsupported: {DiagnosticMessage}")]
    public static partial void OpcAeAreaBrowsingUnsupported(ILogger logger, string sessionId, string diagnosticMessage);
}
