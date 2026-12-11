using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text.RegularExpressions;
using IaOpcClient.Shared.Contracts;

namespace IaOpcClient.Hub.Services;

public sealed record ParsedTargetHost(
    string CleanHost,
    int? ExplicitPort,
    string? ExplicitEndpointUrl);

public static partial class TargetHostParser
{
    private const string OpcTcpScheme = "opc.tcp";
    private const int DefaultOpcUaPort = 4840;
    private const int MaxHostnameLength = 253;
    private const int MaxInputLength = 2048;

    private static readonly char[] ForbiddenChars =
        ['@', '?', '#', '\\', ';', '|', '&', '$', '`', '"', '\'', '<', '>'];

    public static ParsedTargetHost Parse(string? rawInput)
    {
        if (string.IsNullOrWhiteSpace(rawInput))
        {
            throw CreateInvalidHostException("Informe um endereço IP, hostname ou URL opc.tcp:// válido.");
        }

        if (rawInput.Length > MaxInputLength)
        {
            throw CreateInvalidHostException($"Endereço alvo excede o tamanho máximo permitido ({MaxInputLength} caracteres).");
        }

        foreach (var ch in rawInput)
        {
            if (char.IsControl(ch))
            {
                throw CreateInvalidHostException("Endereço alvo contém caracteres de controle inválidos.");
            }
        }

        var trimmed = rawInput.Trim();
        if (trimmed.Length == 0)
        {
            throw CreateInvalidHostException("Informe um endereço IP, hostname ou URL opc.tcp:// válido.");
        }

        foreach (var ch in trimmed)
        {
            if (char.IsWhiteSpace(ch))
            {
                throw CreateInvalidHostException("Endereço alvo não pode conter espaços internos.");
            }

            if (Array.IndexOf(ForbiddenChars, ch) >= 0)
            {
                throw CreateInvalidHostException("Endereço alvo contém caracteres não permitidos (ex.: credenciais na URL, query ou separadores de comando).");
            }
        }

        var schemeDelimiterIndex = trimmed.IndexOf("://", StringComparison.Ordinal);
        if (schemeDelimiterIndex >= 0)
        {
            return ParseOpcTcpUrl(trimmed, schemeDelimiterIndex);
        }

        if (trimmed.Contains('/'))
        {
            throw CreateInvalidHostException("Caminhos de endpoint exigem o esquema 'opc.tcp://'. Para host puro, informe IP, hostname ou host:porta.");
        }

        var (cleanHost, explicitPort) = ParseAuthority(trimmed);
        return new ParsedTargetHost(cleanHost, explicitPort, ExplicitEndpointUrl: null);
    }

    public static int[] MergeExplicitPort(int? explicitPort, int[]? uaPorts)
    {
        var basePorts = uaPorts is { Length: > 0 }
            ? uaPorts
            : IpScanRequest.CreateDefaultUaPorts();

        if (explicitPort is not int port || port is < 1 or > 65535)
        {
            return basePorts;
        }

        var merged = new List<int>(basePorts.Length + 1) { port };
        foreach (var candidate in basePorts)
        {
            if (candidate is >= 1 and <= 65535 && candidate != port && !merged.Contains(candidate))
            {
                merged.Add(candidate);
            }
        }

        return [.. merged];
    }

    private static ParsedTargetHost ParseOpcTcpUrl(string trimmed, int schemeDelimiterIndex)
    {
        var scheme = trimmed[..schemeDelimiterIndex];
        if (!string.Equals(scheme, OpcTcpScheme, StringComparison.OrdinalIgnoreCase))
        {
            throw CreateInvalidHostException(
                $"Esquema '{scheme}://' não é suportado pelo scanner. Utilize apenas 'opc.tcp://', um IP ou hostname.");
        }

        var afterScheme = trimmed[(schemeDelimiterIndex + 3)..];
        if (afterScheme.Length == 0)
        {
            throw CreateInvalidHostException("URL 'opc.tcp://' incompleta: informe o host alvo.");
        }

        var pathStart = afterScheme.IndexOf('/');
        var authority = pathStart >= 0 ? afterScheme[..pathStart] : afterScheme;
        var rawPath = pathStart >= 0 ? afterScheme[pathStart..] : string.Empty;

        if (authority.Length == 0)
        {
            throw CreateInvalidHostException("URL 'opc.tcp://' inválida: host vazio.");
        }

        var (cleanHost, explicitPort) = ParseAuthority(authority);

        string? explicitEndpointUrl = null;
        if (rawPath.Length > 0 && !string.Equals(rawPath, "/", StringComparison.Ordinal))
        {
            ValidateEndpointPath(rawPath);
            var normalizedPath = rawPath.TrimEnd('/');
            var urlPort = explicitPort ?? DefaultOpcUaPort;
            explicitEndpointUrl = $"{OpcTcpScheme}://{FormatHostForUri(cleanHost)}:{urlPort}{normalizedPath}";
        }

        return new ParsedTargetHost(cleanHost, explicitPort, explicitEndpointUrl);
    }

    private static (string CleanHost, int? ExplicitPort) ParseAuthority(string authority)
    {
        if (authority.StartsWith('['))
        {
            var closeBracket = authority.IndexOf(']');
            if (closeBracket <= 1)
            {
                throw CreateInvalidHostException($"Endereço IPv6 inválido: '{authority}'.");
            }

            var ipv6Candidate = authority[1..closeBracket];
            var cleanIpv6 = ValidateIpv6Address(ipv6Candidate);
            var remainder = authority[(closeBracket + 1)..];

            if (remainder.Length == 0)
            {
                return (cleanIpv6, null);
            }

            if (remainder[0] != ':')
            {
                throw CreateInvalidHostException($"Endereço IPv6/porta inválido: '{authority}'.");
            }

            var port = ParsePort(remainder[1..], authority);
            return (cleanIpv6, port);
        }

        if (authority.Contains(']'))
        {
            throw CreateInvalidHostException($"Host/IP inválido: '{authority}'.");
        }

        var firstColon = authority.IndexOf(':');
        if (firstColon < 0)
        {
            var cleanHost = ValidatePlainHost(authority);
            return (cleanHost, null);
        }

        var lastColon = authority.LastIndexOf(':');
        if (firstColon != lastColon)
        {
            // Multiple colons without brackets: only valid if it is a bare IPv6 address.
            var cleanIpv6 = ValidateIpv6Address(authority);
            return (cleanIpv6, null);
        }

        // Single colon: host:port
        var hostPart = authority[..firstColon];
        var portPart = authority[(firstColon + 1)..];

        if (hostPart.Length == 0)
        {
            throw CreateInvalidHostException($"Host vazio em '{authority}'.");
        }

        var validatedHost = ValidatePlainHost(hostPart);
        var parsedPort = ParsePort(portPart, authority);
        return (validatedHost, parsedPort);
    }

    private static string ValidateIpv6Address(string candidate)
    {
        if (candidate.Contains('%'))
        {
            throw CreateInvalidHostException($"Endereço IPv6 com identificador de zona não é permitido: '{candidate}'.");
        }

        if (!IPAddress.TryParse(candidate, out var ip) || ip.AddressFamily != AddressFamily.InterNetworkV6)
        {
            throw CreateInvalidHostException($"Endereço IPv6 inválido: '{candidate}'.");
        }

        return candidate;
    }

    private static string ValidatePlainHost(string candidate)
    {
        if (candidate.Length == 0)
        {
            throw CreateInvalidHostException("Host alvo vazio.");
        }

        if (candidate.Length > MaxHostnameLength)
        {
            throw CreateInvalidHostException($"Hostname excede o tamanho máximo permitido ({MaxHostnameLength} caracteres).");
        }

        if (IPAddress.TryParse(candidate, out var ip) && ip.AddressFamily == AddressFamily.InterNetwork)
        {
            return candidate;
        }

        if (SafeHostnameRegex().IsMatch(candidate))
        {
            return candidate;
        }

        throw CreateInvalidHostException($"Host/IP inválido: '{candidate}'. Informe um IPv4, IPv6, hostname ou URL opc.tcp:// válido.");
    }

    private static int ParsePort(string portPart, string originalAuthority)
    {
        if (portPart.Length == 0 || portPart.Length > 5)
        {
            throw CreateInvalidHostException($"Porta inválida em '{originalAuthority}'. Informe um número inteiro entre 1 e 65535.");
        }

        foreach (var ch in portPart)
        {
            if (ch is < '0' or > '9')
            {
                throw CreateInvalidHostException($"Porta não numérica em '{originalAuthority}'. Informe um número inteiro entre 1 e 65535.");
            }
        }

        if (!int.TryParse(portPart, NumberStyles.None, CultureInfo.InvariantCulture, out var port) ||
            port is < 1 or > 65535)
        {
            throw CreateInvalidHostException($"Porta fora do intervalo permitido (1..65535) em '{originalAuthority}'.");
        }

        return port;
    }

    private static void ValidateEndpointPath(string rawPath)
    {
        if (rawPath.Contains("..", StringComparison.Ordinal) || !SafeEndpointPathRegex().IsMatch(rawPath))
        {
            throw CreateInvalidHostException($"Caminho de endpoint OPC UA inválido: '{rawPath}'.");
        }
    }

    private static string FormatHostForUri(string cleanHost) =>
        cleanHost.Contains(':') && !cleanHost.StartsWith('[')
            ? $"[{cleanHost}]"
            : cleanHost;

    private static OpcOperationException CreateInvalidHostException(string message) =>
        new("invalid_host", message, StatusCodes.Status400BadRequest);

    [GeneratedRegex("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$", RegexOptions.CultureInvariant)]
    private static partial Regex SafeHostnameRegex();

    [GeneratedRegex("^(/[A-Za-z0-9._~:%+-]+)+/?$", RegexOptions.CultureInvariant)]
    private static partial Regex SafeEndpointPathRegex();
}
