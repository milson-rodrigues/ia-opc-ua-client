using IaOpcClient.Shared.Contracts;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class ConnectionCredentialsTests
{
    [Fact]
    public void ToString_NeverExposesPassword_WhenUserAndPasswordSet()
    {
        const string secret = "SuperS3cret!OpcPass#2026";
        var creds = new ConnectionCredentials(Username: "opc_operator", Password: secret, Domain: "PLANT01");

        var text = creds.ToString();

        Assert.DoesNotContain(secret, text, StringComparison.Ordinal);
        Assert.Contains("***", text, StringComparison.Ordinal);
        Assert.Contains("PLANT01\\opc_operator", text, StringComparison.Ordinal);
        Assert.False(creds.IsAnonymous);
    }

    [Fact]
    public void ToString_NeverExposesPassword_WhenOnlyPasswordSet()
    {
        const string secret = "OnlyPasswordSecret99";
        var creds = new ConnectionCredentials(Username: null, Password: secret);

        var text = creds.ToString();

        Assert.DoesNotContain(secret, text, StringComparison.Ordinal);
        Assert.Contains("***", text, StringComparison.Ordinal);
        Assert.False(creds.IsAnonymous);
    }

    [Fact]
    public void ToString_FormatsAnonymousCredentialsSafely()
    {
        var creds = new ConnectionCredentials();

        var text = creds.ToString();

        Assert.True(creds.IsAnonymous);
        Assert.Contains("<anonymous>", text, StringComparison.Ordinal);
        Assert.Contains("<empty>", text, StringComparison.Ordinal);
    }
}
