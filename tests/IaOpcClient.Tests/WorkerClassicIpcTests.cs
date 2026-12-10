using System.Diagnostics;
using System.Text;
using System.Text.Json;
using IaOpcClient.Hub.Configuration;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Ipc;
using IaOpcClient.Shared.Paths;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class WorkerClassicIpcTests
{
    [Fact]
    public async Task WorkerClassic_RoundTrip_PingCapabilitiesAndShutdown()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var workerExePath = LocateCompiledWorkerExecutable();
        Assert.True(
            File.Exists(workerExePath),
            $"Expected compiled OpcClassicWorker.exe at '{workerExePath}'.");

        var portablePaths = new PortablePaths(baseDirectory: Path.GetDirectoryName(workerExePath));
        var options = new HubLaunchOptions { WorkerPathOverride = workerExePath };

        await using var host = new WorkerClassicHost(
            portablePaths,
            options,
            new StubHostEnvironment("Testing"),
            NullLogger<WorkerClassicHost>.Instance);

        Assert.True(host.IsAvailable);
        Assert.Equal("stopped", host.Status);

        try
        {
            var pong = await host.PingAsync();
            Assert.True(pong);
            Assert.True(host.IsRunning);
            Assert.Equal("running", host.Status);

            var capabilities = await host.GetCapabilitiesAsync();
            Assert.False(string.IsNullOrWhiteSpace(capabilities.Architecture));
            Assert.Equal("2.0.0-dev", capabilities.WorkerVersion);
            Assert.True(capabilities.SupportsOpcEnum);
            Assert.True(capabilities.SupportsOpcDa);
            Assert.True(capabilities.SupportsOpcAe);
            Assert.True(capabilities.RegFreeCom.ManifestEmbedded);

            var unknownResponse = await host.SendRequestAsync("nonexistent_method");
            Assert.False(unknownResponse.IsSuccess);
            Assert.NotNull(unknownResponse.Error);
            Assert.Equal(-32601, unknownResponse.Error.Code);

            await host.ShutdownAsync();
            Assert.False(host.IsRunning);
            Assert.Equal("stopped", host.Status);
        }
        finally
        {
            await host.ShutdownAsync();
        }
    }

    [Fact]
    public async Task WorkerClassicHost_InProduction_IgnoresWorkerPathOverride()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var baseDir = Path.Combine(Path.GetTempPath(), "iaopc-prod-worker-" + Guid.NewGuid().ToString("N"));
        var portablePaths = new PortablePaths(baseDirectory: baseDir);
        var options = new HubLaunchOptions { WorkerPathOverride = @"C:\evil\fake.exe" };

        await using var host = new WorkerClassicHost(
            portablePaths,
            options,
            new StubHostEnvironment("Production"),
            NullLogger<WorkerClassicHost>.Instance);

        Assert.Equal(portablePaths.ClassicWorkerExecutablePath, host.ExecutablePath);
    }

    [Fact]
    public async Task WorkerClassic_OversizedRequestLine_ReturnsErrorWithoutCrashing()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var workerExePath = LocateCompiledWorkerExecutable();
        Assert.True(File.Exists(workerExePath));

        var utf8NoBom = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false);
        using var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = workerExePath,
                WorkingDirectory = Path.GetDirectoryName(workerExePath)!,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardInputEncoding = utf8NoBom,
                StandardOutputEncoding = utf8NoBom,
                StandardErrorEncoding = utf8NoBom
            }
        };

        Assert.True(process.Start());
        try
        {
            // Send > 1 MB line
            var oversizedLine = new string('a', (1024 * 1024) + 128);
            await process.StandardInput.WriteLineAsync(oversizedLine);
            await process.StandardInput.FlushAsync();

            var errorLine = await process.StandardOutput.ReadLineAsync();
            Assert.NotNull(errorLine);
            var errorResp = JsonSerializer.Deserialize<WorkerResponse>(errorLine, WorkerIpcJson.SerializerOptions);
            Assert.NotNull(errorResp);
            Assert.False(errorResp.IsSuccess);
            Assert.Equal(-32600, errorResp.Error?.Code);

            // Worker must remain alive and handle subsequent valid requests
            var pingPayload = JsonSerializer.Serialize(new WorkerRequest("42", "ping"), WorkerIpcJson.SerializerOptions);
            await process.StandardInput.WriteLineAsync(pingPayload);
            await process.StandardInput.FlushAsync();

            var pingLine = await process.StandardOutput.ReadLineAsync();
            Assert.NotNull(pingLine);
            var pingResp = JsonSerializer.Deserialize<WorkerResponse>(pingLine, WorkerIpcJson.SerializerOptions);
            Assert.NotNull(pingResp);
            Assert.True(pingResp.IsSuccess);
            Assert.Equal("42", pingResp.Id);

            // Shutdown cleanly
            var shutdownPayload = JsonSerializer.Serialize(new WorkerRequest("43", "shutdown"), WorkerIpcJson.SerializerOptions);
            await process.StandardInput.WriteLineAsync(shutdownPayload);
            await process.StandardInput.FlushAsync();
            _ = await process.StandardOutput.ReadLineAsync();

            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await process.WaitForExitAsync(cts.Token);
            Assert.Equal(0, process.ExitCode);
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
            }
        }
    }

    private static string LocateCompiledWorkerExecutable()
    {
        var current = new DirectoryInfo(AppContext.BaseDirectory);
        string? repoRoot = null;
        while (current is not null)
        {
            if (File.Exists(Path.Combine(current.FullName, "IaOpcClient.sln")))
            {
                repoRoot = current.FullName;
                break;
            }

            current = current.Parent;
        }

        Assert.NotNull(repoRoot);

#if DEBUG
        const string configuration = "Debug";
#else
        const string configuration = "Release";
#endif

        return Path.Combine(
            repoRoot,
            "src",
            "worker-classic",
            "IaOpcClient.WorkerClassic",
            "bin",
            configuration,
            "net10.0-windows",
            "OpcClassicWorker.exe");
    }

    private sealed class StubHostEnvironment(string environmentName) : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = environmentName;
        public string ApplicationName { get; set; } = "IaOpcClient.Tests";
        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
    }
}
