using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using IaOpcClient.Hub.Security;
using IaOpcClient.Shared.Contracts;
using Microsoft.Extensions.DependencyInjection;
using Opc.Ua;
using Opc.Ua.Configuration;
using Opc.Ua.Server;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class OpcUaPathDiscoveryTests
{
    [Fact]
    public async Task Scan_Non4840PortWithPathOnlyInFindServers_FollowsDiscoveryUrlsAndReturnsAllEndpoints()
    {
        await using var pathServer = new PathScopedOpcUaTestServer(
            advertisePathInBareGetEndpoints: false,
            advertisePathInFindServers: true);
        await pathServer.InitializeAsync();

        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        var scanReq = new IpScanRequest
        {
            Host = "127.0.0.1",
            Protocols = [OpcProtocol.OpcUa],
            UaPorts = [pathServer.Port],
            TimeoutMs = 5000
        };

        using var response = await client.PostAsJsonAsync("/api/scan", scanReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var scanResp = await response.Content.ReadFromJsonAsync<IpScanResponse>(ContractJson.SerializerOptions);
        Assert.NotNull(scanResp);

        var discovered = Assert.Single(
            scanResp.Servers,
            s => s.Protocol == OpcProtocol.OpcUa &&
                 string.Equals(s.ApplicationUri, pathServer.ApplicationUri, StringComparison.Ordinal));

        Assert.Equal(PathScopedOpcUaTestServer.ServerApplicationName, discovered.Name);
        Assert.Equal(pathServer.FullEndpointUrl, discovered.EndpointOrProgId);

        Assert.Contains(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.FullEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.SignAndEncrypt &&
            ep.SecurityPolicyName == "Basic256Sha256");

        Assert.Contains(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.FullEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.Sign &&
            ep.SecurityPolicyName == "Basic256Sha256");

        Assert.Contains(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.FullEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.None &&
            ep.SecurityPolicyName == "None");

        // Bare root duplicate (None/None without path) must be deduplicated when the full path covers it
        Assert.DoesNotContain(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.BareEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.None &&
            ep.SecurityPolicyName == "None");

        // Highest-security endpoint with full path should be ordered first
        Assert.Equal(OpcUaSecurityMode.SignAndEncrypt, discovered.Endpoints[0].SecurityMode);
        Assert.Equal(pathServer.FullEndpointUrl, discovered.Endpoints[0].EndpointUrl);
    }

    [Fact]
    public async Task Scan_Non4840PortWithPathInEndpointServerDiscoveryUrls_FollowsDiscoveryUrlsAndReturnsAllEndpoints()
    {
        await using var pathServer = new PathScopedOpcUaTestServer(
            advertisePathInBareGetEndpoints: true,
            advertisePathInFindServers: false);
        await pathServer.InitializeAsync();

        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        var scanReq = new IpScanRequest
        {
            Host = $"127.0.0.1:{pathServer.Port}",
            Protocols = [OpcProtocol.OpcUa],
            UaPorts = IpScanRequest.CreateDefaultUaPorts(),
            TimeoutMs = 5000
        };

        using var response = await client.PostAsJsonAsync("/api/scan", scanReq, ContractJson.SerializerOptions);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        var scanResp = await response.Content.ReadFromJsonAsync<IpScanResponse>(ContractJson.SerializerOptions);
        Assert.NotNull(scanResp);

        var discovered = Assert.Single(
            scanResp.Servers,
            s => s.Protocol == OpcProtocol.OpcUa &&
                 string.Equals(s.ApplicationUri, pathServer.ApplicationUri, StringComparison.Ordinal));

        Assert.Equal(pathServer.FullEndpointUrl, discovered.EndpointOrProgId);
        Assert.Contains(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.FullEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.SignAndEncrypt &&
            ep.SecurityPolicyName == "Basic256Sha256");
        Assert.Contains(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.FullEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.Sign &&
            ep.SecurityPolicyName == "Basic256Sha256");
        Assert.DoesNotContain(discovered.Endpoints, ep =>
            string.Equals(ep.EndpointUrl, pathServer.BareEndpointUrl, StringComparison.OrdinalIgnoreCase) &&
            ep.SecurityMode == OpcUaSecurityMode.None &&
            ep.SecurityPolicyName == "None");
    }

    private static HttpClient CreateAuthenticatedClient(HubWebApplicationFactory factory)
    {
        var token = factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add(SessionTokenService.HeaderName, token);
        return client;
    }

    private sealed class PathScopedOpcUaTestServer : IAsyncDisposable
    {
        public const string ServerApplicationName = "IA OPC Path Simulation Server";
        public const string EndpointPath = "/OPCUA/SimulationServer";

        private readonly bool _advertisePathInBareGetEndpoints;
        private readonly bool _advertisePathInFindServers;
        private readonly string _tempPkiDir = Path.Combine(
            Path.GetTempPath(),
            "iaopc-test-ua-path-server-" + Guid.NewGuid().ToString("N"));

        private PathScopedStandardServer? _server;

        public PathScopedOpcUaTestServer(bool advertisePathInBareGetEndpoints, bool advertisePathInFindServers)
        {
            _advertisePathInBareGetEndpoints = advertisePathInBareGetEndpoints;
            _advertisePathInFindServers = advertisePathInFindServers;
        }

        public int Port { get; private set; }
        public string BareEndpointUrl => $"opc.tcp://127.0.0.1:{Port}";
        public string FullEndpointUrl => $"opc.tcp://127.0.0.1:{Port}{EndpointPath}";
        public string ApplicationUri { get; private set; } = string.Empty;

        public async Task InitializeAsync()
        {
            Port = AllocateFreeLoopbackPort();
            ApplicationUri = $"urn:127.0.0.1:IaOpcPathSimServer:{Port}";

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
                ApplicationUri = ApplicationUri,
                ProductUri = "https://github.com/milson-rodrigues/ia-opc-ua-client/path-sim-server",
                ApplicationType = ApplicationType.Server,
                SecurityConfiguration = new SecurityConfiguration
                {
                    ApplicationCertificate = new CertificateIdentifier
                    {
                        StoreType = CertificateStoreType.Directory,
                        StorePath = ownPath,
                        SubjectName = "CN=IA OPC Path Simulation Server, O=IaOpcClient, DC=127.0.0.1"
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
                    BaseAddresses = [FullEndpointUrl],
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
                            SecurityMode = MessageSecurityMode.Sign,
                            SecurityPolicyUri = SecurityPolicies.Basic256Sha256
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
                    MaxSessionCount = 20,
                    MinSessionTimeout = 5000,
                    MaxSessionTimeout = 300000
                }
            };

            await config.ValidateAsync(ApplicationType.Server, CancellationToken.None);

            var appInstance = new ApplicationInstance(config, telemetry);
            var hasCert = await appInstance.CheckApplicationInstanceCertificatesAsync(silent: true, ct: CancellationToken.None);
            Assert.True(hasCert, "Path test OPC UA server failed to generate its application certificate.");

            _server = new PathScopedStandardServer(
                BareEndpointUrl,
                FullEndpointUrl,
                _advertisePathInBareGetEndpoints,
                _advertisePathInFindServers);
            await appInstance.StartAsync(_server);
        }

        public async ValueTask DisposeAsync()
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
    }

    private sealed class PathScopedStandardServer(
        string bareEndpointUrl,
        string fullEndpointUrl,
        bool advertisePathInBareGetEndpoints,
        bool advertisePathInFindServers) : StandardServer
    {
        public override async Task<GetEndpointsResponse> GetEndpointsAsync(
            SecureChannelContext secureChannelContext,
            RequestHeader requestHeader,
            string endpointUrl,
            StringCollection localeIds,
            StringCollection profileUris,
            CancellationToken ct = default)
        {
            var response = await base.GetEndpointsAsync(
                secureChannelContext,
                requestHeader,
                endpointUrl,
                localeIds,
                profileUris,
                ct);

            var fullEndpoints = response.Endpoints;

            // Simulate Prosys / ABB 800xA / Kepware: querying bare opc.tcp://host:port (without path)
            // returns only 1 bare None/None endpoint, hiding the real endpoints under /OPCUA/SimulationServer.
            var hasExpectedPath = !string.IsNullOrWhiteSpace(endpointUrl) &&
                endpointUrl.Contains(PathScopedOpcUaTestServer.EndpointPath, StringComparison.OrdinalIgnoreCase);

            if (!hasExpectedPath && fullEndpoints is { Count: > 0 })
            {
                var template = fullEndpoints.FirstOrDefault(ep => ep.SecurityMode == MessageSecurityMode.None)
                    ?? fullEndpoints[0];

                var bareEndpoint = (EndpointDescription)template.MemberwiseClone();
                bareEndpoint.EndpointUrl = bareEndpointUrl;
                bareEndpoint.SecurityMode = MessageSecurityMode.None;
                bareEndpoint.SecurityPolicyUri = SecurityPolicies.None;
                bareEndpoint.SecurityLevel = 0;

                if (template.Server is not null)
                {
                    var serverCopy = (ApplicationDescription)template.Server.MemberwiseClone();
                    serverCopy.DiscoveryUrls = advertisePathInBareGetEndpoints
                        ? [fullEndpointUrl]
                        : [bareEndpointUrl];
                    bareEndpoint.Server = serverCopy;
                }

                response.Endpoints = [bareEndpoint];
            }

            return response;
        }

        public override async Task<FindServersResponse> FindServersAsync(
            SecureChannelContext secureChannelContext,
            RequestHeader requestHeader,
            string endpointUrl,
            StringCollection localeIds,
            StringCollection serverUris,
            CancellationToken ct = default)
        {
            var response = await base.FindServersAsync(
                secureChannelContext,
                requestHeader,
                endpointUrl,
                localeIds,
                serverUris,
                ct);

            if (!advertisePathInFindServers)
            {
                response.Servers = [];
            }

            return response;
        }
    }
}
