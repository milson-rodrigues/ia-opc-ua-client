using IaOpcClient.Hub.Hubs;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.Shared.Paths;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class UnifiedSessionManagerTests
{
    [Fact]
    public async Task SessionStateNotification_PreservesMetadataOnPartialMerge_AndCleansAlarmBufferOnDisconnect()
    {
        var tempDataDir = Path.Combine(Path.GetTempPath(), "iaopc-session-mgr-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var paths = new PortablePaths(baseDirectory: tempDataDir, dataDirectoryOverride: tempDataDir);
            using var certService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance);
            var hubContext = new RecordingHubContext();
            await using var uaEngine = new OpcUaEngine(certService, hubContext, NullLogger<OpcUaEngine>.Instance);
            var workerHost = new StubWorkerClassicHost();

            await using var manager = new UnifiedSessionManager(
                uaEngine,
                workerHost,
                hubContext,
                NullLogger<UnifiedSessionManager>.Instance);

            var connectedAt = new DateTimeOffset(2026, 12, 10, 16, 0, 0, TimeSpan.Zero);
            var initialSession = new ServerSessionDto
            {
                SessionId = "ae-session-1",
                DisplayName = "Boiler A&E Server",
                Protocol = OpcProtocol.OpcAe,
                Host = "10.20.30.40",
                EndpointOrProgId = "Plant.OpcAe.1",
                State = ServerSessionState.Connected,
                ConnectedAtUtc = connectedAt,
                SecuritySummary = "DCOM PKT_INTEGRITY"
            };

            // 1. Seed classic A&E session via full session.state notification
            await workerHost.EmitNotificationAsync(
                WorkerNotification.Create(WorkerNotificationMethods.SessionState, initialSession));

            // 2. Push an alarm event into the session's circular buffer
            var alarm = new AlarmEventDto
            {
                EventId = "evt-1",
                SessionId = "ae-session-1",
                Source = "Boiler.PT101",
                Message = "High pressure",
                Severity = 800,
                OccurredAtUtc = connectedAt.AddSeconds(5)
            };
            await workerHost.EmitNotificationAsync(
                WorkerNotification.Create(WorkerNotificationMethods.AeEvents, new[] { alarm }));

            var buffered = manager.GetAlarms("ae-session-1");
            Assert.Single(buffered);
            Assert.Equal("evt-1", buffered[0].EventId);

            // 3. Emit a PARTIAL session.state update (missing DisplayName, Host, EndpointOrProgId, ConnectedAtUtc, SecuritySummary, Protocol)
            var partialUpdate = new
            {
                sessionId = "ae-session-1",
                state = "reconnecting",
                lastError = "RPC_S_SERVER_UNAVAILABLE",
                diagnosticHint = "Verifique firewall DCOM"
            };
            await workerHost.EmitNotificationAsync(
                WorkerNotification.Create(WorkerNotificationMethods.SessionState, partialUpdate));

            var merged = Assert.Single(manager.GetSessions(), s => s.SessionId == "ae-session-1");
            Assert.Equal("Boiler A&E Server", merged.DisplayName);
            Assert.Equal(OpcProtocol.OpcAe, merged.Protocol);
            Assert.Equal("10.20.30.40", merged.Host);
            Assert.Equal("Plant.OpcAe.1", merged.EndpointOrProgId);
            Assert.Equal(connectedAt, merged.ConnectedAtUtc);
            Assert.Equal("DCOM PKT_INTEGRITY", merged.SecuritySummary);
            Assert.Equal(ServerSessionState.Reconnecting, merged.State);
            Assert.Equal("RPC_S_SERVER_UNAVAILABLE", merged.LastError);
            Assert.Equal("Verifique firewall DCOM", merged.DiagnosticHint);

            // 4. Emit Disconnected notification -> must remove session AND clean _alarmBuffers
            var disconnectUpdate = new
            {
                sessionId = "ae-session-1",
                state = "disconnected",
                lastError = "Closed by server"
            };
            await workerHost.EmitNotificationAsync(
                WorkerNotification.Create(WorkerNotificationMethods.SessionState, disconnectUpdate));

            Assert.Empty(manager.GetSessions());

            var notFound = Assert.Throws<OpcOperationException>(() => manager.GetAlarms("ae-session-1"));
            Assert.Equal("session_not_found", notFound.ErrorCode);

            // Broadcasted Disconnected event should also preserve metadata from the previous session
            var lastSessionBroadcast = Assert.IsType<ServerSessionDto>(
                hubContext.Broadcasts.Last(b => b.Method == OpcRealtimeHub.SessionStateChangedEvent).Payload);
            Assert.Equal(ServerSessionState.Disconnected, lastSessionBroadcast.State);
            Assert.Equal("Boiler A&E Server", lastSessionBroadcast.DisplayName);
            Assert.Equal("10.20.30.40", lastSessionBroadcast.Host);
        }
        finally
        {
            if (Directory.Exists(tempDataDir))
            {
                try
                {
                    Directory.Delete(tempDataDir, recursive: true);
                }
                catch (IOException)
                {
                    // Best-effort temp cleanup.
                }
            }
        }
    }

    [Fact]
    public async Task AeBrowseAreas_WhenServerReturnsENotImpl_ReturnsEmptyNodesWithFriendlyDiagnostic()
    {
        var tempDataDir = Path.Combine(Path.GetTempPath(), "iaopc-ae-browse-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var paths = new PortablePaths(baseDirectory: tempDataDir, dataDirectoryOverride: tempDataDir);
            using var certService = new OpcUaCertificateService(paths, NullLogger<OpcUaCertificateService>.Instance);
            var hubContext = new RecordingHubContext();
            await using var uaEngine = new OpcUaEngine(certService, hubContext, NullLogger<OpcUaEngine>.Instance);
            var workerHost = new StubWorkerClassicHost();

            await using var manager = new UnifiedSessionManager(
                uaEngine,
                workerHost,
                hubContext,
                NullLogger<UnifiedSessionManager>.Instance);

            var aeSession = new ServerSessionDto
            {
                SessionId = "ae-matrikon-1",
                DisplayName = "Matrikon.OPC.Simulation.1",
                Protocol = OpcProtocol.OpcAe,
                Host = "127.0.0.1",
                EndpointOrProgId = "Matrikon.OPC.Simulation.1",
                State = ServerSessionState.Connected,
                ConnectedAtUtc = DateTimeOffset.UtcNow
            };

            await workerHost.EmitNotificationAsync(
                WorkerNotification.Create(WorkerNotificationMethods.SessionState, aeSession));

            // Case 1: Worker returns graceful BrowseResponse with empty nodes and DiagnosticMessage
            workerHost.NextAeBrowseResponse = WorkerResponse.Success(
                "1",
                new BrowseResponse
                {
                    SessionId = "ae-matrikon-1",
                    ParentNodeId = null,
                    Nodes = [],
                    DiagnosticMessage = UnifiedSessionManager.AeAreaBrowserNotImplementedMessage
                });

            var graceful = await manager.BrowseAsync(new BrowseRequest { SessionId = "ae-matrikon-1" });
            Assert.Equal("ae-matrikon-1", graceful.SessionId);
            Assert.Empty(graceful.Nodes);
            Assert.False(string.IsNullOrWhiteSpace(graceful.DiagnosticMessage));
            Assert.Contains("Alarmes (A&E)", graceful.DiagnosticMessage, StringComparison.Ordinal);

            // Case 2: Defense-in-depth when worker returns raw E_NOTIMPL / NotImplementedException error
            workerHost.NextAeBrowseResponse = WorkerResponse.Failure(
                "2",
                -32603,
                "Erro COM/DCOM ao executar 'ae.browseAreas': The method or operation is not implemented.",
                "COM_0x80004001 / E_NOTIMPL");

            var fallback = await manager.BrowseAsync(new BrowseRequest { SessionId = "ae-matrikon-1" });
            Assert.Equal("ae-matrikon-1", fallback.SessionId);
            Assert.Empty(fallback.Nodes);
            Assert.False(string.IsNullOrWhiteSpace(fallback.DiagnosticMessage));
            Assert.Contains("CreateAreaBrowser", fallback.DiagnosticMessage, StringComparison.Ordinal);
            Assert.Contains("Alarmes (A&E)", fallback.DiagnosticMessage, StringComparison.Ordinal);
        }
        finally
        {
            if (Directory.Exists(tempDataDir))
            {
                try
                {
                    Directory.Delete(tempDataDir, recursive: true);
                }
                catch (IOException)
                {
                    // Best-effort temp cleanup.
                }
            }
        }
    }

    private sealed class StubWorkerClassicHost : IWorkerClassicHost
    {
        public bool IsAvailable => true;
        public bool IsRunning => true;
        public string Status => "running";
        public string? ExecutablePath => null;

        public event Func<WorkerNotification, Task>? NotificationReceived;

        public Task EmitNotificationAsync(WorkerNotification notification)
        {
            return NotificationReceived?.Invoke(notification) ?? Task.CompletedTask;
        }

        public Task StartWorkerAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task<WorkerResponse> SendRequestAsync(string method, object? parameters = null, CancellationToken cancellationToken = default) =>
            Task.FromResult(WorkerResponse.Success("1", new { ok = true }));
        public Task<WorkerResponse> SendSessionRequestAsync(string sessionId, string method, object? parameters = null, CancellationToken cancellationToken = default) =>
            Task.FromResult(WorkerResponse.Success("1", new { ok = true }));
        public Task<bool> PingAsync(CancellationToken cancellationToken = default) => Task.FromResult(true);
        public Task<WorkerCapabilities> GetCapabilitiesAsync(CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task ShutdownAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task<(WorkerResponse Response, string? Diagnostic)> ClassicScanAsync(IpScanRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<(WorkerResponse Response, string? Diagnostic)> DaConnectAsync(ServerConnectionRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<WorkerResponse> DaDisconnectAsync(string sessionId, CancellationToken cancellationToken = default) =>
            Task.FromResult(WorkerResponse.Success("1", new { disconnected = true }));
        public Task<WorkerResponse> DaBrowseAsync(BrowseRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<WorkerResponse> DaReadAsync(ReadTagsRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<WorkerResponse> DaSubscribeAsync(SubscribeTagsRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<WorkerResponse> DaUnsubscribeAsync(UnsubscribeTagsRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<(WorkerResponse Response, string? Diagnostic)> AeConnectAsync(ServerConnectionRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<WorkerResponse> AeDisconnectAsync(string sessionId, CancellationToken cancellationToken = default) =>
            Task.FromResult(WorkerResponse.Success("1", new { disconnected = true }));
        public WorkerResponse? NextAeBrowseResponse { get; set; }

        public Task<WorkerResponse> AeBrowseAreasAsync(BrowseRequest request, CancellationToken cancellationToken = default) =>
            NextAeBrowseResponse is not null
                ? Task.FromResult(NextAeBrowseResponse)
                : throw new NotImplementedException();
        public Task<WorkerResponse> AeSubscribeAsync(SubscribeAlarmsRequest request, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public Task<WorkerResponse> AeUnsubscribeAsync(string sessionId, CancellationToken cancellationToken = default) =>
            throw new NotImplementedException();
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }

    private sealed class RecordingHubContext : IHubContext<OpcRealtimeHub>
    {
        private readonly RecordingHubClients _clients = new();

        public List<(string Method, object? Payload)> Broadcasts => _clients.Broadcasts;
        public IHubClients Clients => _clients;
        public IGroupManager Groups => throw new NotImplementedException();

        private sealed class RecordingHubClients : IHubClients
        {
            private readonly RecordingClientProxy _all = new();

            public List<(string Method, object? Payload)> Broadcasts => _all.Broadcasts;
            public IClientProxy All => _all;
            public IClientProxy AllExcept(IReadOnlyList<string> excludedConnectionIds) => _all;
            public IClientProxy Client(string connectionId) => _all;
            public IClientProxy Clients(IReadOnlyList<string> connectionIds) => _all;
            public IClientProxy Group(string groupName) => _all;
            public IClientProxy GroupExcept(string groupName, IReadOnlyList<string> excludedConnectionIds) => _all;
            public IClientProxy Groups(IReadOnlyList<string> groupNames) => _all;
            public IClientProxy User(string userId) => _all;
            public IClientProxy Users(IReadOnlyList<string> userIds) => _all;
        }

        private sealed class RecordingClientProxy : IClientProxy
        {
            public List<(string Method, object? Payload)> Broadcasts { get; } = [];

            public Task SendCoreAsync(string method, object?[] args, CancellationToken cancellationToken = default)
            {
                Broadcasts.Add((method, args.Length > 0 ? args[0] : null));
                return Task.CompletedTask;
            }
        }
    }
}
