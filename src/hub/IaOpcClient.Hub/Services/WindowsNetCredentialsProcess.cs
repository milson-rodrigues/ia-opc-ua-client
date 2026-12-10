using System.ComponentModel;
using System.Diagnostics;
using System.Diagnostics.CodeAnalysis;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using IaOpcClient.Shared.Contracts;
using Microsoft.Win32.SafeHandles;

namespace IaOpcClient.Hub.Services;

[SupportedOSPlatform("windows")]
internal sealed class WindowsNetCredentialsProcess : IDisposable
{
    private const uint LogonNetCredentialsOnly = 0x00000002;
    private const uint CreateNoWindow = 0x08000000;
    private const uint CreateUnicodeEnvironment = 0x00000400;
    private const uint StartfUseStdHandles = 0x00000100;
    private const uint HandleFlagInherit = 0x00000001;
    private const uint StillActive = 259;

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false);

    private readonly SafeProcessHandle _processHandle;
    private readonly Process? _managedProcess;
    private readonly CancellationTokenSource _stderrCts = new();
    private bool _disposed;

    private WindowsNetCredentialsProcess(
        int processId,
        SafeProcessHandle processHandle,
        Process? managedProcess,
        StreamWriter standardInput,
        StreamReader standardOutput,
        StreamReader standardError,
        Action<string>? onStderrLine)
    {
        ProcessId = processId;
        _processHandle = processHandle;
        _managedProcess = managedProcess;
        StandardInput = standardInput;
        StandardOutput = standardOutput;
        StandardError = standardError;

        _ = Task.Run(() => DrainStderrAsync(standardError, onStderrLine, _stderrCts.Token));
    }

    public int ProcessId { get; }
    public StreamWriter StandardInput { get; }
    public StreamReader StandardOutput { get; }
    public StreamReader StandardError { get; }

    public bool HasExited
    {
        get
        {
            if (_disposed || _processHandle.IsInvalid || _processHandle.IsClosed)
            {
                return true;
            }

            if (GetExitCodeProcess(_processHandle, out var exitCode))
            {
                return exitCode != StillActive;
            }

            return true;
        }
    }

    public static bool TryStart(
        string executablePath,
        string workingDirectory,
        ConnectionCredentials credentials,
        Action<string>? onStderrLine,
        out WindowsNetCredentialsProcess? process,
        out int win32Error,
        out string? errorMessage)
    {
        process = null;
        win32Error = 0;
        errorMessage = null;

        SafeFileHandle? childStdinRead = null;
        SafeFileHandle? parentStdinWrite = null;
        SafeFileHandle? parentStdoutRead = null;
        SafeFileHandle? childStdoutWrite = null;
        SafeFileHandle? parentStderrRead = null;
        SafeFileHandle? childStderrWrite = null;
        SafeProcessHandle? safeProcessHandle = null;
        Process? managedProcess = null;
        StreamWriter? stdinWriter = null;
        StreamReader? stdoutReader = null;
        StreamReader? stderrReader = null;

        var sa = new SecurityAttributes
        {
            nLength = Marshal.SizeOf<SecurityAttributes>(),
            bInheritHandle = true,
            lpSecurityDescriptor = IntPtr.Zero
        };

        try
        {
            if (!CreatePipe(out childStdinRead, out parentStdinWrite, ref sa, 0) ||
                !SetHandleInformation(parentStdinWrite, HandleFlagInherit, 0) ||
                !CreatePipe(out parentStdoutRead, out childStdoutWrite, ref sa, 0) ||
                !SetHandleInformation(parentStdoutRead, HandleFlagInherit, 0) ||
                !CreatePipe(out parentStderrRead, out childStderrWrite, ref sa, 0) ||
                !SetHandleInformation(parentStderrRead, HandleFlagInherit, 0))
            {
                win32Error = Marshal.GetLastWin32Error();
                errorMessage = new Win32Exception(win32Error).Message;
                return false;
            }

            var startupInfo = new StartupInfo
            {
                cb = Marshal.SizeOf<StartupInfo>(),
                dwFlags = StartfUseStdHandles,
                hStdInput = childStdinRead.DangerousGetHandle(),
                hStdOutput = childStdoutWrite.DangerousGetHandle(),
                hStdError = childStderrWrite.DangerousGetHandle()
            };

            var domain = string.IsNullOrWhiteSpace(credentials.Domain) ? "." : credentials.Domain.Trim();
            var username = credentials.Username?.Trim() ?? string.Empty;
            var password = credentials.Password ?? string.Empty;

            // Win32 CreateProcessWithLogonW may modify lpCommandLine in-place ([in, out] LPWSTR).
            var commandLine = new StringBuilder($"\"{executablePath}\"");

            var created = CreateProcessWithLogonW(
                lpUsername: username,
                lpDomain: domain,
                lpPassword: password,
                dwLogonFlags: LogonNetCredentialsOnly,
                lpApplicationName: executablePath,
                lpCommandLine: commandLine,
                dwCreationFlags: CreateNoWindow | CreateUnicodeEnvironment,
                lpEnvironment: IntPtr.Zero,
                lpCurrentDirectory: workingDirectory,
                ref startupInfo,
                out var processInfo);

            if (!created)
            {
                win32Error = Marshal.GetLastWin32Error();
                errorMessage = new Win32Exception(win32Error).Message;
                return false;
            }

            // Close thread handle immediately; keep process handle in SafeProcessHandle
            if (processInfo.hThread != IntPtr.Zero)
            {
                CloseHandle(processInfo.hThread);
            }

            safeProcessHandle = new SafeProcessHandle(processInfo.hProcess, ownsHandle: true);

            // Close child ends of the pipes in parent process
            childStdinRead.Dispose();
            childStdinRead = null;
            childStdoutWrite.Dispose();
            childStdoutWrite = null;
            childStderrWrite.Dispose();
            childStderrWrite = null;

            try
            {
                managedProcess = Process.GetProcessById((int)processInfo.dwProcessId);
            }
            catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
            {
                // Fallback to SafeProcessHandle if managed lookup races with fast exit.
            }

            stdinWriter = new StreamWriter(
                new FileStream(parentStdinWrite, FileAccess.Write, bufferSize: 4096, isAsync: false),
                Utf8NoBom)
            {
                AutoFlush = false
            };
            parentStdinWrite = null;

            stdoutReader = new StreamReader(
                new FileStream(parentStdoutRead, FileAccess.Read, bufferSize: 4096, isAsync: false),
                Utf8NoBom,
                detectEncodingFromByteOrderMarks: false);
            parentStdoutRead = null;

            stderrReader = new StreamReader(
                new FileStream(parentStderrRead, FileAccess.Read, bufferSize: 4096, isAsync: false),
                Utf8NoBom,
                detectEncodingFromByteOrderMarks: false);
            parentStderrRead = null;

            process = new WindowsNetCredentialsProcess(
                (int)processInfo.dwProcessId,
                safeProcessHandle,
                managedProcess,
                stdinWriter,
                stdoutReader,
                stderrReader,
                onStderrLine);

            // Ownership transferred to WindowsNetCredentialsProcess
            safeProcessHandle = null;
            managedProcess = null;
            stdinWriter = null;
            stdoutReader = null;
            stderrReader = null;

            return true;
        }
        finally
        {
            if (process is null)
            {
                if (managedProcess is not null)
                {
                    try
                    {
                        if (!managedProcess.HasExited)
                        {
                            managedProcess.Kill(entireProcessTree: true);
                        }
                    }
                    catch (Exception ex) when (ex is InvalidOperationException or Win32Exception or NotSupportedException)
                    {
                        // Best-effort cleanup before handle termination fallback.
                    }
                }

                if (safeProcessHandle is { IsInvalid: false, IsClosed: false })
                {
                    try
                    {
                        _ = TerminateProcess(safeProcessHandle, 1);
                    }
                    catch (ObjectDisposedException)
                    {
                        // Already closed.
                    }
                }
            }

            SafeDispose(stdinWriter);
            SafeDispose(stdoutReader);
            SafeDispose(stderrReader);
            SafeDispose(managedProcess);
            SafeDispose(safeProcessHandle);
            childStdinRead?.Dispose();
            parentStdinWrite?.Dispose();
            parentStdoutRead?.Dispose();
            childStdoutWrite?.Dispose();
            parentStderrRead?.Dispose();
            childStderrWrite?.Dispose();
        }
    }

    public async Task WaitForExitAsync(CancellationToken cancellationToken)
    {
        if (HasExited)
        {
            return;
        }

        if (_managedProcess is not null)
        {
            await _managedProcess.WaitForExitAsync(cancellationToken);
            return;
        }

        while (!HasExited && !cancellationToken.IsCancellationRequested)
        {
            await Task.Delay(50, cancellationToken);
        }
    }

    public void Kill()
    {
        if (HasExited)
        {
            return;
        }

        try
        {
            if (_managedProcess is not null)
            {
                _managedProcess.Kill(entireProcessTree: true);
                _managedProcess.WaitForExit(3000);
                return;
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or Win32Exception or NotSupportedException)
        {
            // Fallback to TerminateProcess below.
        }

        try
        {
            TerminateProcess(_processHandle, 1);
            _ = WaitForSingleObject(_processHandle, 3000);
        }
        catch (ObjectDisposedException)
        {
            // Already closed.
        }
    }

    public void Dispose()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _stderrCts.Cancel();

        SafeDispose(StandardInput);
        SafeDispose(StandardOutput);
        SafeDispose(StandardError);
        SafeDispose(_managedProcess);
        SafeDispose(_processHandle);
        _stderrCts.Dispose();
    }

    private static async Task DrainStderrAsync(
        StreamReader reader,
        Action<string>? onStderrLine,
        CancellationToken cancellationToken)
    {
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                var line = await reader.ReadLineAsync(cancellationToken);
                if (line is null)
                {
                    break;
                }

                if (!string.IsNullOrWhiteSpace(line))
                {
                    onStderrLine?.Invoke(line);
                }
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or IOException or ObjectDisposedException)
        {
            // Stream closed during shutdown.
        }
    }

    private static void SafeDispose(IDisposable? disposable)
    {
        try
        {
            disposable?.Dispose();
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException or InvalidOperationException)
        {
            // Best-effort cleanup.
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        public int nLength;
        public IntPtr lpSecurityDescriptor;
        [MarshalAs(UnmanagedType.Bool)]
        public bool bInheritHandle;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        public int cb;
        public string? lpReserved;
        public string? lpDesktop;
        public string? lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public uint dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInformation
    {
        public IntPtr hProcess;
        public IntPtr hThread;
        public uint dwProcessId;
        public uint dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreatePipe(
        out SafeFileHandle hReadPipe,
        out SafeFileHandle hWritePipe,
        ref SecurityAttributes lpPipeAttributes,
        uint nSize);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetHandleInformation(
        SafeFileHandle hObject,
        uint dwMask,
        uint dwFlags);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr hObject);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetExitCodeProcess(SafeProcessHandle hProcess, out uint lpExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool TerminateProcess(SafeProcessHandle hProcess, uint uExitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(SafeProcessHandle hHandle, uint dwMilliseconds);

    [SuppressMessage(
        "Performance",
        "CA1838:Avoid 'StringBuilder' parameters for P/Invokes",
        Justification = "Win32 CreateProcessWithLogonW requires a mutable [in, out] LPWSTR lpCommandLine buffer.")]
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateProcessWithLogonW(
        string lpUsername,
        string lpDomain,
        string lpPassword,
        uint dwLogonFlags,
        string? lpApplicationName,
        StringBuilder? lpCommandLine,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string? lpCurrentDirectory,
        ref StartupInfo lpStartupInfo,
        out ProcessInformation lpProcessInformation);
}
