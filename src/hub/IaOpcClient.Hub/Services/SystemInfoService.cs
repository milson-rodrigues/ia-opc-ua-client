using System.Reflection;
using System.Runtime.InteropServices;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;

namespace IaOpcClient.Hub.Services;

public sealed class SystemInfoService(
    PortablePaths portablePaths,
    IWorkerClassicHost workerClassicHost)
{
    public const string AppName = "IA OPC Client";

    private const string ClassicUnsupportedReason =
        "OPC DA/A&E requer COM/DCOM nativo do Windows e não é suportado neste sistema operacional.";

    private readonly DateTimeOffset _startedAtUtc = DateTimeOffset.UtcNow;
    private readonly string _version = ResolveVersion();

    public SystemInfoDto GetSystemInfo()
    {
        var isWindows = OperatingSystem.IsWindows();
        var osName = isWindows
            ? "Windows"
            : OperatingSystem.IsLinux()
                ? "Linux"
                : OperatingSystem.IsMacOS()
                    ? "macOS"
                    : "Unknown";

        var protocols = new ProtocolCapabilitiesDto(
            OpcUa: new ProtocolCapabilityDto(Supported: true, Reason: null),
            OpcDa: isWindows
                ? new ProtocolCapabilityDto(Supported: true, Reason: null)
                : new ProtocolCapabilityDto(Supported: false, Reason: ClassicUnsupportedReason),
            OpcAe: isWindows
                ? new ProtocolCapabilityDto(Supported: true, Reason: null)
                : new ProtocolCapabilityDto(Supported: false, Reason: ClassicUnsupportedReason));

        var workerStatus = isWindows
            ? new WorkerStatusDto(Available: workerClassicHost.IsAvailable, Status: workerClassicHost.Status)
            : new WorkerStatusDto(Available: false, Status: "unsupported");

        return new SystemInfoDto(
            AppName: AppName,
            Version: _version,
            Os: osName,
            OsDescription: RuntimeInformation.OSDescription,
            Architecture: RuntimeInformation.ProcessArchitecture.ToString(),
            RuntimeIdentifier: RuntimeInformation.RuntimeIdentifier,
            Protocols: protocols,
            WorkerClassic: workerStatus,
            DataDirectory: portablePaths.DataDirectory,
            StartedAtUtc: _startedAtUtc);
    }

    private static string ResolveVersion()
    {
        var informational = typeof(SystemInfoService).Assembly
            .GetCustomAttribute<AssemblyInformationalVersionAttribute>()
            ?.InformationalVersion;

        if (!string.IsNullOrWhiteSpace(informational))
        {
            var plusIndex = informational.IndexOf('+', StringComparison.Ordinal);
            return plusIndex > 0 ? informational[..plusIndex] : informational;
        }

        return typeof(SystemInfoService).Assembly.GetName().Version?.ToString() ?? "2.0.0-dev";
    }
}
