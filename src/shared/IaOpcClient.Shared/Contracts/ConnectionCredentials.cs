using System.Diagnostics;

namespace IaOpcClient.Shared.Contracts;

public sealed record ConnectionCredentials(
    string? Username = null,
    [property: DebuggerBrowsable(DebuggerBrowsableState.Never)] string? Password = null,
    string? Domain = null)
{
    public bool IsAnonymous =>
        string.IsNullOrWhiteSpace(Username) && string.IsNullOrEmpty(Password);

    public override string ToString()
    {
        var userPart = string.IsNullOrWhiteSpace(Domain)
            ? (string.IsNullOrWhiteSpace(Username) ? "<anonymous>" : Username)
            : $"{Domain}\\{(string.IsNullOrWhiteSpace(Username) ? "<anonymous>" : Username)}";

        var passwordPart = string.IsNullOrEmpty(Password) ? "<empty>" : "***";
        return $"ConnectionCredentials {{ User = {userPart}, Password = {passwordPart} }}";
    }
}
