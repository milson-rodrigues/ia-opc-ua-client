using System.Globalization;

namespace IaOpcClient.Hub.Security;

public sealed class SecurityHeadersMiddleware(RequestDelegate next, IHostEnvironment environment)
{
    private const string CspPrefix =
        "default-src 'self'; " +
        "script-src 'self'; " +
        "style-src 'self' 'unsafe-inline'; " +
        "img-src 'self' data: blob:; " +
        "font-src 'self' data:; ";

    private const string CspSuffix =
        "form-action 'self'; " +
        "object-src 'none'; " +
        "base-uri 'self'; " +
        "frame-ancestors 'none'";

    private readonly bool _isDevelopment = environment.IsDevelopment();

    public Task InvokeAsync(HttpContext context)
    {
        var headers = context.Response.Headers;
        headers["X-Content-Type-Options"] = "nosniff";
        headers["X-Frame-Options"] = "DENY";
        headers["Referrer-Policy"] = "no-referrer";
        headers["Content-Security-Policy"] = BuildCsp(context.Request);

        return next(context);
    }

    private string BuildCsp(HttpRequest request)
    {
        var wsOrigin = ResolveSameOriginWebSocketSource(request);

        string connectSrc;
        if (_isDevelopment)
        {
            connectSrc = wsOrigin is not null
                ? $"connect-src 'self' {wsOrigin} http://127.0.0.1:5173 http://localhost:5173 ws://127.0.0.1:5173 ws://localhost:5173; "
                : "connect-src 'self' http://127.0.0.1:5173 http://localhost:5173 ws://127.0.0.1:5173 ws://localhost:5173; ";
        }
        else
        {
            connectSrc = wsOrigin is not null
                ? $"connect-src 'self' {wsOrigin}; "
                : "connect-src 'self'; ";
        }

        return CspPrefix + connectSrc + CspSuffix;
    }

    private static string? ResolveSameOriginWebSocketSource(HttpRequest request)
    {
        var host = request.Host;
        if (!host.HasValue || !host.Port.HasValue)
        {
            return null;
        }

        if (!LoopbackAndHostValidationMiddleware.IsAllowedLoopbackHost(host.Host))
        {
            return null;
        }

        var scheme = request.IsHttps ? "wss" : "ws";
        var formattedHost = host.Host.Contains(':', StringComparison.Ordinal) && !host.Host.StartsWith('[')
            ? $"[{host.Host}]"
            : host.Host;

        return $"{scheme}://{formattedHost}:{host.Port.Value.ToString(CultureInfo.InvariantCulture)}";
    }
}
