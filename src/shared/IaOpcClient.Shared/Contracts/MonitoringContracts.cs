using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(CamelCaseStringEnumConverter<OpcQualityCategory>))]
public enum OpcQualityCategory
{
    Good = 0,
    Uncertain = 1,
    Bad = 2
}

public sealed record TagValueDto
{
    public string SessionId { get; init; } = string.Empty;

    public string NodeId { get; init; } = string.Empty;

    public string DisplayName { get; init; } = string.Empty;

    public string? Value { get; init; }

    public string? RawType { get; init; }

    public OpcQualityCategory Quality { get; init; } = OpcQualityCategory.Bad;

    public string StatusCode { get; init; } = string.Empty;

    public DateTimeOffset? SourceTimestampUtc { get; init; }

    public DateTimeOffset ServerTimestampUtc { get; init; }

    public OpcProtocol Protocol { get; init; }
}

public sealed record ReadTagsRequest
{
    public string SessionId { get; init; } = string.Empty;

    public IReadOnlyList<string> NodeIds { get; init; } = [];
}

public sealed record SubscribeTagsRequest
{
    public const int DefaultSamplingIntervalMs = 1000;
    public const int MinSamplingIntervalMs = 50;
    public const int MaxSamplingIntervalMs = 60000;

    private readonly int _samplingIntervalMs = DefaultSamplingIntervalMs;

    public string SessionId { get; init; } = string.Empty;

    public IReadOnlyList<string> NodeIds { get; init; } = [];

    public int SamplingIntervalMs
    {
        get => _samplingIntervalMs;
        init => _samplingIntervalMs = Math.Clamp(value, MinSamplingIntervalMs, MaxSamplingIntervalMs);
    }
}

public sealed record UnsubscribeTagsRequest
{
    public string SessionId { get; init; } = string.Empty;

    public IReadOnlyList<string> NodeIds { get; init; } = [];
}
