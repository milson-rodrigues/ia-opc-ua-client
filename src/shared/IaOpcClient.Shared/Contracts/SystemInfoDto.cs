namespace IaOpcClient.Shared.Contracts;

public sealed record ProtocolCapabilityDto(
    bool Supported,
    string? Reason = null);

public sealed record ProtocolCapabilitiesDto(
    ProtocolCapabilityDto OpcUa,
    ProtocolCapabilityDto OpcDa,
    ProtocolCapabilityDto OpcAe);

public sealed record WorkerStatusDto(
    bool Available,
    string Status);

public sealed record SystemInfoDto(
    string AppName,
    string Version,
    string Os,
    string OsDescription,
    string Architecture,
    string RuntimeIdentifier,
    ProtocolCapabilitiesDto Protocols,
    WorkerStatusDto WorkerClassic,
    string DataDirectory,
    DateTimeOffset StartedAtUtc);
