using System.Text.Json;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Ipc;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class UnifiedContractsTests
{
    [Fact]
    public void IpScanRequest_DefaultsAndTimeoutClamping_WorkForInitAndJson()
    {
        var defaults = new IpScanRequest { Host = "192.168.10.20" };

        Assert.Equal("192.168.10.20", defaults.Host);
        Assert.Equal([OpcProtocol.OpcUa, OpcProtocol.OpcDa, OpcProtocol.OpcAe], defaults.Protocols);
        Assert.Equal([4840, 4841, 4843, 49320, 53530], defaults.UaPorts);
        Assert.Equal(5000, defaults.TimeoutMs);
        Assert.Null(defaults.Credentials);

        var tooLow = new IpScanRequest { Host = "10.0.0.1", TimeoutMs = 100 };
        var tooHigh = new IpScanRequest { Host = "10.0.0.1", TimeoutMs = 99999 };
        Assert.Equal(IpScanRequest.MinTimeoutMs, tooLow.TimeoutMs);
        Assert.Equal(IpScanRequest.MaxTimeoutMs, tooHigh.TimeoutMs);

        var fromJsonLow = JsonSerializer.Deserialize<IpScanRequest>(
            """{"host":"10.0.0.2","timeoutMs":50}""",
            ContractJson.SerializerOptions);
        var fromJsonHigh = JsonSerializer.Deserialize<IpScanRequest>(
            """{"host":"10.0.0.2","timeoutMs":120000}""",
            ContractJson.SerializerOptions);

        Assert.NotNull(fromJsonLow);
        Assert.NotNull(fromJsonHigh);
        Assert.Equal(1000, fromJsonLow.TimeoutMs);
        Assert.Equal(30000, fromJsonHigh.TimeoutMs);
        Assert.Equal([4840, 4841, 4843, 49320, 53530], fromJsonLow.UaPorts);
    }

    [Fact]
    public void IpScanResponse_RoundTripsInCamelCase_WithAllThreeProtocols()
    {
        var scannedAt = new DateTimeOffset(2026, 12, 10, 13, 30, 0, TimeSpan.Zero);
        var response = new IpScanResponse
        {
            Host = "192.168.1.50",
            ScannedAtUtc = scannedAt,
            DurationMs = 842,
            Servers =
            [
                new DiscoveredServerDto
                {
                    Id = "ua-1",
                    Protocol = OpcProtocol.OpcUa,
                    Name = "Kepware UA",
                    Host = "192.168.1.50",
                    EndpointOrProgId = "opc.tcp://192.168.1.50:49320",
                    ApplicationUri = "urn:plant:kepware:ua",
                    OpcSpecifications = ["UA 1.05"],
                    Endpoints =
                    [
                        new OpcUaEndpointInfo
                        {
                            EndpointUrl = "opc.tcp://192.168.1.50:49320",
                            SecurityMode = OpcUaSecurityMode.SignAndEncrypt,
                            SecurityPolicyUri = "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256",
                            SecurityPolicyName = "Basic256Sha256",
                            UserTokenTypes = [OpcUaUserTokenType.UserName, OpcUaUserTokenType.Certificate],
                            SecurityLevel = 3
                        }
                    ],
                    RequiresCredentialsHint = true,
                    Description = "Main PLC gateway"
                },
                new DiscoveredServerDto
                {
                    Id = "da-1",
                    Protocol = OpcProtocol.OpcDa,
                    Name = "Matrikon.OPC.Simulation.1",
                    Host = "192.168.1.50",
                    EndpointOrProgId = "Matrikon.OPC.Simulation.1",
                    Clsid = "{F8582CF2-88FB-11D0-B850-00C0F0104305}",
                    OpcSpecifications = ["DA 2.05a", "DA 3.0"],
                    RequiresCredentialsHint = false
                }
            ],
            ProtocolResults =
            [
                new ProtocolScanResult
                {
                    Protocol = OpcProtocol.OpcUa,
                    Status = ProtocolScanStatus.Ok,
                    DurationMs = 310
                },
                new ProtocolScanResult
                {
                    Protocol = OpcProtocol.OpcDa,
                    Status = ProtocolScanStatus.Partial,
                    DurationMs = 532,
                    DiagnosticMessage = "OPCEnum responded with 1 server"
                },
                new ProtocolScanResult
                {
                    Protocol = OpcProtocol.OpcAe,
                    Status = ProtocolScanStatus.Unsupported,
                    DurationMs = 0,
                    ErrorCode = "NON_WINDOWS_HOST"
                }
            ]
        };

        var json = JsonSerializer.Serialize(response, ContractJson.SerializerOptions);
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        Assert.Equal("192.168.1.50", root.GetProperty("host").GetString());
        Assert.Equal("opcUa", root.GetProperty("servers")[0].GetProperty("protocol").GetString());
        Assert.Equal(
            "signAndEncrypt",
            root.GetProperty("servers")[0].GetProperty("endpoints")[0].GetProperty("securityMode").GetString());
        Assert.Equal(
            "userName",
            root.GetProperty("servers")[0].GetProperty("endpoints")[0].GetProperty("userTokenTypes")[0].GetString());
        Assert.Equal("opcDa", root.GetProperty("servers")[1].GetProperty("protocol").GetString());
        Assert.Equal("ok", root.GetProperty("protocolResults")[0].GetProperty("status").GetString());
        Assert.Equal("partial", root.GetProperty("protocolResults")[1].GetProperty("status").GetString());
        Assert.Equal("unsupported", root.GetProperty("protocolResults")[2].GetProperty("status").GetString());

        var roundTripped = JsonSerializer.Deserialize<IpScanResponse>(json, ContractJson.SerializerOptions);
        Assert.NotNull(roundTripped);
        Assert.Equal(response.Host, roundTripped.Host);
        Assert.Equal(2, roundTripped.Servers.Count);
        Assert.Equal(3, roundTripped.ProtocolResults.Count);
        Assert.Equal(["DA 2.05a", "DA 3.0"], roundTripped.Servers[1].OpcSpecifications);
        Assert.Equal(OpcUaSecurityMode.SignAndEncrypt, roundTripped.Servers[0].Endpoints[0].SecurityMode);
    }

    [Fact]
    public void ConnectionContracts_EnforceSecureDefaults_AndMaskCredentialsInToString()
    {
        const string secret = "PlantS3cret#9876";
        var request = new ServerConnectionRequest
        {
            Protocol = OpcProtocol.OpcUa,
            Host = "10.1.2.3",
            EndpointOrProgId = "opc.tcp://10.1.2.3:4840",
            SecurityMode = OpcUaSecurityMode.SignAndEncrypt,
            SecurityPolicy = "Basic256Sha256",
            AuthMode = OpcAuthMode.UserName,
            Credentials = new ConnectionCredentials(Username: "operator", Password: secret)
        };

        Assert.False(request.AutoAcceptUntrustedCertificate);
        Assert.False(request.DaUseAsync);
        Assert.DoesNotContain(secret, request.ToString(), StringComparison.Ordinal);
        Assert.Contains("***", request.ToString(), StringComparison.Ordinal);

        var session = new ServerSessionDto
        {
            SessionId = "sess-001",
            DisplayName = "Line 1 PLC",
            Protocol = OpcProtocol.OpcDa,
            Host = "10.1.2.3",
            EndpointOrProgId = "Kepware.KEPServerEX.V6",
            State = ServerSessionState.Connected,
            ConnectedAtUtc = DateTimeOffset.UtcNow,
            SecuritySummary = "DCOM PKT_INTEGRITY / NetCredentials"
        };

        var json = JsonSerializer.Serialize(session, ContractJson.SerializerOptions);
        using var doc = JsonDocument.Parse(json);
        Assert.Equal("connected", doc.RootElement.GetProperty("state").GetString());
        Assert.Equal("opcDa", doc.RootElement.GetProperty("protocol").GetString());

        var roundTripped = JsonSerializer.Deserialize<ServerSessionDto>(json, ContractJson.SerializerOptions);
        Assert.NotNull(roundTripped);
        Assert.Equal(session, roundTripped);
    }

    [Fact]
    public void BrowseContracts_RoundTrip_AndClampMaxResults()
    {
        var defaultReq = new BrowseRequest { SessionId = "sess-1" };
        Assert.Equal(500, defaultReq.MaxResults);
        Assert.Null(defaultReq.NodeId);

        var clampedReq = new BrowseRequest { SessionId = "sess-1", MaxResults = 0 };
        Assert.Equal(BrowseRequest.MinMaxResults, clampedReq.MaxResults);

        var response = new BrowseResponse
        {
            SessionId = "sess-1",
            ParentNodeId = "i=85",
            Nodes =
            [
                new BrowseNodeDto
                {
                    NodeId = "ns=2;s=Line1.Temp",
                    DisplayName = "Temperature",
                    BrowseName = "2:Temp",
                    NodeClass = BrowseNodeClass.Variable,
                    DataType = "Double",
                    AccessLevel = "Read",
                    HasChildren = false,
                    Description = "Boiler temperature"
                },
                new BrowseNodeDto
                {
                    NodeId = "Area.Boiler",
                    DisplayName = "Boiler",
                    BrowseName = "Boiler",
                    NodeClass = BrowseNodeClass.Area,
                    HasChildren = true
                }
            ],
            ContinuationPoint = "cp-next"
        };

        var json = JsonSerializer.Serialize(response, ContractJson.SerializerOptions);
        using var doc = JsonDocument.Parse(json);
        Assert.Equal("variable", doc.RootElement.GetProperty("nodes")[0].GetProperty("nodeClass").GetString());
        Assert.Equal("area", doc.RootElement.GetProperty("nodes")[1].GetProperty("nodeClass").GetString());

        var roundTripped = JsonSerializer.Deserialize<BrowseResponse>(json, ContractJson.SerializerOptions);
        Assert.NotNull(roundTripped);
        Assert.Equal(2, roundTripped.Nodes.Count);
        Assert.Equal("cp-next", roundTripped.ContinuationPoint);
    }

    [Fact]
    public void MonitoringContracts_RoundTrip_WithQualityAndDefaults()
    {
        var subscribe = new SubscribeTagsRequest
        {
            SessionId = "sess-1",
            NodeIds = ["ns=2;s=Tag1", "ns=2;s=Tag2"]
        };
        Assert.Equal(1000, subscribe.SamplingIntervalMs);

        var read = new ReadTagsRequest { SessionId = "sess-1", NodeIds = ["ns=2;s=Tag1"] };
        var unsubscribe = new UnsubscribeTagsRequest { SessionId = "sess-1", NodeIds = ["ns=2;s=Tag2"] };
        Assert.Single(read.NodeIds);
        Assert.Single(unsubscribe.NodeIds);

        var tagValue = new TagValueDto
        {
            SessionId = "sess-1",
            NodeId = "ns=2;s=Tag1",
            DisplayName = "Tag1",
            Value = "42.5",
            RawType = "Double",
            Quality = OpcQualityCategory.Good,
            StatusCode = "Good (0x00000000)",
            SourceTimestampUtc = new DateTimeOffset(2026, 12, 10, 12, 0, 0, TimeSpan.Zero),
            ServerTimestampUtc = new DateTimeOffset(2026, 12, 10, 12, 0, 1, TimeSpan.Zero),
            Protocol = OpcProtocol.OpcUa
        };

        var json = JsonSerializer.Serialize(tagValue, ContractJson.SerializerOptions);
        using var doc = JsonDocument.Parse(json);
        Assert.Equal("good", doc.RootElement.GetProperty("quality").GetString());
        Assert.Equal("opcUa", doc.RootElement.GetProperty("protocol").GetString());

        var roundTripped = JsonSerializer.Deserialize<TagValueDto>(json, ContractJson.SerializerOptions);
        Assert.NotNull(roundTripped);
        Assert.Equal(tagValue, roundTripped);
    }

    [Fact]
    public void AlarmContracts_RoundTrip_AndClampSeverityAndBuffer()
    {
        var subscribe = new SubscribeAlarmsRequest { SessionId = "sess-ae-1" };
        Assert.Equal(1, subscribe.MinSeverity);
        Assert.Equal(1000, subscribe.MaxBufferSize);

        var clampedSubscribe = new SubscribeAlarmsRequest
        {
            SessionId = "sess-ae-1",
            MinSeverity = 5000,
            MaxBufferSize = 0
        };
        Assert.Equal(1000, clampedSubscribe.MinSeverity);
        Assert.Equal(1, clampedSubscribe.MaxBufferSize);

        var alarm = new AlarmEventDto
        {
            EventId = "evt-900",
            SessionId = "sess-ae-1",
            Source = "Boiler.PT101",
            Area = "Plant.Utilities",
            Message = "High pressure alarm",
            Severity = 850,
            EventType = OpcAlarmEventType.Condition,
            EventCategory = "Level",
            ConditionName = "HIHI",
            SubConditionName = "HIHI",
            Active = true,
            Acknowledged = false,
            Quality = OpcQualityCategory.Good,
            OccurredAtUtc = new DateTimeOffset(2026, 12, 10, 14, 0, 0, TimeSpan.Zero),
            Cookie = "ck-42"
        };

        var json = JsonSerializer.Serialize(alarm, ContractJson.SerializerOptions);
        using var doc = JsonDocument.Parse(json);
        Assert.Equal("condition", doc.RootElement.GetProperty("eventType").GetString());
        Assert.Equal("good", doc.RootElement.GetProperty("quality").GetString());

        var roundTripped = JsonSerializer.Deserialize<AlarmEventDto>(json, ContractJson.SerializerOptions);
        Assert.NotNull(roundTripped);
        Assert.Equal(alarm, roundTripped);
    }

    [Fact]
    public void CertificateContracts_RoundTrip_InCamelCase()
    {
        var cert = new CertificateInfoDto
        {
            Thumbprint = "ABCDEF0123456789",
            Subject = "CN=PlantUA",
            Issuer = "CN=PlantCA",
            NotBeforeUtc = new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero),
            NotAfterUtc = new DateTimeOffset(2028, 1, 1, 0, 0, 0, TimeSpan.Zero),
            Store = CertificateStoreKind.Rejected,
            ApplicationUri = "urn:plant:ua"
        };

        var trustReq = new TrustCertificateRequest
        {
            Thumbprint = cert.Thumbprint,
            Action = CertificateTrustAction.Trust
        };

        var certJson = JsonSerializer.Serialize(cert, ContractJson.SerializerOptions);
        var reqJson = JsonSerializer.Serialize(trustReq, ContractJson.SerializerOptions);

        using var certDoc = JsonDocument.Parse(certJson);
        using var reqDoc = JsonDocument.Parse(reqJson);
        Assert.Equal("rejected", certDoc.RootElement.GetProperty("store").GetString());
        Assert.Equal("trust", reqDoc.RootElement.GetProperty("action").GetString());

        Assert.Equal(cert, JsonSerializer.Deserialize<CertificateInfoDto>(certJson, ContractJson.SerializerOptions));
        Assert.Equal(trustReq, JsonSerializer.Deserialize<TrustCertificateRequest>(reqJson, ContractJson.SerializerOptions));
    }

    [Fact]
    public void WorkerIpcMethodsAndNotifications_FollowJsonRpc20Contract()
    {
        Assert.Equal("ping", WorkerIpcMethods.Ping);
        Assert.Equal("capabilities", WorkerIpcMethods.Capabilities);
        Assert.Equal("shutdown", WorkerIpcMethods.Shutdown);
        Assert.Equal("classic.scan", WorkerIpcMethods.ClassicScan);
        Assert.Equal("da.connect", WorkerIpcMethods.DaConnect);
        Assert.Equal("da.disconnect", WorkerIpcMethods.DaDisconnect);
        Assert.Equal("da.browse", WorkerIpcMethods.DaBrowse);
        Assert.Equal("da.read", WorkerIpcMethods.DaRead);
        Assert.Equal("da.subscribe", WorkerIpcMethods.DaSubscribe);
        Assert.Equal("da.unsubscribe", WorkerIpcMethods.DaUnsubscribe);
        Assert.Equal("ae.connect", WorkerIpcMethods.AeConnect);
        Assert.Equal("ae.disconnect", WorkerIpcMethods.AeDisconnect);
        Assert.Equal("ae.browseAreas", WorkerIpcMethods.AeBrowseAreas);
        Assert.Equal("ae.subscribe", WorkerIpcMethods.AeSubscribe);
        Assert.Equal("ae.unsubscribe", WorkerIpcMethods.AeUnsubscribe);

        Assert.Equal("da.values", WorkerNotificationMethods.DaValues);
        Assert.Equal("ae.events", WorkerNotificationMethods.AeEvents);
        Assert.Equal("session.state", WorkerNotificationMethods.SessionState);

        var tagPayload = new[]
        {
            new TagValueDto
            {
                SessionId = "da-1",
                NodeId = "Random.Int4",
                DisplayName = "Random.Int4",
                Value = "123",
                RawType = "Int32",
                Quality = OpcQualityCategory.Good,
                StatusCode = "0x00C0",
                ServerTimestampUtc = new DateTimeOffset(2026, 12, 10, 15, 0, 0, TimeSpan.Zero),
                Protocol = OpcProtocol.OpcDa
            }
        };

        var notification = WorkerNotification.Create(WorkerNotificationMethods.DaValues, tagPayload);
        var json = JsonSerializer.Serialize(notification, WorkerIpcJson.SerializerOptions);

        using var doc = JsonDocument.Parse(json);
        Assert.Equal("2.0", doc.RootElement.GetProperty("jsonrpc").GetString());
        Assert.Equal("da.values", doc.RootElement.GetProperty("method").GetString());
        Assert.False(doc.RootElement.TryGetProperty("id", out _));
        Assert.Equal(JsonValueKind.Array, doc.RootElement.GetProperty("params").ValueKind);

        var deserialized = JsonSerializer.Deserialize<WorkerNotification>(json, WorkerIpcJson.SerializerOptions);
        Assert.NotNull(deserialized);
        Assert.Equal(WorkerNotificationMethods.DaValues, deserialized.Method);
        Assert.NotNull(deserialized.Params);

        var decodedValues = deserialized.Params.Value.Deserialize<TagValueDto[]>(WorkerIpcJson.SerializerOptions);
        Assert.NotNull(decodedValues);
        Assert.Single(decodedValues);
        Assert.Equal("Random.Int4", decodedValues[0].NodeId);
        Assert.Equal(OpcProtocol.OpcDa, decodedValues[0].Protocol);
    }
}
