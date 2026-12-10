using IaOpcClient.Hub.Security;
using Xunit;

namespace IaOpcClient.Tests;

public sealed class SessionTokenServiceTests
{
    [Fact]
    public void GeneratesUniqueHighEntropyToken_AndValidatesConstantTime()
    {
        var serviceA = new SessionTokenService();
        var serviceB = new SessionTokenService();

        Assert.False(string.IsNullOrWhiteSpace(serviceA.CurrentToken));
        Assert.True(serviceA.CurrentToken.Length >= 40);
        Assert.NotEqual(serviceA.CurrentToken, serviceB.CurrentToken);

        Assert.True(serviceA.Validate(serviceA.CurrentToken));
        Assert.False(serviceA.Validate(null));
        Assert.False(serviceA.Validate(string.Empty));
        Assert.False(serviceA.Validate(serviceB.CurrentToken));

        var tampered = serviceA.CurrentToken[..^1] + (serviceA.CurrentToken[^1] == 'A' ? 'B' : 'A');
        Assert.False(serviceA.Validate(tampered));
    }
}
