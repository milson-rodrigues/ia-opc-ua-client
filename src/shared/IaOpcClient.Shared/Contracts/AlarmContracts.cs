using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(CamelCaseStringEnumConverter<OpcAlarmEventType>))]
public enum OpcAlarmEventType
{
    Simple = 0,
    Tracking = 1,
    Condition = 2
}

public sealed record AlarmEventDto
{
    public const int MinSeverity = 1;
    public const int MaxSeverity = 1000;

    private readonly int _severity = MinSeverity;

    public string EventId { get; init; } = string.Empty;

    public string SessionId { get; init; } = string.Empty;

    public string Source { get; init; } = string.Empty;

    public string? Area { get; init; }

    public string Message { get; init; } = string.Empty;

    public int Severity
    {
        get => _severity;
        init => _severity = Math.Clamp(value, MinSeverity, MaxSeverity);
    }

    public OpcAlarmEventType EventType { get; init; } = OpcAlarmEventType.Simple;

    public string? EventCategory { get; init; }

    public string? ConditionName { get; init; }

    public string? SubConditionName { get; init; }

    public bool? Active { get; init; }

    public bool? Acknowledged { get; init; }

    public OpcQualityCategory Quality { get; init; } = OpcQualityCategory.Good;

    public DateTimeOffset OccurredAtUtc { get; init; }

    public string? Cookie { get; init; }
}

public sealed record SubscribeAlarmsRequest
{
    public const int DefaultMinSeverity = 1;
    public const int MaxSeverityValue = 1000;
    public const int DefaultMaxBufferSize = 1000;
    public const int MinBufferSize = 1;
    public const int MaxBufferSizeLimit = 10000;

    private readonly int _minSeverity = DefaultMinSeverity;
    private readonly int _maxBufferSize = DefaultMaxBufferSize;

    public string SessionId { get; init; } = string.Empty;

    public IReadOnlyList<string>? Areas { get; init; }

    public int MinSeverity
    {
        get => _minSeverity;
        init => _minSeverity = Math.Clamp(value, DefaultMinSeverity, MaxSeverityValue);
    }

    public int MaxBufferSize
    {
        get => _maxBufferSize;
        init => _maxBufferSize = Math.Clamp(value, MinBufferSize, MaxBufferSizeLimit);
    }
}
