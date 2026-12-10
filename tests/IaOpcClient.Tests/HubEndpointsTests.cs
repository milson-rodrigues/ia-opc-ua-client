using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using IaOpcClient.Hub.Security;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class HubWebApplicationFactory : WebApplicationFactory<Program>
{
    public string TempDataDirectory { get; } = Path.Combine(
        Path.GetTempPath(),
        "iaopc-hub-tests-" + Guid.NewGuid().ToString("N"));

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        builder.ConfigureAppConfiguration((_, config) =>
        {
            config.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["IaOpc:NoBrowser"] = "true",
                ["IaOpc:DataDirectory"] = TempDataDirectory
            });
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing && Directory.Exists(TempDataDirectory))
        {
            try
            {
                Directory.Delete(TempDataDirectory, recursive: true);
            }
            catch (IOException)
            {
                // Best-effort cleanup for test temp folder.
            }
        }
    }
}

public sealed class HubEndpointsTests(HubWebApplicationFactory factory)
    : IClassFixture<HubWebApplicationFactory>
{
    private static readonly string[] ValidWindowsWorkerStatuses = ["stopped", "unavailable", "running"];

    private string BootToken =>
        factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;

    [Fact]
    public async Task Health_Returns200Ok_AndSecurityHeaders()
    {
        using var client = factory.CreateClient();

        using var response = await client.GetAsync("/api/health");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        AssertSecurityHeaders(response);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("ok", doc.RootElement.GetProperty("status").GetString());
    }

    [Fact]
    public async Task HostHeader_NonLoopbackHost_Returns403Forbidden()
    {
        using var client = factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/health");
        request.Headers.Host = "evil.example";

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        AssertSecurityHeaders(response);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("invalid_host", doc.RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public async Task SystemInfo_WithoutAuth_Returns401Unauthorized()
    {
        using var client = factory.CreateClient();

        using var response = await client.GetAsync("/api/system/info");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        AssertSecurityHeaders(response);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("unauthorized", doc.RootElement.GetProperty("error").GetString());
        Assert.False(string.IsNullOrWhiteSpace(doc.RootElement.GetProperty("message").GetString()));
    }

    [Fact]
    public async Task AuthSession_InvalidToken_Returns401InvalidToken()
    {
        using var client = factory.CreateClient();

        using var response = await client.PostAsJsonAsync("/api/auth/session", new { token = "wrong-token" });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        AssertSecurityHeaders(response);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("invalid_token", doc.RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public async Task AuthSession_CrossPortOrigin_Returns403Forbidden()
    {
        using var client = factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/auth/session")
        {
            Content = JsonContent.Create(new { token = BootToken })
        };
        request.Headers.Add("Origin", "http://127.0.0.1:9999");

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("forbidden_origin", doc.RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public async Task AuthSession_ValidToken_SetsHttpOnlyStrictCookie_AndAllowsSystemInfo()
    {
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            HandleCookies = false
        });

        using var authResponse = await client.PostAsJsonAsync("/api/auth/session", new { token = BootToken });

        Assert.Equal(HttpStatusCode.OK, authResponse.StatusCode);
        AssertSecurityHeaders(authResponse);

        using var authDoc = JsonDocument.Parse(await authResponse.Content.ReadAsStringAsync());
        Assert.True(authDoc.RootElement.GetProperty("authenticated").GetBoolean());

        Assert.True(authResponse.Headers.TryGetValues("Set-Cookie", out var setCookies));
        var sessionCookie = Assert.Single(setCookies, c => c.StartsWith("iaopc_session=", StringComparison.Ordinal));
        Assert.Contains($"iaopc_session={BootToken}", sessionCookie, StringComparison.Ordinal);
        Assert.Contains("httponly", sessionCookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=strict", sessionCookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("path=/", sessionCookie, StringComparison.OrdinalIgnoreCase);

        using var infoRequest = new HttpRequestMessage(HttpMethod.Get, "/api/system/info");
        infoRequest.Headers.Add("Cookie", $"iaopc_session={BootToken}");

        using var infoResponse = await client.SendAsync(infoRequest);
        Assert.Equal(HttpStatusCode.OK, infoResponse.StatusCode);
        AssertSecurityHeaders(infoResponse);

        await AssertSystemInfoContractAsync(infoResponse);
    }

    [Fact]
    public async Task SystemInfo_AuthenticatedViaHeader_Returns200WithContract()
    {
        using var client = factory.CreateClient();
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/system/info");
        request.Headers.Add(SessionTokenService.HeaderName, BootToken);

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        AssertSecurityHeaders(response);
        await AssertSystemInfoContractAsync(response);
    }

    [Fact]
    public async Task SystemShutdown_WithoutAuth_Returns401Unauthorized()
    {
        using var client = factory.CreateClient();

        using var response = await client.PostAsync("/api/system/shutdown", content: null);

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        AssertSecurityHeaders(response);
    }

    [Fact]
    public async Task Csrf_CrossPortOriginOnMutableEndpoint_Returns403Forbidden()
    {
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/system/shutdown")
        {
            Content = new StringContent("{}", Encoding.UTF8, "application/json")
        };
        request.Headers.Add("Cookie", $"iaopc_session={BootToken}");
        request.Headers.Add("Origin", "http://127.0.0.1:6543");
        request.Headers.Add(SessionAuthMiddleware.RequestedWithHeaderName, SessionAuthMiddleware.ExpectedRequestedWithValue);

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("forbidden_origin", doc.RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Csrf_CrossSiteAndSameSiteFetchSiteInNonDev_Returns403Forbidden()
    {
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });

        foreach (var badSite in new[] { "cross-site", "same-site" })
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/system/shutdown")
            {
                Content = new StringContent("{}", Encoding.UTF8, "application/json")
            };
            request.Headers.Add("Cookie", $"iaopc_session={BootToken}");
            request.Headers.Add("Sec-Fetch-Site", badSite);
            request.Headers.Add(SessionAuthMiddleware.RequestedWithHeaderName, SessionAuthMiddleware.ExpectedRequestedWithValue);

            using var response = await client.SendAsync(request);

            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            Assert.Equal("forbidden_fetch_site", doc.RootElement.GetProperty("error").GetString());
        }
    }

    [Fact]
    public async Task Csrf_CookieMutableWithoutJsonOrRequestedWith_Returns403Forbidden()
    {
        using var client = factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/system/shutdown")
        {
            Content = new StringContent("form=1", Encoding.UTF8, "text/plain")
        };
        request.Headers.Add("Cookie", $"iaopc_session={BootToken}");

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("csrf_check_failed", doc.RootElement.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Csrf_CookieMutableWithJsonRequestedWithAndSameOrigin_Returns202Accepted()
    {
        using var isolatedFactory = new HubWebApplicationFactory();
        using var client = isolatedFactory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        var token = isolatedFactory.Services.GetRequiredService<SessionTokenService>().CurrentToken;

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/system/shutdown")
        {
            Content = new StringContent("{}", Encoding.UTF8, "application/json")
        };
        request.Headers.Add("Cookie", $"iaopc_session={token}");
        request.Headers.Add("Origin", "http://localhost");
        request.Headers.Add("Sec-Fetch-Site", "same-origin");
        request.Headers.Add(SessionAuthMiddleware.RequestedWithHeaderName, SessionAuthMiddleware.ExpectedRequestedWithValue);

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("shutting_down", doc.RootElement.GetProperty("status").GetString());
    }

    [Fact]
    public async Task SystemShutdown_WithHeaderAuth_Returns202Accepted()
    {
        using var isolatedFactory = new HubWebApplicationFactory();
        using var client = isolatedFactory.CreateClient();
        var token = isolatedFactory.Services.GetRequiredService<SessionTokenService>().CurrentToken;

        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/system/shutdown");
        request.Headers.Add(SessionTokenService.HeaderName, token);

        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.Accepted, response.StatusCode);
        AssertSecurityHeaders(response);

        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        Assert.Equal("shutting_down", doc.RootElement.GetProperty("status").GetString());
    }

    [Fact]
    public async Task Kestrel_IgnoresExternalEndpointEnvOverride_AndBindsOnlyLoopback()
    {
        var hubDllPath = LocateCompiledHubDll();
        Assert.True(File.Exists(hubDllPath), $"Expected compiled Hub assembly at '{hubDllPath}'.");

        var tempDataDir = Path.Combine(Path.GetTempPath(), "iaopc-kestrel-test-" + Guid.NewGuid().ToString("N"));
        const int evilPort = 59876;

        using var process = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = "dotnet",
                WorkingDirectory = Path.GetDirectoryName(hubDllPath)!,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            }
        };

        process.StartInfo.ArgumentList.Add(hubDllPath);
        process.StartInfo.ArgumentList.Add("--no-browser");
        process.StartInfo.ArgumentList.Add("--port");
        process.StartInfo.ArgumentList.Add("0");
        process.StartInfo.ArgumentList.Add("--data-dir");
        process.StartInfo.ArgumentList.Add(tempDataDir);
        process.StartInfo.Environment["ASPNETCORE_ENVIRONMENT"] = "Production";
        process.StartInfo.Environment["Kestrel__Endpoints__Evil__Url"] = $"http://0.0.0.0:{evilPort}";

        Assert.True(process.Start());

        try
        {
            string? baseUrl = null;
            string? token = null;
            using var startCts = new CancellationTokenSource(TimeSpan.FromSeconds(10));

            while (!startCts.IsCancellationRequested && !process.HasExited)
            {
                var line = await process.StandardOutput.ReadLineAsync(startCts.Token);
                if (line is null)
                {
                    break;
                }

                var match = Regex.Match(line, @"Open UI:\s*(http://127\.0\.0\.1:\d+)/\?token=([A-Za-z0-9\-_]+)");
                if (match.Success)
                {
                    baseUrl = match.Groups[1].Value;
                    token = match.Groups[2].Value;
                    break;
                }
            }

            Assert.False(string.IsNullOrWhiteSpace(baseUrl), "Hub did not print its loopback listening URL.");
            Assert.False(string.IsNullOrWhiteSpace(token), "Hub did not print its bootstrap session token.");

            // Verify evil external endpoint port 59876 was NOT opened
            var activeListeners = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners();
            Assert.DoesNotContain(activeListeners, ep => ep.Port == evilPort);

            using (var probeListener = new TcpListener(IPAddress.Any, evilPort))
            {
                probeListener.Start();
                probeListener.Stop();
            }

            // Verify real HTTP Host header validation rejects evil.example
            using var http = new HttpClient();
            using var badHostReq = new HttpRequestMessage(HttpMethod.Get, $"{baseUrl}/api/health");
            badHostReq.Headers.Host = "evil.example";
            using var badHostResp = await http.SendAsync(badHostReq);
            Assert.Equal(HttpStatusCode.Forbidden, badHostResp.StatusCode);

            // Clean shutdown via API
            using var shutReq = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/system/shutdown");
            shutReq.Headers.Add(SessionTokenService.HeaderName, token);
            using var shutResp = await http.SendAsync(shutReq);
            Assert.Equal(HttpStatusCode.Accepted, shutResp.StatusCode);

            using var exitCts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await process.WaitForExitAsync(exitCts.Token);
            Assert.Equal(0, process.ExitCode);
        }
        finally
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
            }

            if (Directory.Exists(tempDataDir))
            {
                try
                {
                    Directory.Delete(tempDataDir, recursive: true);
                }
                catch (IOException)
                {
                    // Best-effort cleanup.
                }
            }
        }
    }

    private static string LocateCompiledHubDll()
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
            "hub",
            "IaOpcClient.Hub",
            "bin",
            configuration,
            "net10.0",
            "IaOpcClient.dll");
    }

    private static void AssertSecurityHeaders(HttpResponseMessage response)
    {
        Assert.True(response.Headers.TryGetValues("X-Content-Type-Options", out var nosniff));
        Assert.Equal("nosniff", Assert.Single(nosniff));

        Assert.True(response.Headers.TryGetValues("X-Frame-Options", out var frameOptions));
        Assert.Equal("DENY", Assert.Single(frameOptions));

        Assert.True(response.Headers.TryGetValues("Referrer-Policy", out var referrer));
        Assert.Equal("no-referrer", Assert.Single(referrer));

        Assert.True(response.Headers.TryGetValues("Content-Security-Policy", out var cspValues));
        var csp = Assert.Single(cspValues);
        Assert.Contains("default-src 'self'", csp, StringComparison.Ordinal);
        Assert.Contains("script-src 'self'", csp, StringComparison.Ordinal);
        Assert.Contains("connect-src 'self';", csp, StringComparison.Ordinal);
        Assert.Contains("form-action 'self'", csp, StringComparison.Ordinal);
        Assert.DoesNotContain("unsafe-eval", csp, StringComparison.OrdinalIgnoreCase);
    }

    private static async Task AssertSystemInfoContractAsync(HttpResponseMessage response)
    {
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        var root = doc.RootElement;

        Assert.Equal("IA OPC Client", root.GetProperty("appName").GetString());
        Assert.Equal("2.0.0-dev", root.GetProperty("version").GetString());
        Assert.False(string.IsNullOrWhiteSpace(root.GetProperty("os").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(root.GetProperty("osDescription").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(root.GetProperty("architecture").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(root.GetProperty("runtimeIdentifier").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(root.GetProperty("dataDirectory").GetString()));
        Assert.True(DateTimeOffset.TryParse(root.GetProperty("startedAtUtc").GetString(), out _));

        var protocols = root.GetProperty("protocols");
        var opcUa = protocols.GetProperty("opcUa");
        Assert.True(opcUa.GetProperty("supported").GetBoolean());
        Assert.Equal(JsonValueKind.Null, opcUa.GetProperty("reason").ValueKind);

        var opcDa = protocols.GetProperty("opcDa");
        var opcAe = protocols.GetProperty("opcAe");
        var workerClassic = root.GetProperty("workerClassic");

        if (OperatingSystem.IsWindows())
        {
            Assert.True(opcDa.GetProperty("supported").GetBoolean());
            Assert.Equal(JsonValueKind.Null, opcDa.GetProperty("reason").ValueKind);
            Assert.True(opcAe.GetProperty("supported").GetBoolean());
            Assert.Equal(JsonValueKind.Null, opcAe.GetProperty("reason").ValueKind);
            Assert.Contains(workerClassic.GetProperty("status").GetString(), ValidWindowsWorkerStatuses);
        }
        else
        {
            Assert.False(opcDa.GetProperty("supported").GetBoolean());
            Assert.False(string.IsNullOrWhiteSpace(opcDa.GetProperty("reason").GetString()));
            Assert.False(opcAe.GetProperty("supported").GetBoolean());
            Assert.False(string.IsNullOrWhiteSpace(opcAe.GetProperty("reason").GetString()));
            Assert.False(workerClassic.GetProperty("available").GetBoolean());
            Assert.Equal("unsupported", workerClassic.GetProperty("status").GetString());
        }
    }
}
