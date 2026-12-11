using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using IaOpcClient.Hub.Security;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Contracts;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Opc.Ua;
using Opc.Ua.Configuration;
using Opc.Ua.Server;
using Xunit;
using SharedBrowseRequest = IaOpcClient.Shared.Contracts.BrowseRequest;
using SharedBrowseResponse = IaOpcClient.Shared.Contracts.BrowseResponse;

namespace IaOpcClient.Tests;

public sealed class InMemoryOpcUaTestServer : IAsyncLifetime, IDisposable
{
    public const string ServerApplicationName = "IA OPC Test Plant Server";
    public const string ValidUsername = "operator";
    public const string ValidPassword = "PlantPass#2026";
    public const string TemperatureNodeId = "ns=2;s=Plant.Temperature";
    public const string PressureNodeId = "ns=2;s=Plant.Pressure";
    public const string UncertainNodeId = "ns=2;s=Plant.UncertainSensor";
    public const string PlantFolderNodeId = "ns=2;s=Plant";

    private readonly string _tempPkiDir = Path.Combine(
        Path.GetTempPath(),
        "iaopc-test-ua-server-" + Guid.NewGuid().ToString("N"));

    private TestPlantServer? _server;

    public int Port { get; private set; }
    public string EndpointUrl => $"opc.tcp://127.0.0.1:{Port}";
    public string ServerCertificateThumbprint { get; private set; } = string.Empty;

    public async Task InitializeAsync()
    {
        Port = AllocateFreeLoopbackPort();
        var telemetry = DefaultTelemetry.Create(_ => { });

        var ownPath = Path.Combine(_tempPkiDir, "own");
        var trustedPath = Path.Combine(_tempPkiDir, "trusted");
        var issuersPath = Path.Combine(_tempPkiDir, "issuers");
        var rejectedPath = Path.Combine(_tempPkiDir, "rejected");
        Directory.CreateDirectory(ownPath);
        Directory.CreateDirectory(trustedPath);
        Directory.CreateDirectory(issuersPath);
        Directory.CreateDirectory(rejectedPath);

        var config = new ApplicationConfiguration(telemetry)
        {
            ApplicationName = ServerApplicationName,
            ApplicationUri = "urn:127.0.0.1:IaOpcTestPlantServer",
            ProductUri = "https://github.com/milson-rodrigues/ia-opc-ua-client/test-server",
            ApplicationType = ApplicationType.Server,
            SecurityConfiguration = new SecurityConfiguration
            {
                ApplicationCertificate = new CertificateIdentifier
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = ownPath,
                    SubjectName = "CN=IA OPC Test Plant Server, O=IaOpcClient, DC=127.0.0.1"
                },
                TrustedPeerCertificates = new CertificateTrustList
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = trustedPath
                },
                TrustedIssuerCertificates = new CertificateTrustList
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = issuersPath
                },
                RejectedCertificateStore = new CertificateTrustList
                {
                    StoreType = CertificateStoreType.Directory,
                    StorePath = rejectedPath
                },
                AutoAcceptUntrustedCertificates = true,
                RejectSHA1SignedCertificates = false,
                MinimumCertificateKeySize = 2048
            },
            TransportConfigurations = [],
            TransportQuotas = new TransportQuotas
            {
                OperationTimeout = 15000,
                MaxStringLength = 1048576,
                MaxByteStringLength = 4194304,
                MaxArrayLength = 65535,
                MaxMessageSize = 4194304,
                MaxBufferSize = 65535,
                ChannelLifetime = 300000,
                SecurityTokenLifetime = 3600000
            },
            ServerConfiguration = new ServerConfiguration
            {
                BaseAddresses = [EndpointUrl],
                MinRequestThreadCount = 2,
                MaxRequestThreadCount = 16,
                MaxQueuedRequestCount = 200,
                SecurityPolicies =
                [
                    new ServerSecurityPolicy
                    {
                        SecurityMode = MessageSecurityMode.None,
                        SecurityPolicyUri = SecurityPolicies.None
                    },
                    new ServerSecurityPolicy
                    {
                        SecurityMode = MessageSecurityMode.SignAndEncrypt,
                        SecurityPolicyUri = SecurityPolicies.Basic256Sha256
                    }
                ],
                UserTokenPolicies =
                [
                    new UserTokenPolicy(UserTokenType.Anonymous),
                    new UserTokenPolicy(UserTokenType.UserName)
                    {
                        SecurityPolicyUri = SecurityPolicies.Basic256Sha256
                    }
                ],
                MaxSessionCount = 50,
                MinSessionTimeout = 5000,
                MaxSessionTimeout = 300000,
                MaxBrowseContinuationPoints = 20,
                MaxQueryContinuationPoints = 10,
                MaxHistoryContinuationPoints = 10,
                MaxRequestAge = 600000,
                MinPublishingInterval = 50,
                MaxPublishingInterval = 60000,
                PublishingResolution = 50,
                MaxSubscriptionLifetime = 600000,
                MaxMessageQueueSize = 100,
                MaxNotificationQueueSize = 100,
                MaxNotificationsPerPublish = 1000,
                MinMetadataSamplingInterval = 1000
            }
        };

        await config.ValidateAsync(ApplicationType.Server, CancellationToken.None);

        var appInstance = new ApplicationInstance(config, telemetry);
        var hasCert = await appInstance.CheckApplicationInstanceCertificatesAsync(silent: true, ct: CancellationToken.None);
        Assert.True(hasCert, "Test OPC UA server failed to generate its application certificate.");

        var serverCert = await config.SecurityConfiguration.ApplicationCertificate.FindAsync(
            needPrivateKey: false,
            applicationUri: null,
            telemetry: telemetry,
            ct: CancellationToken.None);
        Assert.NotNull(serverCert);
        ServerCertificateThumbprint = serverCert.Thumbprint.ToUpperInvariant();

        _server = new TestPlantServer();
        await appInstance.StartAsync(_server);
    }

    public void SetTemperature(double value)
    {
        _server?.NodeManager?.SetTemperature(value);
    }

    public void Dispose()
    {
        _server?.Dispose();
        _server = null;
    }

    public async Task DisposeAsync()
    {
        if (_server is not null)
        {
            await _server.StopAsync();
            _server.Dispose();
            _server = null;
        }

        if (Directory.Exists(_tempPkiDir))
        {
            try
            {
                Directory.Delete(_tempPkiDir, recursive: true);
            }
            catch (IOException)
            {
                // Best-effort temp cleanup.
            }
        }
    }

    private static int AllocateFreeLoopbackPort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private sealed class TestPlantServer : StandardServer
    {
        public TestPlantNodeManager? NodeManager { get; private set; }

        protected override MasterNodeManager CreateMasterNodeManager(
            IServerInternal server,
            ApplicationConfiguration configuration)
        {
            NodeManager = new TestPlantNodeManager(server, configuration);
            return new MasterNodeManager(server, configuration, null, [NodeManager]);
        }

        protected override void OnServerStarted(IServerInternal server)
        {
            base.OnServerStarted(server);
            server.SessionManager.ImpersonateUser += OnImpersonateUser;
        }

        private static void OnImpersonateUser(ISession session, ImpersonateEventArgs args)
        {
            if (args.NewIdentity is UserNameIdentityToken userNameToken)
            {
                var password = userNameToken.DecryptedPassword is { Length: > 0 }
                    ? Encoding.UTF8.GetString(userNameToken.DecryptedPassword)
                    : string.Empty;

                if (string.Equals(userNameToken.UserName, ValidUsername, StringComparison.Ordinal) &&
                    string.Equals(password, ValidPassword, StringComparison.Ordinal))
                {
                    args.Identity = new UserIdentity(userNameToken);
                    return;
                }

                throw ServiceResultException.Create(
                    Opc.Ua.StatusCodes.BadUserAccessDenied,
                    "Invalid test OPC UA credentials.");
            }
        }
    }

    private sealed class TestPlantNodeManager : CustomNodeManager2
    {
        private BaseDataVariableState? _temperature;

        public TestPlantNodeManager(IServerInternal server, ApplicationConfiguration configuration)
            : base(server, configuration, "urn:iaopc:test:plant")
        {
            SystemContext.NodeIdFactory = this;
        }

        public override void CreateAddressSpace(IDictionary<NodeId, IList<IReference>> externalReferences)
        {
            lock (Lock)
            {
                if (!externalReferences.TryGetValue(ObjectIds.ObjectsFolder, out var references))
                {
                    references = new List<IReference>();
                    externalReferences[ObjectIds.ObjectsFolder] = references;
                }

                var plantFolder = new FolderState(null)
                {
                    SymbolicName = "Plant",
                    ReferenceTypeId = ReferenceTypes.Organizes,
                    TypeDefinitionId = ObjectTypeIds.FolderType,
                    NodeId = new NodeId("Plant", NamespaceIndex),
                    BrowseName = new QualifiedName("Plant", NamespaceIndex),
                    DisplayName = new LocalizedText("en", "Plant"),
                    Description = new LocalizedText("en", "Test industrial plant area"),
                    WriteMask = AttributeWriteMask.None,
                    UserWriteMask = AttributeWriteMask.None,
                    EventNotifier = EventNotifiers.None
                };

                plantFolder.AddReference(ReferenceTypes.Organizes, true, ObjectIds.ObjectsFolder);
                references.Add(new NodeStateReference(ReferenceTypes.Organizes, false, plantFolder.NodeId));

                _temperature = new BaseDataVariableState(plantFolder)
                {
                    SymbolicName = "Temperature",
                    ReferenceTypeId = ReferenceTypes.Organizes,
                    TypeDefinitionId = VariableTypeIds.BaseDataVariableType,
                    NodeId = new NodeId("Plant.Temperature", NamespaceIndex),
                    BrowseName = new QualifiedName("Temperature", NamespaceIndex),
                    DisplayName = new LocalizedText("en", "Temperature"),
                    Description = new LocalizedText("en", "Boiler temperature"),
                    DataType = DataTypeIds.Double,
                    ValueRank = ValueRanks.Scalar,
                    AccessLevel = AccessLevels.CurrentReadOrWrite,
                    UserAccessLevel = AccessLevels.CurrentReadOrWrite,
                    Value = 25.5d,
                    StatusCode = Opc.Ua.StatusCodes.Good,
                    Timestamp = DateTime.UtcNow
                };
                plantFolder.AddChild(_temperature);

                var pressure = new BaseDataVariableState(plantFolder)
                {
                    SymbolicName = "Pressure",
                    ReferenceTypeId = ReferenceTypes.Organizes,
                    TypeDefinitionId = VariableTypeIds.BaseDataVariableType,
                    NodeId = new NodeId("Plant.Pressure", NamespaceIndex),
                    BrowseName = new QualifiedName("Pressure", NamespaceIndex),
                    DisplayName = new LocalizedText("en", "Pressure"),
                    Description = new LocalizedText("en", "Line pressure"),
                    DataType = DataTypeIds.Int32,
                    ValueRank = ValueRanks.Scalar,
                    AccessLevel = AccessLevels.CurrentRead,
                    UserAccessLevel = AccessLevels.CurrentRead,
                    Value = 101,
                    StatusCode = Opc.Ua.StatusCodes.Good,
                    Timestamp = DateTime.UtcNow
                };
                plantFolder.AddChild(pressure);

                var uncertain = new BaseDataVariableState(plantFolder)
                {
                    SymbolicName = "UncertainSensor",
                    ReferenceTypeId = ReferenceTypes.Organizes,
                    TypeDefinitionId = VariableTypeIds.BaseDataVariableType,
                    NodeId = new NodeId("Plant.UncertainSensor", NamespaceIndex),
                    BrowseName = new QualifiedName("UncertainSensor", NamespaceIndex),
                    DisplayName = new LocalizedText("en", "UncertainSensor"),
                    Description = new LocalizedText("en", "Uncertain sensor reading"),
                    DataType = DataTypeIds.Double,
                    ValueRank = ValueRanks.Scalar,
                    AccessLevel = AccessLevels.CurrentRead,
                    UserAccessLevel = AccessLevels.CurrentRead,
                    Value = 42.25d,
                    StatusCode = Opc.Ua.StatusCodes.UncertainInitialValue,
                    Timestamp = DateTime.UtcNow
                };
                plantFolder.AddChild(uncertain);

                AddPredefinedNode(SystemContext, plantFolder);
            }
        }

        public void SetTemperature(double newValue)
        {
            lock (Lock)
            {
                if (_temperature is null)
                {
                    return;
                }

                _temperature.Value = newValue;
                _temperature.StatusCode = Opc.Ua.StatusCodes.Good;
                _temperature.Timestamp = DateTime.UtcNow;
                _temperature.ClearChangeMasks(SystemContext, includeChildren: false);
            }
        }
    }
}

public sealed class OpcUaIntegrationTests(InMemoryOpcUaTestServer uaServer)
    : IClassFixture<InMemoryOpcUaTestServer>
{
    [Fact]
    public async Task Scan_DiscoversInMemoryOpcUaServer_WithApplicationNameAndEndpoints()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        var scanReq = new IpScanRequest
        {
            Host = "127.0.0.1",
            Protocols = [OpcProtocol.OpcUa],
            UaPorts = [uaServer.Port],
            TimeoutMs = 5000
        };

        using var response = await client.PostAsJsonAsync("/api/scan", scanReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var scanResp = await response.Content.ReadFromJsonAsync<IpScanResponse>(ContractJson.SerializerOptions);
        Assert.NotNull(scanResp);
        Assert.Equal("127.0.0.1", scanResp.Host);

        var discovered = Assert.Single(
            scanResp.Servers,
            s => s.Protocol == OpcProtocol.OpcUa &&
                 string.Equals(s.ApplicationUri, "urn:127.0.0.1:IaOpcTestPlantServer", StringComparison.Ordinal));
        Assert.Equal(InMemoryOpcUaTestServer.ServerApplicationName, discovered.Name);
        Assert.Contains($":{uaServer.Port}", discovered.EndpointOrProgId, StringComparison.Ordinal);
        Assert.Contains("UA 1.05", discovered.OpcSpecifications);
        Assert.False(discovered.RequiresCredentialsHint);
        Assert.Contains(discovered.Endpoints, ep => ep.SecurityMode == OpcUaSecurityMode.None);
        Assert.Contains(discovered.Endpoints, ep =>
            ep.SecurityMode == OpcUaSecurityMode.SignAndEncrypt &&
            ep.SecurityPolicyName == "Basic256Sha256" &&
            ep.UserTokenTypes.Contains(OpcUaUserTokenType.UserName));

        var uaResult = Assert.Single(scanResp.ProtocolResults, r => r.Protocol == OpcProtocol.OpcUa);
        Assert.Equal(ProtocolScanStatus.Ok, uaResult.Status);
    }

    [Theory]
    [InlineData("opc.tcp://127.0.0.1:{0}")]
    [InlineData("127.0.0.1:{0}")]
    public async Task Scan_WithOpcTcpUrlOrHostPort_UsesExplicitPortWithDefaultUaPorts(string hostTemplate)
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        // Intentionally use default UaPorts (which do NOT include the ephemeral uaServer.Port)
        var scanReq = new IpScanRequest
        {
            Host = string.Format(System.Globalization.CultureInfo.InvariantCulture, hostTemplate, uaServer.Port),
            Protocols = [OpcProtocol.OpcUa],
            UaPorts = IpScanRequest.CreateDefaultUaPorts(),
            TimeoutMs = 5000
        };

        Assert.DoesNotContain(uaServer.Port, scanReq.UaPorts);

        using var response = await client.PostAsJsonAsync("/api/scan", scanReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var scanResp = await response.Content.ReadFromJsonAsync<IpScanResponse>(ContractJson.SerializerOptions);
        Assert.NotNull(scanResp);
        Assert.Equal("127.0.0.1", scanResp.Host);

        var discovered = Assert.Single(
            scanResp.Servers,
            s => s.Protocol == OpcProtocol.OpcUa &&
                 string.Equals(s.ApplicationUri, "urn:127.0.0.1:IaOpcTestPlantServer", StringComparison.Ordinal));
        Assert.Equal(InMemoryOpcUaTestServer.ServerApplicationName, discovered.Name);
        Assert.Contains($":{uaServer.Port}", discovered.EndpointOrProgId, StringComparison.Ordinal);

        var uaResult = Assert.Single(scanResp.ProtocolResults, r => r.Protocol == OpcProtocol.OpcUa);
        Assert.Equal(ProtocolScanStatus.Ok, uaResult.Status);
    }

    [Fact]
    public async Task Scan_InvalidSchemeHttp_Returns400BadRequest()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        var scanReq = new IpScanRequest
        {
            Host = "http://127.0.0.1:4840",
            Protocols = [OpcProtocol.OpcUa],
            TimeoutMs = 2000
        };

        using var response = await client.PostAsJsonAsync("/api/scan", scanReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("invalid_host", doc.RootElement.GetProperty("error").GetString());
        Assert.False(string.IsNullOrWhiteSpace(doc.RootElement.GetProperty("message").GetString()));
    }

    [Fact]
    public async Task Session_UntrustedServerRejected_SavedToRejected_AndTrustedConnects()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        var connectReq = new ServerConnectionRequest
        {
            DisplayName = "Untrusted Test",
            Protocol = OpcProtocol.OpcUa,
            Host = "127.0.0.1",
            EndpointOrProgId = uaServer.EndpointUrl,
            SecurityMode = OpcUaSecurityMode.None,
            AuthMode = OpcAuthMode.Anonymous,
            AutoAcceptUntrustedCertificate = false
        };

        // 1. First connection must fail with 403 because server certificate is not yet trusted
        using var rejectedResp = await client.PostAsJsonAsync("/api/sessions", connectReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.Forbidden, rejectedResp.StatusCode);

        using var rejectedDoc = JsonDocument.Parse(await rejectedResp.Content.ReadAsStringAsync());
        Assert.Equal("opcua_certificate_untrusted", rejectedDoc.RootElement.GetProperty("error").GetString());

        // 2. Server certificate must now appear in data/pki/rejected/ via GET /api/certificates
        var certs = await client.GetFromJsonAsync<CertificateInfoDto[]>("/api/certificates", ContractJson.SerializerOptions);
        Assert.NotNull(certs);
        Assert.Contains(certs, c =>
            c.Store == CertificateStoreKind.Rejected &&
            string.Equals(c.Thumbprint, uaServer.ServerCertificateThumbprint, StringComparison.OrdinalIgnoreCase));

        // 3. Approve (Trust) the server certificate
        using var trustResp = await client.PostAsJsonAsync(
            "/api/certificates/trust",
            new TrustCertificateRequest
            {
                Thumbprint = uaServer.ServerCertificateThumbprint,
                Action = CertificateTrustAction.Trust
            },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, trustResp.StatusCode);

        // 4. Now connecting with AutoAcceptUntrustedCertificate=false MUST succeed!
        using var okResp = await client.PostAsJsonAsync("/api/sessions", connectReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.Created, okResp.StatusCode);

        var session = await okResp.Content.ReadFromJsonAsync<ServerSessionDto>(ContractJson.SerializerOptions);
        Assert.NotNull(session);
        Assert.Equal(ServerSessionState.Connected, session.State);

        // Clean disconnect
        using var delResp = await client.DeleteAsync($"/api/sessions/{session.SessionId}");
        Assert.Equal(HttpStatusCode.OK, delResp.StatusCode);
    }

    [Fact]
    public async Task Session_BrowseReadSubscribeAndUserNameAuth_EndToEnd()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);
        var uaEngine = factory.Services.GetRequiredService<OpcUaEngine>();

        uaServer.SetTemperature(25.5d);

        // 1. Connect anonymously with AutoAcceptUntrustedCertificate=true
        var anonReq = new ServerConnectionRequest
        {
            DisplayName = "Plant Anon",
            Protocol = OpcProtocol.OpcUa,
            Host = "127.0.0.1",
            EndpointOrProgId = uaServer.EndpointUrl,
            SecurityMode = OpcUaSecurityMode.None,
            AuthMode = OpcAuthMode.Anonymous,
            AutoAcceptUntrustedCertificate = true
        };

        using var connectResp = await client.PostAsJsonAsync("/api/sessions", anonReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.Created, connectResp.StatusCode);
        var session = await connectResp.Content.ReadFromJsonAsync<ServerSessionDto>(ContractJson.SerializerOptions);
        Assert.NotNull(session);
        Assert.Equal(ServerSessionState.Connected, session.State);

        // 2. Verify GET /api/sessions lists active session
        var sessions = await client.GetFromJsonAsync<ServerSessionDto[]>("/api/sessions", ContractJson.SerializerOptions);
        Assert.NotNull(sessions);
        Assert.Contains(sessions, s => s.SessionId == session.SessionId);

        // 3. Browse ObjectsFolder -> find Plant folder
        using var rootBrowseResp = await client.PostAsJsonAsync(
            "/api/browse",
            new SharedBrowseRequest { SessionId = session.SessionId },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, rootBrowseResp.StatusCode);
        var rootBrowse = await rootBrowseResp.Content.ReadFromJsonAsync<SharedBrowseResponse>(ContractJson.SerializerOptions);
        Assert.NotNull(rootBrowse);
        var plantNode = Assert.Single(rootBrowse.Nodes, n => n.NodeId == InMemoryOpcUaTestServer.PlantFolderNodeId);
        Assert.Equal(BrowseNodeClass.Folder, plantNode.NodeClass);
        Assert.True(plantNode.HasChildren);

        // 4. Browse Plant folder -> find Temperature, Pressure, UncertainSensor
        using var plantBrowseResp = await client.PostAsJsonAsync(
            "/api/browse",
            new SharedBrowseRequest { SessionId = session.SessionId, NodeId = InMemoryOpcUaTestServer.PlantFolderNodeId },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, plantBrowseResp.StatusCode);
        var plantBrowse = await plantBrowseResp.Content.ReadFromJsonAsync<SharedBrowseResponse>(ContractJson.SerializerOptions);
        Assert.NotNull(plantBrowse);

        var tempNode = Assert.Single(plantBrowse.Nodes, n => n.NodeId == InMemoryOpcUaTestServer.TemperatureNodeId);
        Assert.Equal(BrowseNodeClass.Variable, tempNode.NodeClass);
        Assert.Equal("Double", tempNode.DataType);
        Assert.Equal("Read/Write", tempNode.AccessLevel);
        Assert.Equal("Boiler temperature", tempNode.Description);
        Assert.False(tempNode.HasChildren);

        // 5. Batch read including Uncertain value preservation
        using var readResp = await client.PostAsJsonAsync(
            "/api/monitoring/read",
            new ReadTagsRequest
            {
                SessionId = session.SessionId,
                NodeIds =
                [
                    InMemoryOpcUaTestServer.TemperatureNodeId,
                    InMemoryOpcUaTestServer.PressureNodeId,
                    InMemoryOpcUaTestServer.UncertainNodeId
                ]
            },
            ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, readResp.StatusCode);

        var values = await readResp.Content.ReadFromJsonAsync<TagValueDto[]>(ContractJson.SerializerOptions);
        Assert.NotNull(values);
        Assert.Equal(3, values.Length);

        var tempVal = Assert.Single(values, v => v.NodeId == InMemoryOpcUaTestServer.TemperatureNodeId);
        Assert.Equal("25.5", tempVal.Value);
        Assert.Equal(OpcQualityCategory.Good, tempVal.Quality);
        Assert.Equal(OpcProtocol.OpcUa, tempVal.Protocol);

        var pressVal = Assert.Single(values, v => v.NodeId == InMemoryOpcUaTestServer.PressureNodeId);
        Assert.Equal("101", pressVal.Value);
        Assert.Equal(OpcQualityCategory.Good, pressVal.Quality);

        var uncertainVal = Assert.Single(values, v => v.NodeId == InMemoryOpcUaTestServer.UncertainNodeId);
        Assert.Equal("42.25", uncertainVal.Value);
        Assert.Equal(OpcQualityCategory.Uncertain, uncertainVal.Quality);

        // 6. Real OPC UA Subscription receiving live value change
        var changedTcs = new TaskCompletionSource<TagValueDto>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Handler(TagValueDto[] batch)
        {
            foreach (var item in batch)
            {
                if (item.SessionId == session.SessionId &&
                    item.NodeId == InMemoryOpcUaTestServer.TemperatureNodeId &&
                    item.Value == "78.9")
                {
                    changedTcs.TrySetResult(item);
                }
            }
        }

        uaEngine.TagValuesPublished += Handler;
        try
        {
            using var subResp = await client.PostAsJsonAsync(
                "/api/monitoring/subscribe",
                new SubscribeTagsRequest
                {
                    SessionId = session.SessionId,
                    NodeIds = [InMemoryOpcUaTestServer.TemperatureNodeId],
                    SamplingIntervalMs = 100
                },
                ContractJson.SerializerOptions);
            Assert.Equal(HttpStatusCode.OK, subResp.StatusCode);

            // Trigger real value mutation on the OPC UA server
            await Task.Delay(250);
            uaServer.SetTemperature(78.9d);

            var notification = await changedTcs.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.Equal("78.9", notification.Value);
            Assert.Equal(OpcQualityCategory.Good, notification.Quality);

            using var unsubResp = await client.PostAsJsonAsync(
                "/api/monitoring/unsubscribe",
                new UnsubscribeTagsRequest
                {
                    SessionId = session.SessionId,
                    NodeIds = [InMemoryOpcUaTestServer.TemperatureNodeId]
                },
                ContractJson.SerializerOptions);
            Assert.Equal(HttpStatusCode.OK, unsubResp.StatusCode);
        }
        finally
        {
            uaEngine.TagValuesPublished -= Handler;
        }

        // Disconnect anonymous session
        using var disconnectResp = await client.DeleteAsync($"/api/sessions/{session.SessionId}");
        Assert.Equal(HttpStatusCode.OK, disconnectResp.StatusCode);

        // 7. Connect with UserName + SignAndEncrypt (Basic256Sha256)
        var userReq = new ServerConnectionRequest
        {
            DisplayName = "Plant Secure User",
            Protocol = OpcProtocol.OpcUa,
            Host = "127.0.0.1",
            EndpointOrProgId = uaServer.EndpointUrl,
            SecurityMode = OpcUaSecurityMode.SignAndEncrypt,
            SecurityPolicy = "Basic256Sha256",
            AuthMode = OpcAuthMode.UserName,
            Credentials = new ConnectionCredentials(
                Username: InMemoryOpcUaTestServer.ValidUsername,
                Password: InMemoryOpcUaTestServer.ValidPassword),
            AutoAcceptUntrustedCertificate = true
        };

        using var secureResp = await client.PostAsJsonAsync("/api/sessions", userReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.Created, secureResp.StatusCode);
        var secureSession = await secureResp.Content.ReadFromJsonAsync<ServerSessionDto>(ContractJson.SerializerOptions);
        Assert.NotNull(secureSession);
        Assert.Contains("SignAndEncrypt", secureSession.SecuritySummary, StringComparison.Ordinal);
        Assert.Contains("Basic256Sha256", secureSession.SecuritySummary, StringComparison.Ordinal);

        using var delSecureResp = await client.DeleteAsync($"/api/sessions/{secureSession.SessionId}");
        Assert.Equal(HttpStatusCode.OK, delSecureResp.StatusCode);

        // 8. Wrong password must be rejected with 403
        var badUserReq = userReq with
        {
            Credentials = new ConnectionCredentials(
                Username: InMemoryOpcUaTestServer.ValidUsername,
                Password: "WrongPassword!")
        };
        using var badUserResp = await client.PostAsJsonAsync("/api/sessions", badUserReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.Forbidden, badUserResp.StatusCode);
    }

    [Fact]
    public async Task SignalRHub_EnforcesAuthAndOrigin_AndAllowsAuthenticatedNegotiate()
    {
        using var factory = new HubWebApplicationFactory();
        var token = factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;

        // 1. Unauthenticated negotiate -> 401
        using (var anonClient = factory.CreateClient())
        {
            using var resp = await anonClient.PostAsync("/hubs/opc/negotiate?negotiateVersion=1", content: null);
            Assert.Equal(HttpStatusCode.Unauthorized, resp.StatusCode);
        }

        // 2. Evil cross-port Origin -> 403
        using (var badOriginClient = factory.CreateClient())
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, "/hubs/opc/negotiate?negotiateVersion=1");
            req.Headers.Add(SessionTokenService.HeaderName, token);
            req.Headers.Add("Origin", "http://127.0.0.1:9999");

            using var resp = await badOriginClient.SendAsync(req);
            Assert.Equal(HttpStatusCode.Forbidden, resp.StatusCode);
        }

        // 3. Valid X-Session-Token header -> 200 OK negotiate response
        using (var authClient = CreateAuthenticatedClient(factory))
        {
            using var resp = await authClient.PostAsync("/hubs/opc/negotiate?negotiateVersion=1", content: null);
            Assert.Equal(HttpStatusCode.OK, resp.StatusCode);

            using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync());
            Assert.True(doc.RootElement.TryGetProperty("availableTransports", out _));
        }

        // 4. Valid cookie + XMLHttpRequest + same-origin -> 200 OK
        using (var cookieClient = factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false }))
        {
            using var req = new HttpRequestMessage(HttpMethod.Post, "/hubs/opc/negotiate?negotiateVersion=1");
            req.Headers.Add("Cookie", $"iaopc_session={token}");
            req.Headers.Add("Origin", "http://localhost");
            req.Headers.Add("Sec-Fetch-Site", "same-origin");
            req.Headers.Add("X-Requested-With", "XMLHttpRequest");

            using var resp = await cookieClient.SendAsync(req);
            Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        }
    }

    [Fact]
    public void FormatValue_SupportsMultidimensionalMatrixWithoutThrowing()
    {
        var matrix2D = new int[,]
        {
            { 1, 2, 3 },
            { 4, 5, 6 }
        };

        var formatted = OpcUaEngine.FormatValue(matrix2D);
        Assert.Equal("[1, 2, 3, 4, 5, 6]", formatted);

        var largeMatrix = new int[10, 5];
        var counter = 0;
        for (var r = 0; r < 10; r++)
        {
            for (var c = 0; c < 5; c++)
            {
                largeMatrix[r, c] = ++counter;
            }
        }

        var largeFormatted = OpcUaEngine.FormatValue(largeMatrix);
        Assert.NotNull(largeFormatted);
        Assert.StartsWith("[1, 2, 3,", largeFormatted, StringComparison.Ordinal);
        Assert.EndsWith(", ... (50 itens)]", largeFormatted, StringComparison.Ordinal);
    }

    private static HttpClient CreateAuthenticatedClient(HubWebApplicationFactory factory)
    {
        var token = factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add(SessionTokenService.HeaderName, token);
        return client;
    }
}
