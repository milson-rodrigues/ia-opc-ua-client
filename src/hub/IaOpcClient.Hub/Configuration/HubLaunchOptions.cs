using System.Globalization;
using System.Net;
using System.Net.Sockets;

namespace IaOpcClient.Hub.Configuration;

public sealed class HubLaunchOptions
{
    public const int DefaultPort = 5080;

    public int Port { get; init; } = DefaultPort;
    public bool PortExplicitlySet { get; init; }
    public bool NoBrowser { get; init; }
    public string? DataDirectoryOverride { get; init; }
    public string? WorkerPathOverride { get; init; }

    public static HubLaunchOptions Parse(string[] args, IConfiguration configuration)
    {
        int? cliPort = null;
        var cliNoBrowser = false;
        string? cliDataDir = null;
        string? cliWorkerPath = null;

        for (var i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            if (string.Equals(arg, "--no-browser", StringComparison.OrdinalIgnoreCase))
            {
                cliNoBrowser = true;
            }
            else if (TryReadOptionValue(args, ref i, "--port", out var portRaw))
            {
                if (!int.TryParse(portRaw, NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedPort) ||
                    parsedPort is < 0 or > 65535)
                {
                    throw new ArgumentException($"Invalid --port value '{portRaw}'. Must be between 0 and 65535.");
                }

                cliPort = parsedPort;
            }
            else if (TryReadOptionValue(args, ref i, "--data-dir", out var dataDirRaw))
            {
                cliDataDir = dataDirRaw;
            }
            else if (TryReadOptionValue(args, ref i, "--worker-path", out var workerPathRaw))
            {
                cliWorkerPath = workerPathRaw;
            }
        }

        var configPort = configuration.GetValue<int?>("IaOpc:Port");
        var explicitPort = cliPort ?? configPort;
        if (explicitPort is < 0 or > 65535)
        {
            throw new ArgumentException($"Invalid configured port '{explicitPort}'. Must be between 0 and 65535.");
        }

        var noBrowser = cliNoBrowser || configuration.GetValue<bool>("IaOpc:NoBrowser");
        var dataDir = cliDataDir ?? configuration["IaOpc:DataDirectory"];
        var workerPath = cliWorkerPath ?? configuration["IaOpc:WorkerPath"];

        return new HubLaunchOptions
        {
            Port = explicitPort ?? DefaultPort,
            PortExplicitlySet = explicitPort.HasValue,
            NoBrowser = noBrowser,
            DataDirectoryOverride = dataDir,
            WorkerPathOverride = workerPath
        };
    }

    /// <summary>
    /// Resolves the port to pass directly to Kestrel.
    /// Returns 0 when an ephemeral port is requested or when the default port is occupied,
    /// delegating ephemeral port selection directly to the OS socket bind to avoid TOCTOU races.
    /// </summary>
    public static int ResolveKestrelPort(int preferredPort, bool portExplicitlySet)
    {
        if (portExplicitlySet)
        {
            return preferredPort;
        }

        return IsLoopbackPortAvailable(preferredPort) ? preferredPort : 0;
    }

    private static bool IsLoopbackPortAvailable(int port)
    {
        if (port == 0)
        {
            return true;
        }

        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
    }

    private static bool TryReadOptionValue(string[] args, ref int index, string optionName, out string value)
    {
        var current = args[index];
        var prefix = optionName + "=";
        if (current.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
        {
            value = current[prefix.Length..];
            return true;
        }

        if (string.Equals(current, optionName, StringComparison.OrdinalIgnoreCase))
        {
            if (index + 1 >= args.Length)
            {
                throw new ArgumentException($"Missing value for option '{optionName}'.");
            }

            index++;
            value = args[index];
            return true;
        }

        value = string.Empty;
        return false;
    }
}
