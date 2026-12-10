namespace IaOpcClient.Shared.Contracts;

public sealed record DiscoveredServerDto(
    OpcProtocol Protocol,
    string Host,
    string Name,
    string EndpointOrProgId,
    string? Clsid = null,
    string? Description = null,
    bool Reachable = true,
    long? LatencyMs = null,
    string? Diagnostic = null);
