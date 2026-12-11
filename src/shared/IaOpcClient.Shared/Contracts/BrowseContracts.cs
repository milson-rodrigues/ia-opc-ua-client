using System.Diagnostics.CodeAnalysis;
using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(CamelCaseStringEnumConverter<BrowseNodeClass>))]
public enum BrowseNodeClass
{
    [SuppressMessage("Naming", "CA1720:Identifier contains type name", Justification = "Matches OPC UA NodeClass.Object and unified BrowseNodeClass contract.")]
    Object = 0,
    Variable = 1,
    Method = 2,
    Folder = 3,
    Branch = 4,
    Leaf = 5,
    Area = 6,
    Source = 7,
    Other = 8
}

public sealed record BrowseRequest
{
    public const int DefaultMaxResults = 500;
    public const int MinMaxResults = 1;
    public const int MaxMaxResults = 10000;

    private readonly int _maxResults = DefaultMaxResults;

    public string SessionId { get; init; } = string.Empty;

    public string? NodeId { get; init; }

    public int MaxResults
    {
        get => _maxResults;
        init => _maxResults = Math.Clamp(value, MinMaxResults, MaxMaxResults);
    }

    public string? ContinuationPoint { get; init; }
}

public sealed record BrowseNodeDto
{
    public string NodeId { get; init; } = string.Empty;

    public string DisplayName { get; init; } = string.Empty;

    public string BrowseName { get; init; } = string.Empty;

    public BrowseNodeClass NodeClass { get; init; } = BrowseNodeClass.Other;

    public string? DataType { get; init; }

    public string? AccessLevel { get; init; }

    public bool HasChildren { get; init; }

    public string? Description { get; init; }
}

public sealed record BrowseResponse
{
    public string SessionId { get; init; } = string.Empty;

    public string? ParentNodeId { get; init; }

    public IReadOnlyList<BrowseNodeDto> Nodes { get; init; } = [];

    public string? ContinuationPoint { get; init; }

    public string? DiagnosticMessage { get; init; }
}
