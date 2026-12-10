using System.Diagnostics.CodeAnalysis;
using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(CamelCaseStringEnumConverter<OpcUaSecurityMode>))]
public enum OpcUaSecurityMode
{
    None = 0,
    Sign = 1,
    SignAndEncrypt = 2
}

[JsonConverter(typeof(CamelCaseStringEnumConverter<OpcUaUserTokenType>))]
public enum OpcUaUserTokenType
{
    Anonymous = 0,
    UserName = 1,
    Certificate = 2
}

[JsonConverter(typeof(CamelCaseStringEnumConverter<ProtocolScanStatus>))]
public enum ProtocolScanStatus
{
    Ok = 0,
    Partial = 1,
    Error = 2,
    Unsupported = 3
}

public sealed record IpScanRequest
{
    public const int MinTimeoutMs = 1000;
    public const int MaxTimeoutMs = 30000;
    public const int DefaultTimeoutMs = 5000;

    public static IReadOnlyList<OpcProtocol> DefaultProtocols { get; } =
        [OpcProtocol.OpcUa, OpcProtocol.OpcDa, OpcProtocol.OpcAe];

    public static int[] CreateDefaultUaPorts() => [4840, 4841, 4843, 49320, 53530];

    private readonly int _timeoutMs = DefaultTimeoutMs;

    public string Host { get; init; } = string.Empty;

    public IReadOnlyList<OpcProtocol> Protocols { get; init; } = DefaultProtocols;

    [SuppressMessage("Performance", "CA1819:Properties should not return arrays", Justification = "JSON DTO contract specifies int[] for UaPorts.")]
    public int[] UaPorts { get; init; } = CreateDefaultUaPorts();

    public int TimeoutMs
    {
        get => _timeoutMs;
        init => _timeoutMs = Math.Clamp(value, MinTimeoutMs, MaxTimeoutMs);
    }

    public ConnectionCredentials? Credentials { get; init; }
}

public sealed record OpcUaEndpointInfo
{
    public string EndpointUrl { get; init; } = string.Empty;

    public OpcUaSecurityMode SecurityMode { get; init; } = OpcUaSecurityMode.None;

    public string SecurityPolicyUri { get; init; } = string.Empty;

    public string SecurityPolicyName { get; init; } = string.Empty;

    public IReadOnlyList<OpcUaUserTokenType> UserTokenTypes { get; init; } = [];

    public int SecurityLevel { get; init; }
}

public sealed record ProtocolScanResult
{
    public OpcProtocol Protocol { get; init; }

    public ProtocolScanStatus Status { get; init; }

    public long DurationMs { get; init; }

    public string? DiagnosticMessage { get; init; }

    public string? ErrorCode { get; init; }
}

public sealed record IpScanResponse
{
    public string Host { get; init; } = string.Empty;

    public DateTimeOffset ScannedAtUtc { get; init; }

    public long DurationMs { get; init; }

    public IReadOnlyList<DiscoveredServerDto> Servers { get; init; } = [];

    public IReadOnlyList<ProtocolScanResult> ProtocolResults { get; init; } = [];
}
