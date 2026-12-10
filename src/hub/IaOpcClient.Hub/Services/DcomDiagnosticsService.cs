using System.Diagnostics;
using System.Globalization;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using IaOpcClient.Shared.Contracts;
using IaOpcClient.Shared.Paths;

namespace IaOpcClient.Hub.Services;

public sealed record DcomDiagnosticsRequest
{
    public string? TargetHost { get; init; }

    public int[]? UaPorts { get; init; }

    private readonly int _timeoutMs = 3000;
    public int TimeoutMs
    {
        get => _timeoutMs;
        init => _timeoutMs = Math.Clamp(value, 500, 10000);
    }
}

public sealed record ComDllDiagnosticDto(
    string Name,
    bool InPortableCom,
    bool InSystem,
    string Status,
    bool FoundInSystem32,
    bool FoundInSysWow64,
    string? ResolvedPath);

public sealed record TcpPortDiagnosticDto(
    int Port,
    string Service,
    bool Reachable,
    long? LatencyMs,
    string? Error);

public sealed record DcomChecklistItemDto(
    string Id,
    string Title,
    string Scope,
    string Description,
    string? Command);

public sealed record DcomDiagnosticsResponse(
    DateTimeOffset CheckedAtUtc,
    string Os,
    bool IsWindows,
    bool DcomSupported,
    string RegFreeComStatus,
    IReadOnlyList<ComDllDiagnosticDto> ComDlls,
    string OpcEnumServiceStatus,
    string Kb5004442Level,
    string? TargetHost,
    IReadOnlyList<TcpPortDiagnosticDto> TcpChecks,
    string? WorkerExecutablePath,
    string? PortableComDirectory,
    string GeneratedFirewallScript,
    IReadOnlyList<DcomChecklistItemDto> Checklist);

public sealed class DcomDiagnosticsService(PortablePaths portablePaths)
{
    private static readonly string[] RequiredProxyDlls =
    [
        "opccomn_ps.dll",
        "opcproxy.dll",
        "opc_aeps.dll"
    ];

    public async Task<DcomDiagnosticsResponse> RunDiagnosticsAsync(
        DcomDiagnosticsRequest? request,
        CancellationToken cancellationToken = default)
    {
        var req = request ?? new DcomDiagnosticsRequest();
        var isWindows = OperatingSystem.IsWindows();
        var osName = isWindows
            ? "Windows"
            : OperatingSystem.IsLinux()
                ? "Linux"
                : OperatingSystem.IsMacOS()
                    ? "macOS"
                    : "Unknown";

        string? normalizedHost = null;
        if (!string.IsNullOrWhiteSpace(req.TargetHost))
        {
            normalizedHost = UnifiedScanService.ValidateAndNormalizeHost(req.TargetHost);
        }

        var portableWorkersComDir = Path.Combine(portablePaths.WorkersDirectory, "com");
        var portableRootComDir = Path.Combine(portablePaths.BaseDirectory, "com");
        var (regFreeStatus, comDlls) = CheckProxyDlls(isWindows, portableWorkersComDir, portableRootComDir);

        var preferredComDirectory = Directory.Exists(portableRootComDir) &&
            !RequiredProxyDlls.Any(dll => File.Exists(Path.Combine(portableWorkersComDir, dll)))
            ? portableRootComDir
            : portableWorkersComDir;

        var opcEnumStatus = isWindows ? QueryOpcEnumServiceStatusWindows() : "unsupported";
        var kb5004442Level = isWindows
            ? ReadKb5004442HardeningWindows()
            : "Não aplicável (somente Windows)";

        var tcpChecks = normalizedHost is not null
            ? await ProbePortsAsync(normalizedHost, req.UaPorts, req.TimeoutMs, cancellationToken)
            : [];

        var firewallScript = BuildFirewallScript(portablePaths.ClassicWorkerExecutablePath, normalizedHost);
        var checklist = BuildChecklist(isWindows, regFreeStatus, opcEnumStatus, kb5004442Level, tcpChecks, normalizedHost);

        return new DcomDiagnosticsResponse(
            CheckedAtUtc: DateTimeOffset.UtcNow,
            Os: osName,
            IsWindows: isWindows,
            DcomSupported: isWindows,
            RegFreeComStatus: regFreeStatus,
            ComDlls: comDlls,
            OpcEnumServiceStatus: opcEnumStatus,
            Kb5004442Level: kb5004442Level,
            TargetHost: normalizedHost,
            TcpChecks: tcpChecks,
            WorkerExecutablePath: isWindows ? portablePaths.ClassicWorkerExecutablePath : null,
            PortableComDirectory: isWindows ? preferredComDirectory : null,
            GeneratedFirewallScript: firewallScript,
            Checklist: checklist);
    }

    private static (string Status, IReadOnlyList<ComDllDiagnosticDto> Checks) CheckProxyDlls(
        bool isWindows,
        string portableWorkersComDir,
        string portableBaseComDir)
    {
        if (!isWindows)
        {
            var unsupportedChecks = RequiredProxyDlls
                .Select(dll => new ComDllDiagnosticDto(dll, false, false, "unsupported", false, false, null))
                .ToArray();
            return ("unsupported", unsupportedChecks);
        }

        var system32Dir = Environment.SystemDirectory;
        var sysWow64Dir = Environment.GetFolderPath(Environment.SpecialFolder.SystemX86);

        var checks = new List<ComDllDiagnosticDto>(RequiredProxyDlls.Length);
        var allInPortable = true;
        var allInSystem = true;

        foreach (var dll in RequiredProxyDlls)
        {
            var workersComPath = Path.Combine(portableWorkersComDir, dll);
            var baseComPath = Path.Combine(portableBaseComDir, dll);
            var inPortable = File.Exists(workersComPath) || File.Exists(baseComPath);

            var sys32Path = !string.IsNullOrWhiteSpace(system32Dir) ? Path.Combine(system32Dir, dll) : string.Empty;
            var sysWow64Path = !string.IsNullOrWhiteSpace(sysWow64Dir) ? Path.Combine(sysWow64Dir, dll) : string.Empty;

            var inSys32 = !string.IsNullOrEmpty(sys32Path) && File.Exists(sys32Path);
            var inSysWow64 = !string.IsNullOrEmpty(sysWow64Path) && File.Exists(sysWow64Path);
            var inSystem = inSys32 || inSysWow64;

            string? resolved = File.Exists(workersComPath)
                ? workersComPath
                : File.Exists(baseComPath)
                    ? baseComPath
                    : inSys32
                        ? sys32Path
                        : inSysWow64
                            ? sysWow64Path
                            : null;

            var dllStatus = inPortable
                ? "regFree"
                : inSystem
                    ? "systemRegistry"
                    : "missing";

            if (!inPortable)
            {
                allInPortable = false;
            }

            if (!inSystem)
            {
                allInSystem = false;
            }

            checks.Add(new ComDllDiagnosticDto(dll, inPortable, inSystem, dllStatus, inSys32, inSysWow64, resolved));
        }

        var status = allInPortable
            ? "regFree"
            : allInSystem
                ? "systemRegistry"
                : "missing";

        return (status, checks);
    }

    private static async Task<IReadOnlyList<TcpPortDiagnosticDto>> ProbePortsAsync(
        string host,
        int[]? requestedUaPorts,
        int timeoutMs,
        CancellationToken cancellationToken)
    {
        var uaPorts = (requestedUaPorts is { Length: > 0 } ? requestedUaPorts : IpScanRequest.CreateDefaultUaPorts())
            .Where(p => p is >= 1 and <= 65535)
            .Distinct()
            .Take(16)
            .ToList();

        var portsToTest = new List<(int Port, string Service)>
        {
            (135, "DCOM/RPC (EPMap)")
        };

        foreach (var p in uaPorts)
        {
            if (p != 135)
            {
                portsToTest.Add((p, "OPC UA"));
            }
        }

        var tasks = portsToTest.Select(item => ProbeSinglePortAsync(host, item.Port, item.Service, timeoutMs, cancellationToken));
        return await Task.WhenAll(tasks);
    }

    private static async Task<TcpPortDiagnosticDto> ProbeSinglePortAsync(
        string host,
        int port,
        string service,
        int timeoutMs,
        CancellationToken cancellationToken)
    {
        var sw = Stopwatch.StartNew();
        using var tcp = new TcpClient();
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        cts.CancelAfter(timeoutMs);

        try
        {
            await tcp.ConnectAsync(host, port, cts.Token);
            sw.Stop();
            return new TcpPortDiagnosticDto(
                Port: port,
                Service: service,
                Reachable: true,
                LatencyMs: sw.ElapsedMilliseconds,
                Error: null);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            sw.Stop();
            return new TcpPortDiagnosticDto(
                Port: port,
                Service: service,
                Reachable: false,
                LatencyMs: null,
                Error: $"Timeout após {timeoutMs} ms na porta TCP {port} (possível bloqueio de firewall).");
        }
        catch (SocketException ex)
        {
            sw.Stop();
            return new TcpPortDiagnosticDto(
                Port: port,
                Service: service,
                Reachable: false,
                LatencyMs: null,
                Error: $"Conexão recusada ou inacessível na porta TCP {port} ({ex.SocketErrorCode}).");
        }
    }

    internal static string EscapePowerShellSingleQuoted(string value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }

        var sb = new StringBuilder(value.Length + 8);
        foreach (var ch in value)
        {
            if (ch is '\r' or '\n' or '\0')
            {
                continue;
            }

            if (ch is '\'' or '\u2018' or '\u2019' or '\u201A' or '\u201B')
            {
                sb.Append(ch);
                sb.Append(ch);
            }
            else
            {
                sb.Append(ch);
            }
        }

        return sb.ToString();
    }

    internal static string BuildFirewallScript(string workerExePath, string? targetHost)
    {
        var escapedWorkerPath = EscapePowerShellSingleQuoted(workerExePath);
        var hostPlaceholder = string.IsNullOrWhiteSpace(targetHost) ? "192.168.1.10" : targetHost;
        var escapedHost = EscapePowerShellSingleQuoted(hostPlaceholder);

        var sb = new StringBuilder();
        sb.AppendLine("# Script PowerShell somente-referência gerado pelo IA OPC Client (execute como Administrador se necessário)");
        sb.AppendLine(CultureInfo.InvariantCulture, $"$workerExe = '{escapedWorkerPath}'");
        sb.AppendLine(CultureInfo.InvariantCulture, $"$targetHost = '{escapedHost}'");
        sb.AppendLine();
        sb.AppendLine("# 1. Testar conectividade TCP na porta 135 (RPC Endpoint Mapper / DCOM)");
        sb.AppendLine("Test-NetConnection -ComputerName $targetHost -Port 135");
        sb.AppendLine();
        sb.AppendLine("# 2. Liberar o OpcClassicWorker.exe no Windows Firewall (necessário para callbacks DCOM de OPC A&E e DA assíncrono)");
        sb.AppendLine("New-NetFirewallRule -DisplayName 'IA OPC Client - Classic Worker (Inbound)' -Direction Inbound -Program $workerExe -Action Allow -Profile Domain,Private");
        sb.AppendLine("New-NetFirewallRule -DisplayName 'IA OPC Client - Classic Worker (Outbound)' -Direction Outbound -Program $workerExe -Action Allow -Profile Domain,Private");
        return sb.ToString();
    }

    private static List<DcomChecklistItemDto> BuildChecklist(
        bool isWindows,
        string regFreeStatus,
        string opcEnumStatus,
        string kb5004442Level,
        IReadOnlyList<TcpPortDiagnosticDto> tcpChecks,
        string? targetHost)
    {
        var items = new List<DcomChecklistItemDto>();
        var hostSample = string.IsNullOrWhiteSpace(targetHost) ? "192.168.1.10" : targetHost;

        if (!isWindows)
        {
            items.Add(new DcomChecklistItemDto(
                Id: "platform",
                Title: "Plataforma operacional",
                Scope: "Cliente",
                Description: "OPC DA e OPC A&E utilizam COM/DCOM nativo do Windows. Neste SO, apenas OPC UA está habilitado.",
                Command: null));
            return items;
        }

        items.Add(new DcomChecklistItemDto(
            Id: "regfree_com",
            Title: "Proxies COM OPC (opccomn_ps.dll, opcproxy.dll, opc_aeps.dll)",
            Scope: "Cliente",
            Description: regFreeStatus switch
            {
                "regFree" => "Todas as 3 DLLs de proxy OPC estão presentes na pasta portátil com/ (ou workers/com/) — modo Reg-Free COM ativo.",
                "systemRegistry" => "As 3 DLLs OPC Core Components foram detectadas no sistema (System32/SysWOW64).",
                _ => "Uma ou mais DLLs (opccomn_ps.dll, opcproxy.dll, opc_aeps.dll) não foram encontradas em com/ (nem em workers/com/ ou System32/SysWOW64). Copie-as para com/ na mesma arquitetura do worker."
            },
            Command: null));

        items.Add(new DcomChecklistItemDto(
            Id: "opcenum_service",
            Title: "Serviço OPCEnum",
            Scope: "Servidor",
            Description: $"Status local do serviço OPCEnum: {opcEnumStatus}. Para descoberta remota, o serviço OPCEnum deve estar em execução no servidor OPC alvo.",
            Command: "Get-Service -Name OpcEnum"));

        items.Add(new DcomChecklistItemDto(
            Id: "kb5004442",
            Title: "Endurecimento DCOM (KB5004442 / CVE-2021-26414)",
            Scope: "Cliente / Servidor",
            Description: $"{kb5004442Level} O IA OPC Client negocia RPC_C_AUTHN_LEVEL_PKT_INTEGRITY por padrão.",
            Command: "Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Ole\\AppCompat' -Name RequireIntegrityActivationAuthenticationLevel -ErrorAction SilentlyContinue"));

        var port135 = tcpChecks.FirstOrDefault(p => p.Port == 135);
        items.Add(new DcomChecklistItemDto(
            Id: "rpc_port_135",
            Title: "Conectividade TCP Porta 135 (RPC/DCOM) e Portas Dinâmicas",
            Scope: "Rede / Firewall",
            Description: port135 is null
                ? "Informe um IP/host alvo para testar TCP 135. Libere TCP 135 e portas dinâmicas RPC (49152-65535) entre cliente e servidor."
                : port135.Reachable
                    ? $"Porta TCP 135 acessível em {port135.LatencyMs} ms. Confirme também portas dinâmicas RPC (49152-65535)."
                    : $"{port135.Error} Libere TCP 135 e portas dinâmicas RPC no firewall.",
            Command: $"Test-NetConnection -ComputerName '{EscapePowerShellSingleQuoted(hostSample)}' -Port 135"));

        items.Add(new DcomChecklistItemDto(
            Id: "workgroup_callbacks",
            Title: "Workgroup, Credenciais e Callbacks Reversos (A&E / DA Assíncrono)",
            Scope: "Cliente / Servidor",
            Description: "Callbacks DCOM reversos exigem que o servidor conecte de volta ao OpcClassicWorker.exe. Em Workgroups sem AD, use o script de Firewall e credenciais espelhadas (ou polling síncrono no OPC DA).",
            Command: "dcomcnfg"));

        return items;
    }

    [SupportedOSPlatform("windows")]
    private static string QueryOpcEnumServiceStatusWindows()
    {
        const uint ScManagerConnect = 0x0001;
        const uint ServiceQueryStatus = 0x0004;
        const int ErrorServiceDoesNotExist = 1060;
        const int ErrorAccessDenied = 5;

        var scm = OpenSCManagerW(null, null, ScManagerConnect);
        if (scm == IntPtr.Zero)
        {
            var err = Marshal.GetLastWin32Error();
            return err == ErrorAccessDenied ? "AccessDenied" : $"Unavailable (Win32 {err})";
        }

        try
        {
            var svc = OpenServiceW(scm, "OpcEnum", ServiceQueryStatus);
            if (svc == IntPtr.Zero)
            {
                var err = Marshal.GetLastWin32Error();
                return err switch
                {
                    ErrorServiceDoesNotExist => "NotInstalled",
                    ErrorAccessDenied => "AccessDenied",
                    _ => $"Unknown (Win32 {err})"
                };
            }

            try
            {
                if (!QueryServiceStatus(svc, out var status))
                {
                    return $"Unknown (Win32 {Marshal.GetLastWin32Error()})";
                }

                return status.dwCurrentState switch
                {
                    1 => "Stopped",
                    2 => "StartPending",
                    3 => "StopPending",
                    4 => "Running",
                    5 => "ContinuePending",
                    6 => "PausePending",
                    7 => "Paused",
                    _ => $"State({status.dwCurrentState})"
                };
            }
            finally
            {
                CloseServiceHandle(svc);
            }
        }
        finally
        {
            CloseServiceHandle(scm);
        }
    }

    [SupportedOSPlatform("windows")]
    private static string ReadKb5004442HardeningWindows()
    {
        const uint KeyRead = 0x20019;
        const uint RegDword = 4;
        var hklm = new IntPtr(unchecked((int)0x80000002));

        var openResult = RegOpenKeyExW(
            hklm,
            @"SOFTWARE\Microsoft\Ole\AppCompat",
            0,
            KeyRead,
            out var hKey);

        if (openResult != 0)
        {
            return "Padrão Windows (PKT_INTEGRITY obrigatório via KB5004442)";
        }

        try
        {
            uint dataType = 0;
            uint dataSize = 4;
            int value = 0;

            var queryResult = RegQueryValueExW(
                hKey,
                "RequireIntegrityActivationAuthenticationLevel",
                IntPtr.Zero,
                ref dataType,
                ref value,
                ref dataSize);

            if (queryResult != 0 || dataType != RegDword)
            {
                return "Padrão Windows (PKT_INTEGRITY obrigatório via KB5004442)";
            }

            return value == 0
                ? "Registro = 0 (desabilitado no registro; ignorado em Windows atualizado pós-mar/2023)"
                : $"Registro = {value} (KB5004442 ativo: PKT_INTEGRITY obrigatório)";
        }
        finally
        {
            _ = RegCloseKey(hKey);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ServiceStatus
    {
        public uint dwServiceType;
        public uint dwCurrentState;
        public uint dwControlsAccepted;
        public uint dwWin32ExitCode;
        public uint dwServiceSpecificExitCode;
        public uint dwCheckPoint;
        public uint dwWaitHint;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenSCManagerW(string? lpMachineName, string? lpDatabaseName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr OpenServiceW(IntPtr hSCManager, string lpServiceName, uint dwDesiredAccess);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool QueryServiceStatus(IntPtr hService, out ServiceStatus lpServiceStatus);

    [DllImport("advapi32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseServiceHandle(IntPtr hSCObject);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int RegOpenKeyExW(
        IntPtr hKey,
        string lpSubKey,
        uint ulOptions,
        uint samDesired,
        out IntPtr phkResult);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern int RegQueryValueExW(
        IntPtr hKey,
        string lpValueName,
        IntPtr lpReserved,
        ref uint lpType,
        ref int lpData,
        ref uint lpcbData);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern int RegCloseKey(IntPtr hKey);
}
