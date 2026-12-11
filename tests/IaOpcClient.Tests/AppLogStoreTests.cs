using System.Net;
using System.Text;
using System.Text.Json;
using IaOpcClient.Hub.Security;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class AppLogStoreTests : IClassFixture<HubWebApplicationFactory>
{
    private static readonly JsonSerializerOptions CaseInsensitiveJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly HubWebApplicationFactory _factory;

    public AppLogStoreTests(HubWebApplicationFactory factory)
    {
        _factory = factory;
    }

    private string BootToken =>
        _factory.Services.GetRequiredService<SessionTokenService>().CurrentToken;

    [Fact]
    public void AppLogStore_RedactsSecrets_EnforcesRingBuffer_PersistsToDisk_AndFilters()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "iaopc-logstore-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var currentDate = new DateTimeOffset(2026, 12, 10, 14, 30, 0, TimeSpan.Zero);
            var paths = new PortablePaths(baseDirectory: tempDir, dataDirectoryOverride: tempDir);
            var store = new AppLogStore(paths, capacity: 5, utcNowProvider: () => currentDate);

            // 1. Secret redaction (memory + disk)
            var secretEntry = store.Add(
                "info",
                "Hub",
                "Auth header Authorization: Bearer super-secret-jwt; Cookie: iaopc_session=abc123token; " +
                "X-IaOpc-Token: tok999; {\"password\":\"MyP@ss!\"}; url=http://127.0.0.1/?token=urlSecret&pwd=rawPwd");

            Assert.DoesNotContain("super-secret-jwt", secretEntry.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("abc123token", secretEntry.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("tok999", secretEntry.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("MyP@ss!", secretEntry.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("urlSecret", secretEntry.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("rawPwd", secretEntry.Message, StringComparison.Ordinal);
            Assert.Contains("***", secretEntry.Message, StringComparison.Ordinal);

            // 2. Ring buffer capacity enforcement (add 6 more entries -> total 7 added, capacity 5 => IDs 3..7 kept)
            store.Add("warn", "OpcUa", "Certificado rejeitado no servidor UA");
            store.Add("error", "OpcAe", "Falha temporaria A&E");
            store.Add("info", "Scanner", "Scan concluido com 3 servidores");
            store.Add("debug", "WorkerClassic", "Stderr diagnostico worker");
            store.Add("warn", "Dcom", "Porta 135 bloqueada");
            store.Add("info", "Pki", "Certificado confiavel importado");

            var all = store.GetLogs(limit: 500);
            Assert.Equal(5, all.TotalBuffered);
            Assert.Equal(5, all.Entries.Count);
            Assert.Equal(3, all.Entries[0].Id);
            Assert.Equal(7, all.Entries[^1].Id);
            Assert.Equal(paths.LogsDirectory, all.LogDirectory);
            Assert.EndsWith("ia-opc-client-20261210.log", all.CurrentLogFile, StringComparison.Ordinal);

            // 3. Persistence on disk & no raw secrets in file
            Assert.True(File.Exists(all.CurrentLogFile));
            var diskContent = File.ReadAllText(all.CurrentLogFile, Encoding.UTF8);
            Assert.DoesNotContain("super-secret-jwt", diskContent, StringComparison.Ordinal);
            Assert.DoesNotContain("MyP@ss!", diskContent, StringComparison.Ordinal);
            Assert.Contains("Certificado confiavel importado", diskContent, StringComparison.Ordinal);

            // 4. Filtering by level, source, search, and limit
            var warnOnly = store.GetLogs(level: "warn");
            Assert.Single(warnOnly.Entries);
            Assert.Equal("Dcom", warnOnly.Entries[0].Source);

            var scannerOnly = store.GetLogs(source: "Scanner");
            Assert.Single(scannerOnly.Entries);
            Assert.Contains("Scan concluido", scannerOnly.Entries[0].Message, StringComparison.Ordinal);

            var searchMatch = store.GetLogs(search: "importado");
            Assert.Single(searchMatch.Entries);
            Assert.Equal("Pki", searchMatch.Entries[0].Source);

            var limited = store.GetLogs(limit: 2);
            Assert.Equal(2, limited.Entries.Count);
            Assert.Equal(6, limited.Entries[0].Id);
            Assert.Equal(7, limited.Entries[1].Id);

            // 5. Clear resets memory buffer, logs clear message, and preserves disk file
            var clearEntry = store.Clear();
            Assert.Equal(AppLogStore.ClearLogMessage, clearEntry.Message);
            var afterClear = store.GetLogs();
            Assert.Equal(1, afterClear.TotalBuffered);
            Assert.Single(afterClear.Entries);
            Assert.Equal(AppLogStore.ClearLogMessage, afterClear.Entries[0].Message);

            var diskAfterClear = File.ReadAllText(all.CurrentLogFile, Encoding.UTF8);
            Assert.Contains("Certificado confiavel importado", diskAfterClear, StringComparison.Ordinal);
            Assert.Contains(AppLogStore.ClearLogMessage, diskAfterClear, StringComparison.Ordinal);
        }
        finally
        {
            TryDeleteDirectory(tempDir);
        }
    }

    [Fact]
    public void AppLogStore_Retention_KeepsAtMostSevenDailyFiles()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "iaopc-logret-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var currentDate = new DateTimeOffset(2026, 12, 1, 10, 0, 0, TimeSpan.Zero);
            var paths = new PortablePaths(baseDirectory: tempDir, dataDirectoryOverride: tempDir);
            var store = new AppLogStore(paths, capacity: 100, utcNowProvider: () => currentDate);

            for (var day = 0; day < 10; day++)
            {
                currentDate = new DateTimeOffset(2026, 12, 1 + day, 10, 0, 0, TimeSpan.Zero);
                store.Add("info", "Hub", $"Entrada dia {day + 1}");
            }

            var logFiles = Directory.GetFiles(paths.LogsDirectory, "ia-opc-client-*.log")
                .Select(Path.GetFileName)
                .OrderBy(name => name, StringComparer.Ordinal)
                .ToArray();

            Assert.Equal(AppLogStore.MaxRetainedDailyFiles, logFiles.Length);
            Assert.Equal("ia-opc-client-20261204.log", logFiles[0]);
            Assert.Equal("ia-opc-client-20261210.log", logFiles[^1]);
        }
        finally
        {
            TryDeleteDirectory(tempDir);
        }
    }

    [Fact]
    public void AppLogLoggerProvider_FiltersFrameworkNoise_AndMapsSources()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "iaopc-logprov-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var paths = new PortablePaths(baseDirectory: tempDir, dataDirectoryOverride: tempDir);
            var store = new AppLogStore(paths);
            using var provider = new AppLogLoggerProvider(store);

            var aspNetLogger = provider.CreateLogger("Microsoft.AspNetCore.Hosting.Diagnostics");
            aspNetLogger.Log(LogLevel.Information, default, "Request starting noise", null, static (s, _) => s);
            aspNetLogger.Log(LogLevel.Warning, default, "Important framework warning", null, static (s, _) => s);

            var pkiLogger = provider.CreateLogger("IaOpcClient.Hub.Services.OpcUaCertificateService");
            pkiLogger.Log(LogLevel.Information, default, "Certificado PKI gerado", null, static (s, _) => s);

            var logs = store.GetLogs();
            Assert.Equal(2, logs.Entries.Count);
            Assert.Equal("Hub", logs.Entries[0].Source);
            Assert.Equal("warn", logs.Entries[0].Level);
            Assert.Equal("Pki", logs.Entries[1].Source);
            Assert.Equal("info", logs.Entries[1].Level);
        }
        finally
        {
            TryDeleteDirectory(tempDir);
        }
    }

    [Fact]
    public async Task AppLogLoggerProvider_BlocksReentrancy_DuringRealtimeDispatch()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), "iaopc-logreentrancy-test-" + Guid.NewGuid().ToString("N"));
        try
        {
            var paths = new PortablePaths(baseDirectory: tempDir, dataDirectoryOverride: tempDir);
            var store = new AppLogStore(paths);
            using var provider = new AppLogLoggerProvider(store);

            var signalRLogger = provider.CreateLogger("Microsoft.AspNetCore.SignalR.HubConnectionContext");
            var dispatchCount = 0;
            var firstDispatchDone = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

            store.AttachRealtimeDispatcher(async _ =>
            {
                Interlocked.Increment(ref dispatchCount);
                // Simulate SignalR emitting Warning/Error synchronously and across an await during LogEntry broadcast.
                signalRLogger.Log(LogLevel.Warning, default, "SignalR sync warning during LogEntry", null, static (s, _) => s);
                await Task.Yield();
                signalRLogger.Log(LogLevel.Error, default, "SignalR async error during LogEntry", null, static (s, _) => s);
                firstDispatchDone.TrySetResult();
            });

            store.Add("info", "Hub", "Original log entry");

            await firstDispatchDone.Task.WaitAsync(TimeSpan.FromSeconds(5));
            // Give any stray reentrant dispatch a brief moment if the guard were broken.
            await Task.Delay(50);

            Assert.Equal(1, Volatile.Read(ref dispatchCount));
            var logs = store.GetLogs();
            Assert.Single(logs.Entries);
            Assert.Equal("Original log entry", logs.Entries[0].Message);

            // Confirm normal logging still works after dispatch completes (AsyncLocal reset in finally).
            var secondDispatchDone = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            store.AttachRealtimeDispatcher(_ =>
            {
                secondDispatchDone.TrySetResult();
                return Task.CompletedTask;
            });

            signalRLogger.Log(LogLevel.Warning, default, "Normal warning outside dispatch", null, static (s, _) => s);
            await secondDispatchDone.Task.WaitAsync(TimeSpan.FromSeconds(5));

            var afterNormal = store.GetLogs();
            Assert.Equal(2, afterNormal.Entries.Count);
            Assert.Equal("Normal warning outside dispatch", afterNormal.Entries[1].Message);
        }
        finally
        {
            TryDeleteDirectory(tempDir);
        }
    }

    [Fact]
    public async Task LogsEndpoints_RequireAuthentication()
    {
        using var client = _factory.CreateClient();

        using var getResp = await client.GetAsync("/api/logs");
        Assert.Equal(HttpStatusCode.Unauthorized, getResp.StatusCode);

        using var clearResp = await client.PostAsync("/api/logs/clear", content: null);
        Assert.Equal(HttpStatusCode.Unauthorized, clearResp.StatusCode);

        using var downloadResp = await client.GetAsync("/api/logs/download");
        Assert.Equal(HttpStatusCode.Unauthorized, downloadResp.StatusCode);
    }

    [Fact]
    public async Task LogsEndpoints_ClearEnforcesCsrf_AndAllEndpointsWorkWhenAuthenticated()
    {
        using var client = _factory.CreateClient(new WebApplicationFactoryClientOptions { HandleCookies = false });
        var store = _factory.Services.GetRequiredService<AppLogStore>();

        // 1. Seed entries
        store.Add("info", "Scanner", "Scan HTTP test entry");
        store.Add("warn", "OpcAe", "Area browser not implemented HTTP test");

        // 2. GET /api/logs with header auth and filters
        using var getReq = new HttpRequestMessage(HttpMethod.Get, "/api/logs?source=OpcAe&limit=10");
        getReq.Headers.Add(SessionTokenService.HeaderName, BootToken);
        using var getResp = await client.SendAsync(getReq);

        Assert.Equal(HttpStatusCode.OK, getResp.StatusCode);
        var list = JsonSerializer.Deserialize<AppLogListResponse>(
            await getResp.Content.ReadAsStringAsync(),
            CaseInsensitiveJsonOptions);

        Assert.NotNull(list);
        Assert.NotEmpty(list.Entries);
        Assert.All(list.Entries, e => Assert.Equal("OpcAe", e.Source));
        Assert.False(string.IsNullOrWhiteSpace(list.LogDirectory));
        Assert.False(string.IsNullOrWhiteSpace(list.CurrentLogFile));
        Assert.True(list.TotalBuffered >= list.Entries.Count);

        // 3. GET /api/logs/download returns UTF-8 text file
        using var dlReq = new HttpRequestMessage(HttpMethod.Get, "/api/logs/download");
        dlReq.Headers.Add(SessionTokenService.HeaderName, BootToken);
        using var dlResp = await client.SendAsync(dlReq);

        Assert.Equal(HttpStatusCode.OK, dlResp.StatusCode);
        Assert.Equal("text/plain", dlResp.Content.Headers.ContentType?.MediaType);
        Assert.Equal("ia-opc-client-logs.log", dlResp.Content.Headers.ContentDisposition?.FileName?.Trim('"'));
        var dlText = await dlResp.Content.ReadAsStringAsync();
        Assert.Contains("Area browser not implemented HTTP test", dlText, StringComparison.Ordinal);

        // 4. POST /api/logs/clear with cookie only (no CSRF header/json) must return 403
        using var badCsrfReq = new HttpRequestMessage(HttpMethod.Post, "/api/logs/clear")
        {
            Content = new StringContent("clear=1", Encoding.UTF8, "text/plain")
        };
        badCsrfReq.Headers.Add("Cookie", $"iaopc_session={BootToken}");
        using var badCsrfResp = await client.SendAsync(badCsrfReq);
        Assert.Equal(HttpStatusCode.Forbidden, badCsrfResp.StatusCode);

        // 5. POST /api/logs/clear with valid header auth clears memory buffer and adds clear notice
        using var clearReq = new HttpRequestMessage(HttpMethod.Post, "/api/logs/clear");
        clearReq.Headers.Add(SessionTokenService.HeaderName, BootToken);
        using var clearResp = await client.SendAsync(clearReq);
        Assert.Equal(HttpStatusCode.OK, clearResp.StatusCode);

        using var afterClearReq = new HttpRequestMessage(HttpMethod.Get, "/api/logs");
        afterClearReq.Headers.Add(SessionTokenService.HeaderName, BootToken);
        using var afterClearResp = await client.SendAsync(afterClearReq);
        Assert.Equal(HttpStatusCode.OK, afterClearResp.StatusCode);

        var afterClearList = JsonSerializer.Deserialize<AppLogListResponse>(
            await afterClearResp.Content.ReadAsStringAsync(),
            CaseInsensitiveJsonOptions);

        Assert.NotNull(afterClearList);
        Assert.Contains(afterClearList.Entries, e => e.Message == AppLogStore.ClearLogMessage);
    }

    private static void TryDeleteDirectory(string path)
    {
        if (!Directory.Exists(path))
        {
            return;
        }

        try
        {
            Directory.Delete(path, recursive: true);
        }
        catch (IOException)
        {
            // Best-effort temp cleanup.
        }
    }
}
