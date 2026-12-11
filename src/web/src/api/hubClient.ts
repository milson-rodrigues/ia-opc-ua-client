import type {
  AlarmEvent,
  AppLogListResponse,
  AuthSessionResponse,
  BrowseRequest,
  BrowseResponse,
  CertificateInfo,
  ClearLogsResponse,
  DcomDiagnosticsRequest,
  DcomDiagnosticsResponse,
  DisconnectSessionResponse,
  HealthResponse,
  ImportCertificateRequest,
  IpScanRequest,
  IpScanResponse,
  ReadTagsRequest,
  ServerConnectionRequest,
  ServerSession,
  ShutdownResponse,
  SubscribeAlarmsRequest,
  SubscribeAlarmsResponse,
  SubscribeTagsRequest,
  SubscribeTagsResponse,
  SystemInfo,
  TagValue,
  TrustCertificateRequest,
  TrustCertificateResponse,
  UnsubscribeAlarmsResponse,
  UnsubscribeTagsRequest,
  UnsubscribeTagsResponse,
} from '../types/hub';

const MUTATING_HEADERS = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'IaOpcClient',
} as const;

export class HubApiError extends Error {
  readonly status: number;
  readonly detail: string | null;
  readonly code: string | null;

  constructor(
    status: number,
    message: string,
    detail: string | null = null,
    code: string | null = null,
  ) {
    super(message);
    this.name = 'HubApiError';
    this.status = status;
    this.detail = detail;
    this.code = code;
  }
}

async function parseErrorResponse(
  response: Response,
): Promise<{ detail: string | null; code: string | null }> {
  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as Record<string, unknown>;
      const code =
        typeof payload.error === 'string' && payload.error.trim().length > 0
          ? payload.error.trim()
          : null;
      const candidate =
        payload.detail ??
        payload.message ??
        payload.error ??
        payload.title ??
        payload.diagnosticHint;
      const detail =
        typeof candidate === 'string' && candidate.trim().length > 0
          ? candidate.trim()
          : null;
      return { detail, code };
    }
    const text = (await response.text()).trim();
    return {
      detail: text.length > 0 && text.length <= 240 ? text : null,
      code: null,
    };
  } catch {
    return { detail: null, code: null };
  }
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers,
      credentials: 'include',
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Falha de comunicação com o Hub local.';
    throw new HubApiError(0, message);
  }

  if (!response.ok) {
    const { detail, code } = await parseErrorResponse(response);
    throw new HubApiError(
      response.status,
      detail ?? `HTTP ${response.status}`,
      detail,
      code,
    );
  }

  return (await response.json()) as T;
}

// ============================================================
// System & Auth
// ============================================================

export function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health', {
    method: 'GET',
    signal,
  });
}

export function createAuthSession(
  token: string,
  signal?: AbortSignal,
): Promise<AuthSessionResponse> {
  return requestJson<AuthSessionResponse>('/api/auth/session', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify({ token }),
    signal,
  });
}

export function getSystemInfo(signal?: AbortSignal): Promise<SystemInfo> {
  return requestJson<SystemInfo>('/api/system/info', {
    method: 'GET',
    signal,
  });
}

export function requestShutdown(
  signal?: AbortSignal,
): Promise<ShutdownResponse> {
  return requestJson<ShutdownResponse>('/api/system/shutdown', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify({}),
    signal,
  });
}

// ============================================================
// Scanner (POST /api/scan)
// ============================================================

export function runIpScan(
  request: IpScanRequest,
  signal?: AbortSignal,
): Promise<IpScanResponse> {
  return requestJson<IpScanResponse>('/api/scan', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

// ============================================================
// Sessions (/api/sessions)
// ============================================================

export function getSessions(signal?: AbortSignal): Promise<ServerSession[]> {
  return requestJson<ServerSession[]>('/api/sessions', {
    method: 'GET',
    signal,
  });
}

export function connectSession(
  request: ServerConnectionRequest,
  signal?: AbortSignal,
): Promise<ServerSession> {
  return requestJson<ServerSession>('/api/sessions', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

export function disconnectSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<DisconnectSessionResponse> {
  return requestJson<DisconnectSessionResponse>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: 'DELETE',
      headers: MUTATING_HEADERS,
      signal,
    },
  );
}

// ============================================================
// Browse (POST /api/browse)
// ============================================================

export function browseNodes(
  request: BrowseRequest,
  signal?: AbortSignal,
): Promise<BrowseResponse> {
  return requestJson<BrowseResponse>('/api/browse', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

// ============================================================
// Monitoring (/api/monitoring/*)
// ============================================================

export function readTags(
  request: ReadTagsRequest,
  signal?: AbortSignal,
): Promise<TagValue[]> {
  return requestJson<TagValue[]>('/api/monitoring/read', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

export function subscribeTags(
  request: SubscribeTagsRequest,
  signal?: AbortSignal,
): Promise<SubscribeTagsResponse> {
  return requestJson<SubscribeTagsResponse>('/api/monitoring/subscribe', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

export function unsubscribeTags(
  request: UnsubscribeTagsRequest,
  signal?: AbortSignal,
): Promise<UnsubscribeTagsResponse> {
  return requestJson<UnsubscribeTagsResponse>('/api/monitoring/unsubscribe', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

// ============================================================
// Alarms & Events (/api/alarms/*)
// ============================================================

export function subscribeAlarms(
  request: SubscribeAlarmsRequest,
  signal?: AbortSignal,
): Promise<SubscribeAlarmsResponse> {
  return requestJson<SubscribeAlarmsResponse>('/api/alarms/subscribe', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

export function unsubscribeAlarms(
  sessionId: string,
  signal?: AbortSignal,
): Promise<UnsubscribeAlarmsResponse> {
  return requestJson<UnsubscribeAlarmsResponse>('/api/alarms/unsubscribe', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify({ sessionId }),
    signal,
  });
}

export function getAlarms(
  sessionId: string,
  signal?: AbortSignal,
): Promise<AlarmEvent[]> {
  return requestJson<AlarmEvent[]>(
    `/api/alarms/${encodeURIComponent(sessionId)}`,
    {
      method: 'GET',
      signal,
    },
  );
}

// ============================================================
// Certificates PKI (/api/certificates/*)
// ============================================================

export function getCertificates(signal?: AbortSignal): Promise<CertificateInfo[]> {
  return requestJson<CertificateInfo[]>('/api/certificates', {
    method: 'GET',
    signal,
  });
}

export async function exportOwnCertificate(
  format: 'der' | 'pem',
  signal?: AbortSignal,
): Promise<{ blob: Blob; fileName: string }> {
  let response: Response;
  try {
    response = await fetch(
      `/api/certificates/own/export?format=${encodeURIComponent(format)}`,
      {
        method: 'GET',
        credentials: 'include',
        signal,
      },
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Falha ao exportar certificado próprio.';
    throw new HubApiError(0, message);
  }

  if (!response.ok) {
    const { detail, code } = await parseErrorResponse(response);
    throw new HubApiError(
      response.status,
      detail ?? `HTTP ${response.status}`,
      detail,
      code,
    );
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";\r\n]+)"?/i.exec(disposition);
  const fileName = match?.[1] ?? `ia-opc-client-own.${format}`;
  const blob = await response.blob();
  return { blob, fileName };
}

export function regenerateOwnCertificate(
  signal?: AbortSignal,
): Promise<CertificateInfo> {
  return requestJson<CertificateInfo>('/api/certificates/own/regenerate', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify({}),
    signal,
  });
}

export function updateCertificateTrust(
  request: TrustCertificateRequest,
  signal?: AbortSignal,
): Promise<TrustCertificateResponse> {
  return requestJson<TrustCertificateResponse>('/api/certificates/trust', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

export function importCertificate(
  request: ImportCertificateRequest,
  signal?: AbortSignal,
): Promise<CertificateInfo> {
  return requestJson<CertificateInfo>('/api/certificates/import', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

// ============================================================
// DCOM Assistant (POST /api/diagnostics/dcom)
// ============================================================

export function runDcomDiagnostics(
  request: DcomDiagnosticsRequest,
  signal?: AbortSignal,
): Promise<DcomDiagnosticsResponse> {
  return requestJson<DcomDiagnosticsResponse>('/api/diagnostics/dcom', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify(request),
    signal,
  });
}

// ============================================================
// Application Logs (/api/logs/*)
// ============================================================

export interface GetLogsParams {
  level?: string;
  source?: string;
  search?: string;
  limit?: number;
}

function buildLogsQueryString(params?: GetLogsParams): string {
  if (!params) return '';
  const query = new URLSearchParams();
  if (params.level && params.level !== 'all') {
    query.set('level', params.level);
  }
  if (params.source && params.source !== 'all') {
    query.set('source', params.source);
  }
  if (params.search && params.search.trim().length > 0) {
    query.set('search', params.search.trim());
  }
  if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
    query.set('limit', String(params.limit));
  }
  const qs = query.toString();
  return qs.length > 0 ? `?${qs}` : '';
}

export function getLogs(
  params?: GetLogsParams,
  signal?: AbortSignal,
): Promise<AppLogListResponse> {
  const qs = buildLogsQueryString(params);
  return requestJson<AppLogListResponse>(`/api/logs${qs}`, {
    method: 'GET',
    signal,
  });
}

export function clearLogs(signal?: AbortSignal): Promise<ClearLogsResponse> {
  return requestJson<ClearLogsResponse>('/api/logs/clear', {
    method: 'POST',
    headers: MUTATING_HEADERS,
    body: JSON.stringify({}),
    signal,
  });
}

export async function downloadLogs(
  params?: Omit<GetLogsParams, 'limit'>,
  signal?: AbortSignal,
): Promise<{ blob: Blob; fileName: string }> {
  const qs = buildLogsQueryString(params);
  let response: Response;
  try {
    response = await fetch(`/api/logs/download${qs}`, {
      method: 'GET',
      credentials: 'include',
      signal,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Falha ao baixar arquivo de logs.';
    throw new HubApiError(0, message);
  }

  if (!response.ok) {
    const { detail, code } = await parseErrorResponse(response);
    throw new HubApiError(
      response.status,
      detail ?? `HTTP ${response.status}`,
      detail,
      code,
    );
  }

  const disposition = response.headers.get('content-disposition') ?? '';
  const match = /filename="?([^";\r\n]+)"?/i.exec(disposition);
  const fileName = match?.[1] ?? 'ia-opc-client-logs.log';
  const blob = await response.blob();
  return { blob, fileName };
}

/**
 * Extracts ?token= from the current browser URL and immediately removes it
 * from the address bar so the session token does not linger in history or UI,
 * while preserving any other query parameters and hash fragment.
 */
export function extractAndStripBootstrapToken(): string | null {
  const params = new URLSearchParams(window.location.search);
  const rawToken = params.get('token');
  if (rawToken === null) {
    return null;
  }

  params.delete('token');
  const remainingSearch = params.toString();
  const nextUrl =
    window.location.pathname +
    (remainingSearch.length > 0 ? `?${remainingSearch}` : '') +
    window.location.hash;

  window.history.replaceState({}, '', nextUrl);
  const trimmed = rawToken.trim();
  return trimmed.length > 0 ? trimmed : null;
}
