import type {
  AuthSessionResponse,
  HealthResponse,
  ShutdownResponse,
  SystemInfo,
} from '../types/hub';

export class HubApiError extends Error {
  readonly status: number;
  readonly detail: string | null;

  constructor(status: number, message: string, detail: string | null = null) {
    super(message);
    this.name = 'HubApiError';
    this.status = status;
    this.detail = detail;
  }
}

async function parseErrorDetail(response: Response): Promise<string | null> {
  try {
    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const payload = (await response.json()) as Record<string, unknown>;
      const candidate = payload.detail ?? payload.message ?? payload.error ?? payload.title;
      return typeof candidate === 'string' && candidate.trim().length > 0
        ? candidate.trim()
        : null;
    }
    const text = (await response.text()).trim();
    return text.length > 0 && text.length <= 240 ? text : null;
  } catch {
    return null;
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
    const detail = await parseErrorDetail(response);
    throw new HubApiError(
      response.status,
      detail ?? `HTTP ${response.status}`,
      detail,
    );
  }

  return (await response.json()) as T;
}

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
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'IaOpcClient',
    },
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
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'IaOpcClient',
    },
    body: JSON.stringify({}),
    signal,
  });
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
