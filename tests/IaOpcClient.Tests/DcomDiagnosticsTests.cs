using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using IaOpcClient.Hub.Security;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class DcomDiagnosticsTests
{
    private static readonly string[] ValidRegFreeStatuses = ["regFree", "systemRegistry", "missing", "unsupported"];

    [Fact]
    public async Task DcomDiagnostics_Endpoint_ReturnsDllChecksChecklistAndFirewallScript()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var openPort = ((IPEndPoint)listener.LocalEndpoint).Port;

        try
        {
            var req = new DcomDiagnosticsRequest
            {
                TargetHost = "127.0.0.1",
                UaPorts = [openPort],
                TimeoutMs = 2000
            };

            using var response = await client.PostAsJsonAsync("/api/diagnostics/dcom", req, ContractJson.SerializerOptions);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);

            var payload = await response.Content.ReadFromJsonAsync<DcomDiagnosticsResponse>(ContractJson.SerializerOptions);
            Assert.NotNull(payload);
            Assert.Equal("127.0.0.1", payload.TargetHost);
            Assert.Equal(OperatingSystem.IsWindows(), payload.DcomSupported);
            Assert.Contains(payload.RegFreeComStatus, ValidRegFreeStatuses);
            Assert.Equal(3, payload.ComDlls.Count);
            Assert.Contains(payload.ComDlls, d => d.Name == "opccomn_ps.dll");
            Assert.Contains(payload.ComDlls, d => d.Name == "opcproxy.dll");
            Assert.Contains(payload.ComDlls, d => d.Name == "opc_aeps.dll");

            Assert.False(string.IsNullOrWhiteSpace(payload.OpcEnumServiceStatus));
            Assert.False(string.IsNullOrWhiteSpace(payload.Kb5004442Level));

            Assert.Contains(payload.TcpChecks, p => p.Port == 135);
            var openCheck = Assert.Single(payload.TcpChecks, p => p.Port == openPort);
            Assert.True(openCheck.Reachable);
            Assert.NotNull(openCheck.LatencyMs);

            Assert.Contains("OpcClassicWorker.exe", payload.GeneratedFirewallScript, StringComparison.Ordinal);
            Assert.Contains("Test-NetConnection", payload.GeneratedFirewallScript, StringComparison.Ordinal);
            Assert.Contains("-Port 135", payload.GeneratedFirewallScript, StringComparison.Ordinal);
            Assert.NotEmpty(payload.Checklist);
        }
        finally
        {
            listener.Stop();
        }
    }

    [Fact]
    public async Task DcomDiagnostics_InvalidTargetHost_Returns400BadRequest()
    {
        using var factory = new HubWebApplicationFactory();
        using var client = CreateAuthenticatedClient(factory);

        using var response = await client.PostAsJsonAsync(
            "/api/diagnostics/dcom",
            new DcomDiagnosticsRequest { TargetHost = "127.0.0.1; Start-Process calc" },
            ContractJson.SerializerOptions);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task DcomDiagnostics_DetectsRegFreeCom_WhenPortableComDllsPresent()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var tempBase = Path.Combine(Path.GetTempPath(), "iaopc-dcom-diag-" + Guid.NewGuid().ToString("N"));
        try
        {
            var portablePaths = new PortablePaths(baseDirectory: tempBase);
            var comDir = Path.Combine(portablePaths.WorkersDirectory, "com");
            Directory.CreateDirectory(comDir);

            await File.WriteAllBytesAsync(Path.Combine(comDir, "opccomn_ps.dll"), [0x4D, 0x5A]);
            await File.WriteAllBytesAsync(Path.Combine(comDir, "opcproxy.dll"), [0x4D, 0x5A]);
            await File.WriteAllBytesAsync(Path.Combine(comDir, "opc_aeps.dll"), [0x4D, 0x5A]);

            var service = new DcomDiagnosticsService(portablePaths);
            var result = await service.RunDiagnosticsAsync(new DcomDiagnosticsRequest());

            Assert.Equal("regFree", result.RegFreeComStatus);
            Assert.All(result.ComDlls, check => Assert.True(check.InPortableCom));
        }
        finally
        {
            if (Directory.Exists(tempBase))
            {
                Directory.Delete(tempBase, recursive: true);
            }
        }
    }

    [Fact]
    public void DcomDiagnostics_BuildFirewallScript_EscapesUnicodeSingleQuotesAndStripsControlChars()
    {
        var maliciousPath = "C:\\Plant\u2019s\\App\u2018\u201A\u201B'dir\r\nStart-Process calc\0\\OpcClassicWorker.exe";
        var script = DcomDiagnosticsService.BuildFirewallScript(maliciousPath, "10.0.0.5");

        var workerLine = Assert.Single(
            script.Split(["\r\n", "\n"], StringSplitOptions.None),
            line => line.StartsWith("$workerExe = '", StringComparison.Ordinal));

        Assert.Contains("\u2019\u2019", workerLine, StringComparison.Ordinal);
        Assert.Contains("\u2018\u2018", workerLine, StringComparison.Ordinal);
        Assert.Contains("\u201A\u201A", workerLine, StringComparison.Ordinal);
        Assert.Contains("\u201B\u201B", workerLine, StringComparison.Ordinal);
        Assert.Contains("''", workerLine, StringComparison.Ordinal);
        Assert.DoesNotContain("\0", script, StringComparison.Ordinal);
        // Ensure \r\n inside the path did not split into a separate injected PowerShell command line
        Assert.DoesNotContain(
            script.Split(["\r\n", "\n"], StringSplitOptions.None),
            line => line.TrimStart().StartsWith("Start-Process", StringComparison.Ordinal));
    }

    private static HttpClient CreateAuthenticatedClient(HubWebApplicationFactory factory)
    {
        var token = factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Add(SessionTokenService.HeaderName, token);
        return client;
    }
}
