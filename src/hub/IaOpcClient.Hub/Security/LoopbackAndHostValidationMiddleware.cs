using System.Net;
using System.Text.Json;

namespace IaOpcClient.Hub.Security;

public sealed class LoopbackAndHostValidationMiddleware(RequestDelegate next)
{
    private static readonly JsonSerializerOptions ErrorJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    public async Task InvokeAsync(HttpContext context)
    {
        var remoteIp = context.Connection.RemoteIpAddress;
        if (remoteIp is not null && !IsLoopbackAddress(remoteIp))
        {
            await WriteForbiddenAsync(
                context,
                "forbidden",
                "Acesso permitido apenas via loopback local.");
            return;
        }

        var host = context.Request.Host;
        if (!host.HasValue || !IsAllowedLoopbackHost(host.Host))
        {
            await WriteForbiddenAsync(
                context,
                "invalid_host",
                "Cabeçalho Host não permitido.");
            return;
        }

        await next(context);
    }

    internal static bool IsLoopbackAddress(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
        {
            return IPAddress.IsLoopback(address.MapToIPv4());
        }

        return IPAddress.IsLoopback(address);
    }

    internal static bool IsAllowedLoopbackHost(string host)
    {
        return string.Equals(host, "127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(host, "[::1]", StringComparison.OrdinalIgnoreCase) ||
               string.Equals(host, "::1", StringComparison.OrdinalIgnoreCase);
    }

    private static async Task WriteForbiddenAsync(HttpContext context, string error, string message)
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        context.Response.ContentType = "application/json; charset=utf-8";
        await context.Response.WriteAsync(
            JsonSerializer.Serialize(new { error, message }, ErrorJsonOptions),
            context.RequestAborted);
    }
}
