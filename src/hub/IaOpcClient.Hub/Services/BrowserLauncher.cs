using System.Diagnostics;
using IaOpcClient.Hub.Configuration;
using IaOpcClient.Hub.Security;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;

namespace IaOpcClient.Hub.Services;

public sealed class BrowserLauncher(
    IServer server,
    IHostApplicationLifetime lifetime,
    IHostEnvironment environment,
    HubLaunchOptions launchOptions,
    SessionTokenService tokenService,
    ILogger<BrowserLauncher> logger) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        lifetime.ApplicationStarted.Register(OnApplicationStarted);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    private void OnApplicationStarted()
    {
        if (environment.IsEnvironment("Testing"))
        {
            return;
        }

        var addresses = server.Features.Get<IServerAddressesFeature>()?.Addresses;
        var baseUrl = addresses?.FirstOrDefault(a =>
            a.StartsWith("http://127.0.0.1:", StringComparison.OrdinalIgnoreCase));

        if (string.IsNullOrWhiteSpace(baseUrl))
        {
            return;
        }

        var normalizedBase = baseUrl.TrimEnd('/');
        var launchUrl = $"{normalizedBase}/?token={Uri.EscapeDataString(tokenService.CurrentToken)}";

        Console.WriteLine($"IA OPC Client Hub listening on {normalizedBase}");
        Console.WriteLine($"Open UI: {launchUrl}");

        if (launchOptions.NoBrowser)
        {
            HubLog.BrowserAutoLaunchDisabled(logger);
            return;
        }

        TryOpenBrowser(launchUrl);
    }

    private void TryOpenBrowser(string url)
    {
        try
        {
            ProcessStartInfo startInfo;
            if (OperatingSystem.IsWindows())
            {
                startInfo = new ProcessStartInfo
                {
                    FileName = url,
                    UseShellExecute = true
                };
            }
            else if (OperatingSystem.IsMacOS())
            {
                startInfo = new ProcessStartInfo
                {
                    FileName = "open",
                    UseShellExecute = false
                };
                startInfo.ArgumentList.Add(url);
            }
            else
            {
                startInfo = new ProcessStartInfo
                {
                    FileName = "xdg-open",
                    UseShellExecute = false
                };
                startInfo.ArgumentList.Add(url);
            }

            using var _ = Process.Start(startInfo);
        }
        catch (Exception ex)
        {
            HubLog.BrowserLaunchFailed(logger, ex);
        }
    }
}
