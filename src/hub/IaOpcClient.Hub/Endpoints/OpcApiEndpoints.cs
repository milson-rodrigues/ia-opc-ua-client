using System.Text.Json;
using IaOpcClient.Hub.Services;
using IaOpcClient.Shared.Contracts;

namespace IaOpcClient.Hub.Endpoints;

public sealed record ImportCertificateRequest(
    string? Base64 = null,
    string? CertificateBase64 = null,
    string? FileName = null,
    bool Trust = false);

public sealed record UnsubscribeAlarmsRequest(string SessionId);

internal static class OpcApiEndpoints
{
    public static void MapOpcEndpoints(this WebApplication app)
    {
        // Unified Scan
        app.MapPost("/api/scan", async (
            IpScanRequest request,
            UnifiedScanService scanService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var result = await scanService.ScanAsync(request, ct);
                return Results.Ok(result);
            });
        });

        // Sessions
        app.MapGet("/api/sessions", (UnifiedSessionManager sessionManager) =>
            Results.Ok(sessionManager.GetSessions()));

        app.MapPost("/api/sessions", async (
            ServerConnectionRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var session = await sessionManager.ConnectAsync(request, ct);
                return Results.Created($"/api/sessions/{session.SessionId}", session);
            });
        });

        app.MapDelete("/api/sessions/{sessionId}", async (
            string sessionId,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var removed = await sessionManager.DisconnectAsync(sessionId, ct);
                if (!removed)
                {
                    return Results.Json(
                        new { error = "session_not_found", message = $"Sessão '{sessionId}' não encontrada." },
                        statusCode: StatusCodes.Status404NotFound);
                }

                return Results.Ok(new { disconnected = true, sessionId });
            });
        });

        // Browse
        app.MapPost("/api/browse", async (
            BrowseRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var response = await sessionManager.BrowseAsync(request, ct);
                return Results.Ok(response);
            });
        });

        // Monitoring (Read / Subscribe / Unsubscribe)
        app.MapPost("/api/monitoring/read", async (
            ReadTagsRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var values = await sessionManager.ReadTagsAsync(request, ct);
                return Results.Ok(values);
            });
        });

        app.MapPost("/api/monitoring/subscribe", async (
            SubscribeTagsRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                await sessionManager.SubscribeTagsAsync(request, ct);
                return Results.Ok(new
                {
                    subscribed = true,
                    sessionId = request.SessionId,
                    subscribedNodeIds = request.NodeIds,
                    nodeIds = request.NodeIds
                });
            });
        });

        app.MapPost("/api/monitoring/unsubscribe", async (
            UnsubscribeTagsRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                await sessionManager.UnsubscribeTagsAsync(request, ct);
                return Results.Ok(new
                {
                    unsubscribed = true,
                    sessionId = request.SessionId,
                    unsubscribedNodeIds = request.NodeIds,
                    nodeIds = request.NodeIds
                });
            });
        });

        // Alarms (A&E)
        app.MapPost("/api/alarms/subscribe", async (
            SubscribeAlarmsRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                await sessionManager.SubscribeAlarmsAsync(request, ct);
                return Results.Ok(new { subscribed = true, sessionId = request.SessionId });
            });
        });

        app.MapPost("/api/alarms/unsubscribe", async (
            UnsubscribeAlarmsRequest request,
            UnifiedSessionManager sessionManager,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                await sessionManager.UnsubscribeAlarmsAsync(request.SessionId, ct);
                return Results.Ok(new { unsubscribed = true, sessionId = request.SessionId });
            });
        });

        app.MapGet("/api/alarms/{sessionId}", (
            string sessionId,
            UnifiedSessionManager sessionManager) =>
        {
            try
            {
                var alarms = sessionManager.GetAlarms(sessionId);
                return Results.Ok(alarms);
            }
            catch (OpcOperationException ex)
            {
                return ToErrorResult(ex);
            }
        });

        // Certificates (OPC UA PKI)
        app.MapGet("/api/certificates", async (
            OpcUaCertificateService certService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var list = await certService.ListCertificatesAsync(ct);
                return Results.Ok(list);
            });
        });

        app.MapGet("/api/certificates/own/export", async (
            string? format,
            OpcUaCertificateService certService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var (bytes, contentType, fileName) = await certService.ExportOwnPublicCertificateAsync(format, ct);
                return Results.File(bytes, contentType, fileName);
            });
        });

        app.MapPost("/api/certificates/own/regenerate", async (
            OpcUaCertificateService certService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var certInfo = await certService.RegenerateOwnCertificateAsync(ct);
                return Results.Ok(certInfo);
            });
        });

        app.MapPost("/api/certificates/trust", async (
            TrustCertificateRequest request,
            OpcUaCertificateService certService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var updated = await certService.UpdateTrustAsync(request, ct);
                if (!updated)
                {
                    return Results.Json(
                        new
                        {
                            error = "certificate_not_found",
                            message = $"Certificado com thumbprint '{request.Thumbprint}' não encontrado nos stores trusted/rejected."
                        },
                        statusCode: StatusCodes.Status404NotFound);
                }

                return Results.Ok(new
                {
                    ok = true,
                    updated = true,
                    thumbprint = request.Thumbprint.ToUpperInvariant(),
                    action = request.Action
                });
            });
        });

        app.MapPost("/api/certificates/import", async (
            ImportCertificateRequest request,
            OpcUaCertificateService certService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                var payloadBase64 = !string.IsNullOrWhiteSpace(request.CertificateBase64)
                    ? request.CertificateBase64
                    : request.Base64 ?? string.Empty;

                var certInfo = await certService.ImportCertificateAsync(
                    payloadBase64,
                    request.FileName,
                    request.Trust,
                    ct);
                return Results.Ok(certInfo);
            });
        });

        // DCOM Diagnostics (read-only)
        app.MapPost("/api/diagnostics/dcom", async (
            HttpContext httpContext,
            DcomDiagnosticsService diagnosticsService,
            CancellationToken ct) =>
        {
            return await ExecuteAsync(async () =>
            {
                DcomDiagnosticsRequest? request = null;
                if (httpContext.Request.ContentLength is > 0 ||
                    httpContext.Request.Headers.TransferEncoding.Count > 0)
                {
                    try
                    {
                        request = await httpContext.Request.ReadFromJsonAsync<DcomDiagnosticsRequest>(ct);
                    }
                    catch (JsonException ex)
                    {
                        throw new ArgumentException("Payload JSON inválido para diagnóstico DCOM.", ex);
                    }
                }

                var result = await diagnosticsService.RunDiagnosticsAsync(request, ct);
                return Results.Ok(result);
            });
        });
    }

    private static async Task<IResult> ExecuteAsync(Func<Task<IResult>> action)
    {
        try
        {
            return await action();
        }
        catch (OpcOperationException ex)
        {
            return ToErrorResult(ex);
        }
        catch (ArgumentException ex)
        {
            return Results.Json(
                new { error = "invalid_argument", message = ex.Message },
                statusCode: StatusCodes.Status400BadRequest);
        }
    }

    private static IResult ToErrorResult(OpcOperationException ex)
    {
        return Results.Json(
            new
            {
                error = ex.ErrorCode,
                message = ex.Message,
                diagnosticHint = ex.DiagnosticHint
            },
            statusCode: ex.HttpStatusCode);
    }
}
