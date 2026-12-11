using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using IaOpcClient.Hub.Configuration;
using IaOpcClient.Hub.Endpoints;
using IaOpcClient.Hub.Hubs;
using IaOpcClient.Hub.Security;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Paths;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.FileProviders;

const string DevCorsPolicyName = "LocalViteDev";

var builder = WebApplication.CreateBuilder(args);

var launchOptions = HubLaunchOptions.Parse(args, builder.Configuration);
var portablePaths = new PortablePaths(
    baseDirectory: AppContext.BaseDirectory,
    dataDirectoryOverride: launchOptions.DataDirectoryOverride);

portablePaths.EnsureDirectoriesExist();

var appLogStore = new AppLogStore(portablePaths);
builder.Logging.AddProvider(new AppLogLoggerProvider(appLogStore));

if (!builder.Environment.IsEnvironment("Testing"))
{
    var boundPort = HubLaunchOptions.ResolveKestrelPort(
        launchOptions.Port,
        portExplicitlySet: launchOptions.PortExplicitlySet);

    builder.WebHost.ConfigureKestrel(options =>
    {
        // Clear Kestrel configuration loader so Kestrel__Endpoints__* cannot open external listeners.
        options.Configure(new ConfigurationBuilder().Build(), reloadOnChange: false);
        options.Listen(IPAddress.Loopback, boundPort);
    });
}

builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    options.SerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.Never;
});

builder.Services.AddSignalR().AddJsonProtocol(options =>
{
    options.PayloadSerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    options.PayloadSerializerOptions.DefaultIgnoreCondition = JsonIgnoreCondition.Never;
});

builder.Services.AddSingleton(launchOptions);
builder.Services.AddSingleton(portablePaths);
builder.Services.AddSingleton(appLogStore);
builder.Services.AddSingleton<SessionTokenService>();
builder.Services.AddSingleton<WorkerClassicHost>();
builder.Services.AddSingleton<IWorkerClassicHost>(sp => sp.GetRequiredService<WorkerClassicHost>());
builder.Services.AddHostedService(sp => sp.GetRequiredService<WorkerClassicHost>());
builder.Services.AddSingleton<OpcUaCertificateService>();
builder.Services.AddSingleton<OpcUaEngine>();
builder.Services.AddSingleton<UnifiedScanService>();
builder.Services.AddSingleton<UnifiedSessionManager>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<UnifiedSessionManager>());
builder.Services.AddSingleton<DcomDiagnosticsService>();
builder.Services.AddSingleton<SystemInfoService>();
builder.Services.AddHostedService<BrowserLauncher>();

if (builder.Environment.IsDevelopment())
{
    builder.Services.AddCors(options =>
    {
        options.AddPolicy(DevCorsPolicyName, policy =>
        {
            policy.WithOrigins("http://127.0.0.1:5173", "http://localhost:5173")
                .AllowAnyHeader()
                .AllowAnyMethod()
                .AllowCredentials();
        });
    });
}

var app = builder.Build();
appLogStore.AttachHubContext(app.Services.GetRequiredService<IHubContext<OpcRealtimeHub>>());

app.UseMiddleware<SecurityHeadersMiddleware>();
app.UseMiddleware<LoopbackAndHostValidationMiddleware>();

if (app.Environment.IsDevelopment())
{
    app.UseCors(DevCorsPolicyName);
}

app.UseMiddleware<SessionAuthMiddleware>();

var webRootPath = ResolveWebRootPath(app.Environment);
if (webRootPath is not null)
{
    var fileProvider = new PhysicalFileProvider(webRootPath);
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = fileProvider });
    app.UseStaticFiles(new StaticFileOptions { FileProvider = fileProvider });
}

app.MapGet("/api/health", () => Results.Ok(new { status = "ok" }));

app.MapPost("/api/auth/session", async (HttpContext context, SessionTokenService tokenService) =>
{
    AuthSessionRequest? payload = null;
    try
    {
        payload = await context.Request.ReadFromJsonAsync<AuthSessionRequest>(context.RequestAborted);
    }
    catch (Exception ex) when (ex is JsonException or InvalidOperationException)
    {
        // Treated as invalid token below.
    }

    if (payload is null || !tokenService.Validate(payload.Token))
    {
        return Results.Json(
            new { error = "invalid_token", message = "Token de sessão inválido." },
            statusCode: StatusCodes.Status401Unauthorized);
    }

    context.Response.Cookies.Append(
        SessionTokenService.CookieName,
        payload.Token!,
        new CookieOptions
        {
            HttpOnly = true,
            SameSite = SameSiteMode.Strict,
            Path = "/",
            IsEssential = true
        });

    return Results.Ok(new { authenticated = true });
});

app.MapGet("/api/system/info", (SystemInfoService systemInfoService) =>
    Results.Ok(systemInfoService.GetSystemInfo()));

app.MapGet("/api/logs", (
    string? level,
    string? source,
    string? search,
    int? limit,
    AppLogStore logStore) =>
{
    var result = logStore.GetLogs(level, source, search, limit);
    return Results.Ok(result);
});

app.MapPost("/api/logs/clear", (AppLogStore logStore) =>
{
    var clearEntry = logStore.Clear();
    return Results.Ok(new
    {
        cleared = true,
        totalBuffered = 1,
        entry = clearEntry
    });
});

app.MapGet("/api/logs/download", (
    string? level,
    string? source,
    string? search,
    AppLogStore logStore) =>
{
    var content = logStore.FormatLogsForDownload(level, source, search);
    var bytes = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false).GetBytes(content);
    return Results.File(bytes, "text/plain; charset=utf-8", "ia-opc-client-logs.log");
});

app.MapPost("/api/system/shutdown", (IHostApplicationLifetime lifetime, ILoggerFactory loggerFactory) =>
{
    var logger = loggerFactory.CreateLogger("SystemShutdown");
    HubLog.ShutdownRequested(logger);

    _ = Task.Run(async () =>
    {
        try
        {
            await Task.Delay(150);
            lifetime.StopApplication();
        }
        catch (Exception ex)
        {
            HubLog.ShutdownTriggerError(logger, ex);
        }
    });

    return Results.Json(
        new { status = "shutting_down" },
        statusCode: StatusCodes.Status202Accepted);
});

app.MapOpcEndpoints();
app.MapHub<OpcRealtimeHub>(OpcRealtimeHub.Route);

if (webRootPath is not null)
{
    var indexHtmlPath = Path.Combine(webRootPath, "index.html");
    if (File.Exists(indexHtmlPath))
    {
        app.MapFallback("{*path:nonfile}", async (HttpContext context) =>
        {
            if (context.Request.Path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase) ||
                context.Request.Path.StartsWithSegments("/hubs", StringComparison.OrdinalIgnoreCase))
            {
                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            context.Response.ContentType = "text/html; charset=utf-8";
            await context.Response.SendFileAsync(indexHtmlPath, context.RequestAborted);
        });
    }
}

app.Run();

static string? ResolveWebRootPath(IWebHostEnvironment environment)
{
    var baseWebRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
    if (Directory.Exists(baseWebRoot))
    {
        return baseWebRoot;
    }

    if (!string.IsNullOrWhiteSpace(environment.WebRootPath) && Directory.Exists(environment.WebRootPath))
    {
        return environment.WebRootPath;
    }

    return null;
}

internal sealed record AuthSessionRequest(string? Token);

public partial class Program;
