using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;

namespace IaOpcClient.Hub.Security;

public sealed class SessionTokenService
{
    public const string CookieName = "iaopc_session";
    public const string HeaderName = "X-Session-Token";

    private readonly byte[] _tokenBytes;

    public SessionTokenService()
    {
        Span<byte> randomBytes = stackalloc byte[32];
        RandomNumberGenerator.Fill(randomBytes);
        CurrentToken = Base64Url.EncodeToString(randomBytes);
        _tokenBytes = Encoding.UTF8.GetBytes(CurrentToken);
    }

    public string CurrentToken { get; }

    public bool Validate(string? candidate)
    {
        if (string.IsNullOrEmpty(candidate))
        {
            return false;
        }

        var candidateBytes = Encoding.UTF8.GetBytes(candidate);
        return CryptographicOperations.FixedTimeEquals(_tokenBytes, candidateBytes);
    }
}
