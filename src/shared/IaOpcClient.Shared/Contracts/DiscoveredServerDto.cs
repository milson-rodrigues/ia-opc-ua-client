using System.Diagnostics.CodeAnalysis;

namespace IaOpcClient.Shared.Contracts;

public sealed record DiscoveredServerDto
{
    public string Id { get; init; } = string.Empty;

    public OpcProtocol Protocol { get; init; }

    public string Name { get; init; } = string.Empty;

    public string Host { get; init; } = string.Empty;

    public string EndpointOrProgId { get; init; } = string.Empty;

    public string? Clsid { get; init; }

    public string? ApplicationUri { get; init; }

    [SuppressMessage("Performance", "CA1819:Properties should not return arrays", Justification = "JSON DTO contract specifies string[] for OpcSpecifications.")]
    public string[] OpcSpecifications { get; init; } = [];

    public IReadOnlyList<OpcUaEndpointInfo> Endpoints { get; init; } = [];

    public bool RequiresCredentialsHint { get; init; }

    public string? Description { get; init; }

    public bool Reachable { get; init; } = true;

    public long? LatencyMs { get; init; }

    public string? Diagnostic { get; init; }
}
