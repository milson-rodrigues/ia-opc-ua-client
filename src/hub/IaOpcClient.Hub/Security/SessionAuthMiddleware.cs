using System.Net.Http.Headers;
using System.Text.Json;

namespace IaOpcClient.Hub.Security;

public sealed class SessionAuthMiddleware(
    RequestDelegate next,
    SessionTokenService tokenService,
    IHostEnvironment environment)
{
    public const string RequestedWithHeaderName = "X-Requested-With";
    public const string ExpectedRequestedWithValue = "IaOpcClient";

    private static readonly JsonSerializerOptions ErrorJsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    public async Task InvokeAsync(HttpContext context)
    {
        var path = context.Request.Path;
        var isApiPath = path.StartsWithSegments("/api", StringComparison.OrdinalIgnoreCase);
        var isHubPath = path.StartsWithSegments("/hubs", StringComparison.OrdinalIgnoreCase);

        if (!isApiPath && !isHubPath)
        {
            await next(context);
            return;
        }

        var isMutable = IsMutableMethod(context.Request.Method);
        if (isMutable || isHubPath)
        {
            var originHeader = context.Request.Headers.Origin.FirstOrDefault();
            if (!string.IsNullOrEmpty(originHeader) && !IsAllowedOrigin(originHeader, context.Request))
            {
                await WriteJsonErrorAsync(
                    context,
                    StatusCodes.Status403Forbidden,
                    "forbidden_origin",
                    "Origem da requisição não permitida.");
                return;
            }

            var fetchSite = context.Request.Headers["Sec-Fetch-Site"].FirstOrDefault();
            if (!string.IsNullOrEmpty(fetchSite) && !IsAllowedFetchSite(fetchSite))
            {
                await WriteJsonErrorAsync(
                    context,
                    StatusCodes.Status403Forbidden,
                    "forbidden_fetch_site",
                    "Requisição bloqueada pela política anti-CSRF.");
                return;
            }
        }

        if (isApiPath && IsPublicApiRoute(context.Request))
        {
            await next(context);
            return;
        }

        var headerToken = context.Request.Headers[SessionTokenService.HeaderName].FirstOrDefault();
        var cookieToken = context.Request.Cookies[SessionTokenService.CookieName];

        var authenticatedByHeader = tokenService.Validate(headerToken);
        var authenticatedByCookie = !authenticatedByHeader && tokenService.Validate(cookieToken);

        if (!authenticatedByHeader && !authenticatedByCookie)
        {
            await WriteJsonErrorAsync(
                context,
                StatusCodes.Status401Unauthorized,
                "unauthorized",
                "Autenticação necessária.");
            return;
        }

        if (isMutable && authenticatedByCookie && !HasCsrfRequestProof(context.Request, allowSignalRXhr: isHubPath))
        {
            await WriteJsonErrorAsync(
                context,
                StatusCodes.Status403Forbidden,
                "csrf_check_failed",
                "Requisição mutável via cookie exige Content-Type application/json ou X-Requested-With: IaOpcClient.");
            return;
        }

        await next(context);
    }

    private bool IsAllowedOrigin(string originHeader, HttpRequest request)
    {
        if (!Uri.TryCreate(originHeader, UriKind.Absolute, out var originUri))
        {
            return false;
        }

        if (!string.Equals(originUri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(originUri.Scheme, "https", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        if (originUri.AbsolutePath != "/" || !string.IsNullOrEmpty(originUri.Query) || !string.IsNullOrEmpty(originUri.Fragment))
        {
            return false;
        }

        if (environment.IsDevelopment() &&
            string.Equals(originUri.Scheme, "http", StringComparison.OrdinalIgnoreCase) &&
            originUri.Port == 5173 &&
            (string.Equals(originUri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase) ||
             string.Equals(originUri.Host, "localhost", StringComparison.OrdinalIgnoreCase)))
        {
            return true;
        }

        var expectedPort = request.Host.Port ??
            (string.Equals(request.Scheme, "https", StringComparison.OrdinalIgnoreCase) ? 443 : 80);

        return string.Equals(originUri.Scheme, request.Scheme, StringComparison.OrdinalIgnoreCase) &&
               originUri.Port == expectedPort &&
               LoopbackAndHostValidationMiddleware.IsAllowedLoopbackHost(originUri.Host);
    }

    private bool IsAllowedFetchSite(string fetchSite)
    {
        if (string.Equals(fetchSite, "same-origin", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return environment.IsDevelopment() &&
               string.Equals(fetchSite, "same-site", StringComparison.OrdinalIgnoreCase);
    }

    private static bool HasCsrfRequestProof(HttpRequest request, bool allowSignalRXhr)
    {
        var requestedWith = request.Headers[RequestedWithHeaderName].FirstOrDefault();
        if (string.Equals(requestedWith, ExpectedRequestedWithValue, StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (allowSignalRXhr &&
            string.Equals(requestedWith, "XMLHttpRequest", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (!string.IsNullOrWhiteSpace(request.ContentType) &&
            MediaTypeHeaderValue.TryParse(request.ContentType, out var mediaType) &&
            string.Equals(mediaType.MediaType, "application/json", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return false;
    }

    private static bool IsMutableMethod(string method)
    {
        return HttpMethods.IsPost(method) ||
               HttpMethods.IsPut(method) ||
               HttpMethods.IsPatch(method) ||
               HttpMethods.IsDelete(method);
    }

    private static bool IsPublicApiRoute(HttpRequest request)
    {
        if ((HttpMethods.IsGet(request.Method) || HttpMethods.IsHead(request.Method)) &&
            request.Path.Equals("/api/health", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        if (HttpMethods.IsPost(request.Method) &&
            request.Path.Equals("/api/auth/session", StringComparison.OrdinalIgnoreCase))
        {
            return true;
        }

        return false;
    }

    private static async Task WriteJsonErrorAsync(
        HttpContext context,
        int statusCode,
        string error,
        string message)
    {
        context.Response.StatusCode = statusCode;
        context.Response.ContentType = "application/json; charset=utf-8";
        await context.Response.WriteAsync(
            JsonSerializer.Serialize(new { error, message }, ErrorJsonOptions),
            context.RequestAborted);
    }
}
