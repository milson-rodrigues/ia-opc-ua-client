using IaOpcClient.Hub.Services;
using Microsoft.AspNetCore.Http;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class TargetHostParserTests
{
    [Theory]
    [InlineData("192.168.1.10", "192.168.1.10", null, null)]
    [InlineData("plc-host-01", "plc-host-01", null, null)]
    [InlineData("plc-01.plant.local", "plc-01.plant.local", null, null)]
    [InlineData("::1", "::1", null, null)]
    [InlineData("[::1]", "::1", null, null)]
    [InlineData("[::1]:48450", "::1", 48450, null)]
    [InlineData("plc-host-01:48450", "plc-host-01", 48450, null)]
    [InlineData("192.168.1.10:4840", "192.168.1.10", 4840, null)]
    [InlineData("opc.tcp://plc-host-01:48450", "plc-host-01", 48450, null)]
    [InlineData("  OPC.TCP://plc-host-01:48450  ", "plc-host-01", 48450, null)]
    [InlineData("opc.tcp://plc-host-01:48450/", "plc-host-01", 48450, null)]
    [InlineData("opc.tcp://192.168.1.50:48450/UA/Server", "192.168.1.50", 48450, "opc.tcp://192.168.1.50:48450/UA/Server")]
    [InlineData("OPC.TCP://192.168.1.50:48450/UA/Server/", "192.168.1.50", 48450, "opc.tcp://192.168.1.50:48450/UA/Server")]
    [InlineData("opc.tcp://[::1]:48450/UA/Server", "::1", 48450, "opc.tcp://[::1]:48450/UA/Server")]
    [InlineData("opc.tcp://192.168.1.50/UA/Server", "192.168.1.50", null, "opc.tcp://192.168.1.50:4840/UA/Server")]
    public void Parse_ValidInputs_ExtractsHostPortAndEndpointUrl(
        string rawInput,
        string expectedHost,
        int? expectedPort,
        string? expectedEndpointUrl)
    {
        var parsed = TargetHostParser.Parse(rawInput);

        Assert.Equal(expectedHost, parsed.CleanHost);
        Assert.Equal(expectedPort, parsed.ExplicitPort);
        Assert.Equal(expectedEndpointUrl, parsed.ExplicitEndpointUrl);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("http://127.0.0.1:4840")]
    [InlineData("https://127.0.0.1:4840")]
    [InlineData("file:///etc/passwd")]
    [InlineData("ftp://192.168.1.10")]
    [InlineData("opc.tcp://")]
    [InlineData("opc.tcp://:4840")]
    [InlineData("opc.tcp:///UA/Server")]
    [InlineData("127.0.0.1:0")]
    [InlineData("127.0.0.1:65536")]
    [InlineData("127.0.0.1:99999")]
    [InlineData("127.0.0.1:-1")]
    [InlineData("127.0.0.1:abc")]
    [InlineData("127.0.0.1:")]
    [InlineData("opc.tcp://127.0.0.1:0")]
    [InlineData("opc.tcp://127.0.0.1:99999/UA/Server")]
    [InlineData("[::1]:0")]
    [InlineData("[::1]:99999")]
    [InlineData("127.0.0.1\r\n")]
    [InlineData("opc.tcp://127.0.0.1:4840\n")]
    [InlineData("127.0.0.1\0")]
    [InlineData("127.0.0.1 4840")]
    [InlineData("opc.tcp://127.0.0.1:4840/UA Server")]
    [InlineData("user@192.168.1.10")]
    [InlineData("opc.tcp://user:pass@192.168.1.10:4840")]
    [InlineData("127.0.0.1;whoami")]
    [InlineData("127.0.0.1|dir")]
    [InlineData("192.168.1.10/UA/Server")]
    [InlineData("opc.tcp://127.0.0.1:4840/UA/Server?x=1")]
    [InlineData("opc.tcp://127.0.0.1:4840/UA/../etc")]
    public void Parse_InvalidInputs_ThrowsBadRequestOpcOperationException(string? rawInput)
    {
        var ex = Assert.Throws<OpcOperationException>(() => TargetHostParser.Parse(rawInput));

        Assert.Equal("invalid_host", ex.ErrorCode);
        Assert.Equal(StatusCodes.Status400BadRequest, ex.HttpStatusCode);
        Assert.False(string.IsNullOrWhiteSpace(ex.Message));
    }

    [Fact]
    public void MergeExplicitPort_PrependsPortWithoutDuplicatesAndPreservesOthers()
    {
        var mergedNew = TargetHostParser.MergeExplicitPort(48450, [4840, 4841, 4843]);
        Assert.Equal([48450, 4840, 4841, 4843], mergedNew);

        var mergedExisting = TargetHostParser.MergeExplicitPort(4841, [4840, 4841, 4843]);
        Assert.Equal([4841, 4840, 4843], mergedExisting);

        var mergedNull = TargetHostParser.MergeExplicitPort(null, [4840, 4841]);
        Assert.Equal([4840, 4841], mergedNull);
    }
}
