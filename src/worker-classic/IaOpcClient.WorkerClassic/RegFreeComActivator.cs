using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using IaOpcClient.WorkerClassic.Com;
using Microsoft.Win32;

namespace IaOpcClient.WorkerClassic;

internal sealed class RegFreeComActivator : IDisposable
{
    public const string ModeRegFree = "regFree";
    public const string ModeSystemRegistry = "systemRegistry";
    public const string ModeMissing = "missing";

    private const uint ActCtxFlagAssemblyDirectoryValid = 0x004;
    private static readonly IntPtr InvalidHandleValue = new(-1);

    private static readonly string[] RequiredProxyDlls =
    [
        "opccomn_ps.dll",
        "opcproxy.dll",
        "opc_aeps.dll"
    ];

    private static readonly (string Name, Guid Iid)[] KeyRegistryProbeInterfaces =
    [
        ("IOPCServerList2", OpcGuids.IidOpcServerList2),
        ("IOPCServerList", OpcGuids.IidOpcServerList),
        ("IOPCServer", OpcGuids.IidOpcServer),
        ("IOPCEventServer", OpcGuids.IidOpcEventServer)
    ];

    private const string DefaultRegFreeManifestXml = """
        <?xml version="1.0" encoding="utf-8" standalone="yes"?>
        <assembly manifestVersion="1.0" xmlns="urn:schemas-microsoft-com:asm.v1">
          <assemblyIdentity
              type="win32"
              name="IaOpcClient.OpcClassicProxyStubs"
              version="2.0.0.0" />

          <file name="opccomn_ps.dll">
            <comInterfaceProxyStub name="IOPCShutdown" iid="{F31DFDE1-07B6-11D2-B2D8-0060083BA1FB}" />
            <comInterfaceProxyStub name="IOPCCommon" iid="{F31DFDE2-07B6-11D2-B2D8-0060083BA1FB}" />
            <comInterfaceProxyStub name="IOPCServerList" iid="{13486D50-4821-11D2-A494-3CB306C10000}" />
            <comInterfaceProxyStub name="IOPCEnumGUID" iid="{55C382C8-21C7-4E88-96C1-BECFB1E3F483}" />
            <comInterfaceProxyStub name="IOPCServerList2" iid="{9DD0B56C-AD9E-43EE-8305-487F3188BF7A}" />
          </file>

          <file name="opcproxy.dll">
            <comInterfaceProxyStub name="IOPCServer" iid="{39C13A4D-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCBrowseServerAddressSpace" iid="{39C13A4F-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCGroupStateMgt" iid="{39C13A50-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCSyncIO" iid="{39C13A52-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCItemMgt" iid="{39C13A54-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCDataCallback" iid="{39C13A70-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCAsyncIO2" iid="{39C13A71-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCItemProperties" iid="{39C13A72-011E-11D0-9675-0020AFD8ADB3}" />
            <comInterfaceProxyStub name="IOPCBrowse" iid="{39227004-A18F-4B57-8B0A-5235670F4468}" />
            <comInterfaceProxyStub name="IOPCItemIO" iid="{85C0B427-2893-4CBC-BD78-E5FC5146F08F}" />
          </file>

          <file name="opc_aeps.dll">
            <comInterfaceProxyStub name="IOPCEventServer" iid="{65168851-5783-11D1-84A0-00608CB8A7E9}" />
            <comInterfaceProxyStub name="IOPCEventSubscriptionMgt" iid="{65168855-5783-11D1-84A0-00608CB8A7E9}" />
            <comInterfaceProxyStub name="IOPCEventAreaBrowser" iid="{65168857-5783-11D1-84A0-00608CB8A7E9}" />
            <comInterfaceProxyStub name="IOPCEventSink" iid="{6516885F-5783-11D1-84A0-00608CB8A7E9}" />
          </file>
        </assembly>
        """;

    private IntPtr _actCtxHandle = InvalidHandleValue;
    private int _disposed;

    private RegFreeComActivator(
        string mode,
        string comDirectory,
        bool directoryExists,
        string? manifestPath,
        bool activationContextActive,
        IReadOnlyList<string> detectedDlls,
        IReadOnlyList<string> missingDlls,
        IReadOnlyList<string> registeredSystemInterfaces,
        string diagnostic,
        IntPtr actCtxHandle)
    {
        Mode = mode;
        ComDirectory = comDirectory;
        DirectoryExists = directoryExists;
        ManifestPath = manifestPath;
        ActivationContextActive = activationContextActive;
        DetectedDlls = detectedDlls;
        MissingDlls = missingDlls;
        RegisteredSystemInterfaces = registeredSystemInterfaces;
        Diagnostic = diagnostic;
        _actCtxHandle = actCtxHandle;
    }

    public string Mode { get; }
    public string ComDirectory { get; }
    public bool DirectoryExists { get; }
    public string? ManifestPath { get; }
    public bool ActivationContextActive { get; }
    public IReadOnlyList<string> DetectedDlls { get; }
    public IReadOnlyList<string> MissingDlls { get; }
    public IReadOnlyList<string> RegisteredSystemInterfaces { get; }
    public string Diagnostic { get; }

    public static RegFreeComActivator Initialize()
    {
        var baseDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(AppContext.BaseDirectory));
        var parentDir = Directory.GetParent(baseDir)?.FullName;

        var candidates = new List<string>
        {
            Path.Combine(baseDir, "com")
        };

        if (!string.IsNullOrWhiteSpace(parentDir))
        {
            candidates.Add(Path.Combine(parentDir, "com"));
        }

        candidates.Add(baseDir);

        var selectedDirectory = candidates[0];
        var selectedAllRequired = false;
        var selectedDetectedRequired = 0;

        foreach (var candidate in candidates)
        {
            if (!Directory.Exists(candidate))
            {
                continue;
            }

            var foundCount = RequiredProxyDlls.Count(dll => File.Exists(Path.Combine(candidate, dll)));
            if (foundCount == RequiredProxyDlls.Length)
            {
                selectedDirectory = candidate;
                selectedAllRequired = true;
                selectedDetectedRequired = foundCount;
                break;
            }

            if (foundCount > selectedDetectedRequired)
            {
                selectedDirectory = candidate;
                selectedDetectedRequired = foundCount;
            }
        }

        if (selectedDetectedRequired == 0)
        {
            var comCandidates = candidates.Where(c => !string.Equals(c, baseDir, StringComparison.OrdinalIgnoreCase)).ToArray();
            var manifestDir = comCandidates.FirstOrDefault(c => File.Exists(Path.Combine(c, "opc-regfree.manifest")));
            if (!string.IsNullOrWhiteSpace(manifestDir))
            {
                selectedDirectory = manifestDir;
            }
            else
            {
                var existingComDir = comCandidates.FirstOrDefault(Directory.Exists);
                if (!string.IsNullOrWhiteSpace(existingComDir))
                {
                    selectedDirectory = existingComDir;
                }
            }
        }

        var dirExists = Directory.Exists(selectedDirectory);
        var detectedDlls = dirExists
            ? Directory.EnumerateFiles(selectedDirectory, "*.dll", SearchOption.TopDirectoryOnly)
                .Select(Path.GetFileName)
                .Where(name => !string.IsNullOrWhiteSpace(name))
                .Select(name => name!)
                .OrderBy(name => name, StringComparer.OrdinalIgnoreCase)
                .ToArray()
            : Array.Empty<string>();

        var missingDlls = RequiredProxyDlls
            .Where(required => !dirExists || !File.Exists(Path.Combine(selectedDirectory, required)))
            .ToArray();

        var systemInterfaces = ProbeSystemRegistryInterfaces();

        if (selectedAllRequired)
        {
            var manifestPath = EnsureManifestFile(selectedDirectory);
            if (!string.IsNullOrWhiteSpace(manifestPath) && File.Exists(manifestPath))
            {
                var actCtx = new ACTCTX
                {
                    cbSize = (uint)Marshal.SizeOf<ACTCTX>(),
                    dwFlags = ActCtxFlagAssemblyDirectoryValid,
                    lpSource = manifestPath,
                    lpAssemblyDirectory = selectedDirectory
                };

                var handle = CreateActCtxW(ref actCtx);
                if (handle != InvalidHandleValue && handle != IntPtr.Zero)
                {
                    // Probe ActivateActCtx on this thread and deactivate immediately on the same thread
                    // (async continuations run on arbitrary ThreadPool threads; COM operations enter/exit
                    // the context synchronously via EnterScope()).
                    var activated = ActivateActCtx(handle, out var probeCookie);
                    if (activated)
                    {
                        _ = DeactivateActCtx(0, probeCookie);
                        return new RegFreeComActivator(
                            mode: ModeRegFree,
                            comDirectory: selectedDirectory,
                            directoryExists: true,
                            manifestPath: manifestPath,
                            activationContextActive: true,
                            detectedDlls: detectedDlls,
                            missingDlls: [],
                            registeredSystemInterfaces: systemInterfaces,
                            diagnostic: $"Reg-Free COM ativo via '{manifestPath}' (opccomn_ps.dll, opcproxy.dll, opc_aeps.dll).",
                            actCtxHandle: handle);
                    }

                    var activateErr = Marshal.GetLastWin32Error();
                    ReleaseActCtx(handle);
                    return CreateFallbackResult(
                        selectedDirectory,
                        dirExists,
                        manifestPath,
                        detectedDlls,
                        missingDlls,
                        systemInterfaces,
                        $"ActivateActCtx falhou (Win32={activateErr}: {new Win32Exception(activateErr).Message}); usando fallback do sistema.");
                }

                var createErr = Marshal.GetLastWin32Error();
                return CreateFallbackResult(
                    selectedDirectory,
                    dirExists,
                    manifestPath,
                    detectedDlls,
                    missingDlls,
                    systemInterfaces,
                    $"CreateActCtxW falhou (Win32={createErr}: {new Win32Exception(createErr).Message}); usando fallback do sistema.");
            }
        }

        var existingManifest = Path.Combine(selectedDirectory, "opc-regfree.manifest");
        var resolvedManifest = File.Exists(existingManifest) ? existingManifest : null;

        var reason = missingDlls.Length > 0
            ? $"DLLs de proxy/stub ausentes para Reg-Free COM em '{selectedDirectory}': {string.Join(", ", missingDlls)}."
            : $"Manifesto Reg-Free COM não pôde ser ativado em '{selectedDirectory}'.";

        return CreateFallbackResult(
            selectedDirectory,
            dirExists,
            resolvedManifest,
            detectedDlls,
            missingDlls,
            systemInterfaces,
            reason);
    }

    public IDisposable EnterScope()
    {
        var handle = Volatile.Read(ref _actCtxHandle);
        if (Volatile.Read(ref _disposed) != 0 || handle == InvalidHandleValue || handle == IntPtr.Zero)
        {
            return NoOpScope.Instance;
        }

        if (ActivateActCtx(handle, out var cookie))
        {
            return new ActivationScope(cookie, Environment.CurrentManagedThreadId);
        }

        return NoOpScope.Instance;
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        var handle = Interlocked.Exchange(ref _actCtxHandle, InvalidHandleValue);
        if (handle != InvalidHandleValue && handle != IntPtr.Zero)
        {
            ReleaseActCtx(handle);
        }
    }

    private static RegFreeComActivator CreateFallbackResult(
        string comDirectory,
        bool directoryExists,
        string? manifestPath,
        string[] detectedDlls,
        string[] missingDlls,
        string[] systemInterfaces,
        string prefixReason)
    {
        if (systemInterfaces.Length > 0)
        {
            return new RegFreeComActivator(
                mode: ModeSystemRegistry,
                comDirectory: comDirectory,
                directoryExists: directoryExists,
                manifestPath: manifestPath,
                activationContextActive: false,
                detectedDlls: detectedDlls,
                missingDlls: missingDlls,
                registeredSystemInterfaces: systemInterfaces,
                diagnostic: $"{prefixReason} Fallback automático para HKCR ativo ({systemInterfaces.Length}/{KeyRegistryProbeInterfaces.Length} interfaces OPC registradas no Windows).",
                actCtxHandle: InvalidHandleValue);
        }

        return new RegFreeComActivator(
            mode: ModeMissing,
            comDirectory: comDirectory,
            directoryExists: directoryExists,
            manifestPath: manifestPath,
            activationContextActive: false,
            detectedDlls: detectedDlls,
            missingDlls: missingDlls,
            registeredSystemInterfaces: systemInterfaces,
            diagnostic: $"{prefixReason} Nenhum proxy/stub OPC Classic encontrado no registro do Windows (HKCR). Copie opccomn_ps.dll, opcproxy.dll e opc_aeps.dll para a pasta 'com\\' ou instale o OPC Core Components.",
            actCtxHandle: InvalidHandleValue);
    }

    private static string? EnsureManifestFile(string targetDirectory)
    {
        var manifestPath = Path.Combine(targetDirectory, "opc-regfree.manifest");
        if (File.Exists(manifestPath))
        {
            return manifestPath;
        }

        try
        {
            var baseDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(AppContext.BaseDirectory));
            var parentDir = Directory.GetParent(baseDir)?.FullName;
            var bundledCandidates = new List<string>
            {
                Path.Combine(baseDir, "com", "opc-regfree.manifest")
            };
            if (!string.IsNullOrWhiteSpace(parentDir))
            {
                bundledCandidates.Add(Path.Combine(parentDir, "com", "opc-regfree.manifest"));
            }

            foreach (var bundledPath in bundledCandidates)
            {
                if (File.Exists(bundledPath))
                {
                    File.Copy(bundledPath, manifestPath, overwrite: false);
                    return manifestPath;
                }
            }

            File.WriteAllText(manifestPath, DefaultRegFreeManifestXml, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
            return manifestPath;
        }
        catch (IOException)
        {
            return null;
        }
        catch (UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static string[] ProbeSystemRegistryInterfaces()
    {
        var registered = new List<string>();
        foreach (var (name, iid) in KeyRegistryProbeInterfaces)
        {
            try
            {
                var subKeyPath = $@"Interface\{iid:B}\ProxyStubClsid32";
                using var key = Registry.ClassesRoot.OpenSubKey(subKeyPath, writable: false);
                var value = key?.GetValue(null) as string;
                if (!string.IsNullOrWhiteSpace(value))
                {
                    registered.Add(name);
                }
            }
            catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException or IOException)
            {
                // Ignore restricted registry reads and keep probing remaining entries.
            }
        }

        return registered.ToArray();
    }

    private sealed class NoOpScope : IDisposable
    {
        public static readonly NoOpScope Instance = new();
        public void Dispose() { }
    }

    private sealed class ActivationScope(IntPtr cookie, int ownerThreadId) : IDisposable
    {
        private int _disposed;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _disposed, 1) == 0 &&
                Environment.CurrentManagedThreadId == ownerThreadId)
            {
                _ = DeactivateActCtx(0, cookie);
            }
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ACTCTX
    {
        public uint cbSize;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string? lpSource;
        public ushort wProcessorArchitecture;
        public ushort wLangId;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string? lpAssemblyDirectory;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string? lpResourceName;
        [MarshalAs(UnmanagedType.LPWStr)]
        public string? lpApplicationName;
        public IntPtr hModule;
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateActCtxW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateActCtxW(ref ACTCTX pActCtx);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ActivateActCtx(IntPtr hActCtx, out IntPtr lpCookie);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeactivateActCtx(uint dwFlags, IntPtr ulCookie);

    [DllImport("kernel32.dll")]
    private static extern void ReleaseActCtx(IntPtr hActCtx);
}
