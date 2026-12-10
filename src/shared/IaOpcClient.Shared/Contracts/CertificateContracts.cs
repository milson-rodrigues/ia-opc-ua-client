using System.Text.Json.Serialization;

namespace IaOpcClient.Shared.Contracts;

[JsonConverter(typeof(CamelCaseStringEnumConverter<CertificateStoreKind>))]
public enum CertificateStoreKind
{
    Own = 0,
    Trusted = 1,
    Rejected = 2
}

[JsonConverter(typeof(CamelCaseStringEnumConverter<CertificateTrustAction>))]
public enum CertificateTrustAction
{
    Trust = 0,
    Reject = 1,
    Delete = 2
}

public sealed record CertificateInfoDto
{
    public string Thumbprint { get; init; } = string.Empty;

    public string Subject { get; init; } = string.Empty;

    public string Issuer { get; init; } = string.Empty;

    public DateTimeOffset NotBeforeUtc { get; init; }

    public DateTimeOffset NotAfterUtc { get; init; }

    public CertificateStoreKind Store { get; init; }

    public string? ApplicationUri { get; init; }
}

public sealed record TrustCertificateRequest
{
    public string Thumbprint { get; init; } = string.Empty;

    public CertificateTrustAction Action { get; init; }
}
