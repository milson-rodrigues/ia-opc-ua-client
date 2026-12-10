using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(CamelCaseStringEnumConverter<OpcAuthMode>))]
public enum OpcAuthMode
{
    Anonymous = 0,
    UserName = 1,
    Certificate = 2,
    WindowsDefault = 3,
    WindowsCredentials = 4
}

[JsonConverter(typeof(CamelCaseStringEnumConverter<ServerSessionState>))]
public enum ServerSessionState
{
    Connecting = 0,
    Connected = 1,
    Reconnecting = 2,
    Disconnected = 3,
    Faulted = 4
}

public sealed record ServerConnectionRequest
{
    public string? DisplayName { get; init; }

    public OpcProtocol Protocol { get; init; }

    public string Host { get; init; } = string.Empty;

    public string EndpointOrProgId { get; init; } = string.Empty;

    public string? Clsid { get; init; }

    public OpcUaSecurityMode? SecurityMode { get; init; }

    public string? SecurityPolicy { get; init; }

    public OpcAuthMode AuthMode { get; init; } = OpcAuthMode.Anonymous;

    public ConnectionCredentials? Credentials { get; init; }

    public bool AutoAcceptUntrustedCertificate { get; init; }

    public bool DaUseAsync { get; init; }
}

public sealed record ServerSessionDto
{
    public string SessionId { get; init; } = string.Empty;

    public string DisplayName { get; init; } = string.Empty;

    public OpcProtocol Protocol { get; init; }

    public string Host { get; init; } = string.Empty;

    public string EndpointOrProgId { get; init; } = string.Empty;

    public ServerSessionState State { get; init; } = ServerSessionState.Disconnected;

    public DateTimeOffset? ConnectedAtUtc { get; init; }

    public string? LastError { get; init; }

    public string? DiagnosticHint { get; init; }

    public string SecuritySummary { get; init; } = string.Empty;
}
