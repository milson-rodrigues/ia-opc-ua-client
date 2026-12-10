using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using IaOpcClient.Shared.Contracts;

namespace IaOpcClient.WorkerClassic.Com;

internal sealed record DcomProcessSecurityStatus(
    bool ComInitialized,
    bool SecurityInitialized,
    string AuthnLevel,
    string ImpersonationLevel,
    string Diagnostic);

internal sealed class CoAuthIdentityHandle : IDisposable
{
    private const uint SecWinntAuthIdentityUnicode = 0x2;

    private IntPtr _userPtr;
    private IntPtr _domainPtr;
    private IntPtr _passwordPtr;
    private IntPtr _structPtr;
    private int _disposed;

    public CoAuthIdentityHandle(ConnectionCredentials credentials)
    {
        ArgumentNullException.ThrowIfNull(credentials);

        var (domain, user) = SplitDomainAndUser(credentials.Domain, credentials.Username);
        var password = credentials.Password ?? string.Empty;

        try
        {
            _userPtr = string.IsNullOrEmpty(user) ? IntPtr.Zero : Marshal.StringToCoTaskMemUni(user);
            _domainPtr = string.IsNullOrEmpty(domain) ? IntPtr.Zero : Marshal.StringToCoTaskMemUni(domain);
            _passwordPtr = string.IsNullOrEmpty(password) ? IntPtr.Zero : Marshal.StringToCoTaskMemUni(password);

            var identity = new COAUTHIDENTITY
            {
                User = _userPtr,
                UserLength = (uint)user.Length,
                Domain = _domainPtr,
                DomainLength = (uint)domain.Length,
                Password = _passwordPtr,
                PasswordLength = (uint)password.Length,
                Flags = SecWinntAuthIdentityUnicode
            };

            _structPtr = Marshal.AllocCoTaskMem(Marshal.SizeOf<COAUTHIDENTITY>());
            Marshal.StructureToPtr(identity, _structPtr, fDeleteOld: false);
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public IntPtr Pointer
    {
        get
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed) != 0, this);
            return _structPtr;
        }
    }

    public static CoAuthIdentityHandle? TryCreate(ConnectionCredentials? credentials)
    {
        if (credentials is null || credentials.IsAnonymous)
        {
            return null;
        }

        return new CoAuthIdentityHandle(credentials);
    }

    public static (string Domain, string User) SplitDomainAndUser(string? explicitDomain, string? rawUsername)
    {
        var user = (rawUsername ?? string.Empty).Trim();
        var domain = (explicitDomain ?? string.Empty).Trim();

        if (string.IsNullOrEmpty(domain))
        {
            var slashIndex = user.IndexOf('\\', StringComparison.Ordinal);
            if (slashIndex > 0 && slashIndex < user.Length - 1)
            {
                domain = user[..slashIndex].Trim();
                user = user[(slashIndex + 1)..].Trim();
            }
        }

        return (domain, user);
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0)
        {
            return;
        }

        var structPtr = Interlocked.Exchange(ref _structPtr, IntPtr.Zero);
        if (structPtr != IntPtr.Zero)
        {
            Marshal.FreeCoTaskMem(structPtr);
        }

        var passwordPtr = Interlocked.Exchange(ref _passwordPtr, IntPtr.Zero);
        if (passwordPtr != IntPtr.Zero)
        {
            Marshal.ZeroFreeCoTaskMemUnicode(passwordPtr);
        }

        var userPtr = Interlocked.Exchange(ref _userPtr, IntPtr.Zero);
        if (userPtr != IntPtr.Zero)
        {
            Marshal.FreeCoTaskMem(userPtr);
        }

        var domainPtr = Interlocked.Exchange(ref _domainPtr, IntPtr.Zero);
        if (domainPtr != IntPtr.Zero)
        {
            Marshal.FreeCoTaskMem(domainPtr);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct COAUTHIDENTITY
    {
        public IntPtr User;
        public uint UserLength;
        public IntPtr Domain;
        public uint DomainLength;
        public IntPtr Password;
        public uint PasswordLength;
        public uint Flags;
    }
}

internal static class DcomInterop
{
    private const uint CoInitMultithreaded = 0x0;

    private const uint RpcCAuthnWinnt = 10;
    private const uint RpcCAuthnDefault = 0xFFFFFFFF;
    private const uint RpcCAuthzNone = 0;
    private const uint RpcCAuthzDefault = 0xFFFFFFFF;
    private const uint RpcCAuthnLevelPktIntegrity = 5; // Required post-KB5004442
    private const uint RpcCImpLevelImpersonate = 3;
    private const uint EoacNone = 0;

    private const uint ClsCtxInprocServer = 0x1;
    private const uint ClsCtxLocalServer = 0x4;
    private const uint ClsCtxRemoteServer = 0x10;
    private const uint ClsCtxServer = ClsCtxInprocServer | ClsCtxLocalServer;

    private static readonly IntPtr ColeDefaultPrincipal = new(-1);
    private static readonly IntPtr ColeDefaultAuthInfo = new(-1);

    private const long MaxWindowsFileTime = 2650467743999999999L;

    public static DcomProcessSecurityStatus InitializeProcessSecurity()
    {
        var initHr = CoInitializeEx(IntPtr.Zero, CoInitMultithreaded);
        var comInitialized = initHr >= 0 || initHr == DcomDiagnostics.RPC_E_CHANGED_MODE;

        var secHr = CoInitializeSecurity(
            IntPtr.Zero,
            -1,
            IntPtr.Zero,
            IntPtr.Zero,
            RpcCAuthnLevelPktIntegrity,
            RpcCImpLevelImpersonate,
            IntPtr.Zero,
            EoacNone,
            IntPtr.Zero);

        if (secHr >= 0)
        {
            return new DcomProcessSecurityStatus(
                ComInitialized: comInitialized,
                SecurityInitialized: true,
                AuthnLevel: "RPC_C_AUTHN_LEVEL_PKT_INTEGRITY",
                ImpersonationLevel: "RPC_C_IMP_LEVEL_IMPERSONATE",
                Diagnostic: "COM MTA e CoInitializeSecurity configurados com Packet Integrity (compatível pós-KB5004442).");
        }

        if (secHr == DcomDiagnostics.RPC_E_TOO_LATE)
        {
            return new DcomProcessSecurityStatus(
                ComInitialized: comInitialized,
                SecurityInitialized: true,
                AuthnLevel: "RPC_C_AUTHN_LEVEL_PKT_INTEGRITY (per-proxy)",
                ImpersonationLevel: "RPC_C_IMP_LEVEL_IMPERSONATE (per-proxy)",
                Diagnostic: "CoInitializeSecurity já havia sido inicializado pelo runtime (.NET); Packet Integrity será aplicado por proxy via CoSetProxyBlanket.");
        }

        return new DcomProcessSecurityStatus(
            ComInitialized: comInitialized,
            SecurityInitialized: false,
            AuthnLevel: "RPC_C_AUTHN_LEVEL_PKT_INTEGRITY (per-proxy)",
            ImpersonationLevel: "RPC_C_IMP_LEVEL_IMPERSONATE (per-proxy)",
            Diagnostic: $"CoInitializeSecurity retornou {DcomDiagnostics.FormatHResult(secHr)}; Packet Integrity será aplicado por proxy via CoSetProxyBlanket.");
    }

    public static bool IsLocalHost(string? host)
    {
        if (string.IsNullOrWhiteSpace(host))
        {
            return true;
        }

        var normalized = host.Trim();
        return normalized.Equals("localhost", StringComparison.OrdinalIgnoreCase)
               || normalized.Equals("127.0.0.1", StringComparison.Ordinal)
               || normalized.Equals("::1", StringComparison.Ordinal)
               || normalized.Equals(".", StringComparison.Ordinal)
               || normalized.Equals(Environment.MachineName, StringComparison.OrdinalIgnoreCase);
    }

    public static string NormalizeHost(string? host)
    {
        return string.IsNullOrWhiteSpace(host) ? "127.0.0.1" : host.Trim();
    }

    public static object CreateRemoteInstance(
        Guid clsid,
        string? host,
        ConnectionCredentials? credentials,
        RegFreeComActivator regFreeActivator,
        Guid? requestedIid = null,
        CoAuthIdentityHandle? existingAuthIdentity = null)
    {
        ArgumentNullException.ThrowIfNull(regFreeActivator);

        using var actCtxScope = regFreeActivator.EnterScope();

        var isLocal = IsLocalHost(host);
        var iid = requestedIid ?? OpcGuids.IidIUnknown;

        CoAuthIdentityHandle? ownedAuthIdentity = null;
        var authIdentity = existingAuthIdentity;
        if (authIdentity is null && credentials is not null && !credentials.IsAnonymous)
        {
            ownedAuthIdentity = new CoAuthIdentityHandle(credentials);
            authIdentity = ownedAuthIdentity;
        }

        var iidPtr = IntPtr.Zero;
        var serverNamePtr = IntPtr.Zero;
        var authInfoPtr = IntPtr.Zero;
        var serverInfoPtr = IntPtr.Zero;

        try
        {
            iidPtr = Marshal.AllocCoTaskMem(Marshal.SizeOf<Guid>());
            Marshal.StructureToPtr(iid, iidPtr, fDeleteOld: false);

            var dwClsCtx = isLocal ? ClsCtxServer : ClsCtxRemoteServer;

            if (!isLocal)
            {
                var authInfo = new COAUTHINFO
                {
                    dwAuthnSvc = authIdentity is not null ? RpcCAuthnWinnt : RpcCAuthnDefault,
                    dwAuthzSvc = authIdentity is not null ? RpcCAuthzNone : RpcCAuthzDefault,
                    pwszServerPrincName = IntPtr.Zero,
                    dwAuthnLevel = RpcCAuthnLevelPktIntegrity,
                    dwImpersonationLevel = RpcCImpLevelImpersonate,
                    pAuthIdentityData = authIdentity?.Pointer ?? IntPtr.Zero,
                    dwCapabilities = EoacNone
                };

                authInfoPtr = Marshal.AllocCoTaskMem(Marshal.SizeOf<COAUTHINFO>());
                Marshal.StructureToPtr(authInfo, authInfoPtr, fDeleteOld: false);

                serverNamePtr = Marshal.StringToCoTaskMemUni(host!.Trim());
                var serverInfo = new COSERVERINFO
                {
                    dwReserved1 = 0,
                    pwszName = serverNamePtr,
                    pAuthInfo = authInfoPtr,
                    dwReserved2 = 0
                };

                serverInfoPtr = Marshal.AllocCoTaskMem(Marshal.SizeOf<COSERVERINFO>());
                Marshal.StructureToPtr(serverInfo, serverInfoPtr, fDeleteOld: false);
            }

            var mqi = new MULTI_QI
            {
                pIID = iidPtr,
                pItf = IntPtr.Zero,
                hr = 0
            };

            var hr = CoCreateInstanceEx(
                ref clsid,
                IntPtr.Zero,
                dwClsCtx,
                serverInfoPtr,
                1,
                ref mqi);

            if (hr < 0)
            {
                if (mqi.pItf != IntPtr.Zero)
                {
                    Marshal.Release(mqi.pItf);
                }

                Marshal.ThrowExceptionForHR(hr);
            }

            if (mqi.hr < 0)
            {
                if (mqi.pItf != IntPtr.Zero)
                {
                    Marshal.Release(mqi.pItf);
                }

                Marshal.ThrowExceptionForHR(mqi.hr);
            }

            if (mqi.pItf == IntPtr.Zero)
            {
                throw new OpcComException("CoCreateInstanceEx retornou ponteiro COM nulo.", DcomDiagnostics.E_NOINTERFACE);
            }

            object instance;
            try
            {
                // Apply blanket on the raw interface pointer BEFORE wrapping into RCW so immediate QI calls use it.
                ApplyProxyBlanketRaw(mqi.pItf, authIdentity);
                instance = Marshal.GetObjectForIUnknown(mqi.pItf);
            }
            finally
            {
                Marshal.Release(mqi.pItf);
            }

            ApplyProxyBlanket(instance, credentials, authIdentity);
            if (iid != OpcGuids.IidIUnknown)
            {
                ApplyProxyBlanketForInterface(instance, iid, credentials, authIdentity);
            }

            return instance;
        }
        finally
        {
            if (serverInfoPtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(serverInfoPtr);
            }

            if (serverNamePtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(serverNamePtr);
            }

            if (authInfoPtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(authInfoPtr);
            }

            if (iidPtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(iidPtr);
            }

            ownedAuthIdentity?.Dispose();
        }
    }

    public static void ApplyProxyBlanket(
        object comObject,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? existingAuthIdentity = null)
    {
        ArgumentNullException.ThrowIfNull(comObject);
        if (!Marshal.IsComObject(comObject))
        {
            return;
        }

        CoAuthIdentityHandle? ownedAuthIdentity = null;
        var authIdentity = existingAuthIdentity;
        if (authIdentity is null && credentials is not null && !credentials.IsAnonymous)
        {
            ownedAuthIdentity = new CoAuthIdentityHandle(credentials);
            authIdentity = ownedAuthIdentity;
        }

        var unk = IntPtr.Zero;
        try
        {
            unk = Marshal.GetIUnknownForObject(comObject);
            ApplyProxyBlanketRaw(unk, authIdentity);
        }
        finally
        {
            if (unk != IntPtr.Zero)
            {
                Marshal.Release(unk);
            }

            ownedAuthIdentity?.Dispose();
        }
    }

    public static void ApplyProxyBlanketForInterface(
        object comObject,
        Guid interfaceIid,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? existingAuthIdentity = null)
    {
        ArgumentNullException.ThrowIfNull(comObject);
        if (!Marshal.IsComObject(comObject))
        {
            return;
        }

        CoAuthIdentityHandle? ownedAuthIdentity = null;
        var authIdentity = existingAuthIdentity;
        if (authIdentity is null && credentials is not null && !credentials.IsAnonymous)
        {
            ownedAuthIdentity = new CoAuthIdentityHandle(credentials);
            authIdentity = ownedAuthIdentity;
        }

        var unk = IntPtr.Zero;
        var itfPtr = IntPtr.Zero;
        try
        {
            unk = Marshal.GetIUnknownForObject(comObject);
            ApplyProxyBlanketRaw(unk, authIdentity);

            var qiHr = Marshal.QueryInterface(unk, in interfaceIid, out itfPtr);
            if (qiHr >= 0 && itfPtr != IntPtr.Zero)
            {
                ApplyProxyBlanketRaw(itfPtr, authIdentity);
            }
        }
        finally
        {
            if (itfPtr != IntPtr.Zero)
            {
                Marshal.Release(itfPtr);
            }

            if (unk != IntPtr.Zero)
            {
                Marshal.Release(unk);
            }

            ownedAuthIdentity?.Dispose();
        }
    }

    public static TInterface QueryInterfaceWithBlanket<TInterface>(
        object comObject,
        Guid interfaceIid,
        ConnectionCredentials? credentials,
        CoAuthIdentityHandle? existingAuthIdentity = null)
        where TInterface : class
    {
        ApplyProxyBlanketForInterface(comObject, interfaceIid, credentials, existingAuthIdentity);

        if (comObject is TInterface typed)
        {
            return typed;
        }

        throw new OpcComException(
            $"Objeto COM não implementa a interface {typeof(TInterface).Name} ({interfaceIid:B}).",
            DcomDiagnostics.E_NOINTERFACE);
    }

    public static bool TryResolveLocalClsidFromProgId(string progId, out Guid clsid)
    {
        clsid = Guid.Empty;
        if (string.IsNullOrWhiteSpace(progId))
        {
            return false;
        }

        var hr = CLSIDFromProgID(progId.Trim(), out clsid);
        return hr >= 0 && clsid != Guid.Empty;
    }

    public static void SafeReleaseComObject(object? obj)
    {
        if (obj is null)
        {
            return;
        }

        try
        {
            if (Marshal.IsComObject(obj))
            {
                Marshal.FinalReleaseComObject(obj);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidComObjectException or ArgumentException)
        {
            // Ignore teardown errors when releasing COM wrappers.
        }
    }

    public static void ClearVariant(IntPtr variantPtr)
    {
        if (variantPtr != IntPtr.Zero)
        {
            _ = VariantClear(variantPtr);
        }
    }

    public static DateTimeOffset? FileTimeToDateTimeOffset(FILETIME ft)
    {
        var raw = ((long)ft.dwHighDateTime << 32) | (uint)ft.dwLowDateTime;
        if (raw <= 0 || raw > MaxWindowsFileTime)
        {
            return null;
        }

        return DateTimeOffset.FromFileTime(raw).ToUniversalTime();
    }

    private static void ApplyProxyBlanketRaw(IntPtr interfacePointer, CoAuthIdentityHandle? authIdentity)
    {
        if (interfacePointer == IntPtr.Zero)
        {
            return;
        }

        int hr;
        if (authIdentity is not null)
        {
            hr = CoSetProxyBlanket(
                interfacePointer,
                RpcCAuthnWinnt,
                RpcCAuthzNone,
                IntPtr.Zero,
                RpcCAuthnLevelPktIntegrity,
                RpcCImpLevelImpersonate,
                authIdentity.Pointer,
                EoacNone);
        }
        else
        {
            hr = CoSetProxyBlanket(
                interfacePointer,
                RpcCAuthnDefault,
                RpcCAuthzDefault,
                ColeDefaultPrincipal,
                RpcCAuthnLevelPktIntegrity,
                RpcCImpLevelImpersonate,
                ColeDefaultAuthInfo,
                EoacNone);
        }

        // E_NOINTERFACE is expected for in-process COM objects (no RPC proxy exists).
        if (hr < 0 && hr != DcomDiagnostics.E_NOINTERFACE)
        {
            // Retry with explicit NTLM if default SSP negotiation was rejected on local/workgroup proxy.
            if (authIdentity is null)
            {
                var retryHr = CoSetProxyBlanket(
                    interfacePointer,
                    RpcCAuthnWinnt,
                    RpcCAuthzNone,
                    IntPtr.Zero,
                    RpcCAuthnLevelPktIntegrity,
                    RpcCImpLevelImpersonate,
                    IntPtr.Zero,
                    EoacNone);

                if (retryHr >= 0 || retryHr == DcomDiagnostics.E_NOINTERFACE)
                {
                    return;
                }
            }
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct COAUTHINFO
    {
        public uint dwAuthnSvc;
        public uint dwAuthzSvc;
        public IntPtr pwszServerPrincName;
        public uint dwAuthnLevel;
        public uint dwImpersonationLevel;
        public IntPtr pAuthIdentityData;
        public uint dwCapabilities;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct COSERVERINFO
    {
        public uint dwReserved1;
        public IntPtr pwszName;
        public IntPtr pAuthInfo;
        public uint dwReserved2;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MULTI_QI
    {
        public IntPtr pIID;
        public IntPtr pItf;
        public int hr;
    }

    [DllImport("ole32.dll")]
    private static extern int CoInitializeEx(IntPtr pvReserved, uint dwCoInit);

    [DllImport("ole32.dll")]
    private static extern int CoInitializeSecurity(
        IntPtr pSecDesc,
        int cAuthSvc,
        IntPtr asAuthSvc,
        IntPtr pReserved1,
        uint dwAuthnLevel,
        uint dwImpLevel,
        IntPtr pAuthList,
        uint dwCapabilities,
        IntPtr pReserved3);

    [DllImport("ole32.dll")]
    private static extern int CoCreateInstanceEx(
        ref Guid rclsid,
        IntPtr pUnkOuter,
        uint dwClsCtx,
        IntPtr pServerInfo,
        uint dwCount,
        ref MULTI_QI pResults);

    [DllImport("ole32.dll")]
    private static extern int CoSetProxyBlanket(
        IntPtr pProxy,
        uint dwAuthnSvc,
        uint dwAuthzSvc,
        IntPtr pServerPrincName,
        uint dwAuthnLevel,
        uint dwImpLevel,
        IntPtr pAuthInfo,
        uint dwCapabilities);

    [DllImport("ole32.dll", CharSet = CharSet.Unicode)]
    private static extern int CLSIDFromProgID([MarshalAs(UnmanagedType.LPWStr)] string lpszProgID, out Guid lpclsid);

    [DllImport("oleaut32.dll")]
    private static extern int VariantClear(IntPtr pvarg);
}
