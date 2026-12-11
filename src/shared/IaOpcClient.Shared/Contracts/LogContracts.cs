namespace IaOpcClient.Shared.Contracts;

public sealed record AppLogEntryDto
{
    public long Id { get; init; }

    public DateTimeOffset TimestampUtc { get; init; }

    /// <summary>
    /// Normalized log level: info | warn | error | debug.
    /// </summary>
    public string Level { get; init; } = "info";

    /// <summary>
    /// Subsystem source: Hub | OpcUa | OpcDa | OpcAe | Scanner | Pki | Dcom | WorkerClassic.
    /// </summary>
    public string Source { get; init; } = "Hub";

    public string Message { get; init; } = string.Empty;
}

public sealed record AppLogListResponse
{
    public IReadOnlyList<AppLogEntryDto> Entries { get; init; } = [];

    public string LogDirectory { get; init; } = string.Empty;

    public string CurrentLogFile { get; init; } = string.Empty;

    public int TotalBuffered { get; init; }
}
