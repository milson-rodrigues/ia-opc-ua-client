import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from '../App';
import { extractAndStripBootstrapToken } from '../api/hubClient';
import type { SystemInfo, WorkerClassicStatus } from '../types/hub';

const WINDOWS_SYSTEM_INFO: SystemInfo = {
  appName: 'IA OPC Client',
  version: '2.0.0-dev',
  os: 'Windows',
  osDescription: 'Microsoft Windows 11 Enterprise 10.0.26300',
  architecture: 'X64',
  runtimeIdentifier: 'win-x64',
  protocols: {
    opcUa: { supported: true, reason: null },
    opcDa: { supported: true, reason: null },
    opcAe: { supported: true, reason: null },
  },
  workerClassic: {
    available: true,
    status: 'running',
  },
  dataDirectory: 'D:\\Portable\\IaOpcClient\\data',
  startedAtUtc: '2026-12-10T12:00:00Z',
};

const LINUX_SYSTEM_INFO: SystemInfo = {
  appName: 'IA OPC Client',
  version: '2.0.0-dev',
  os: 'Linux',
  osDescription: 'Ubuntu 24.04.2 LTS',
  architecture: 'X64',
  runtimeIdentifier: 'linux-x64',
  protocols: {
    opcUa: { supported: true, reason: null },
    opcDa: {
      supported: false,
      reason: 'OPC DA requer Windows COM/DCOM e não é suportado no Linux.',
    },
    opcAe: {
      supported: false,
      reason: 'OPC A&E requer Windows COM/DCOM e não é suportado no Linux.',
    },
  },
  workerClassic: {
    available: false,
    status: 'unsupported',
  },
  dataDirectory: '/opt/ia-opc-client/data',
  startedAtUtc: '2026-12-10T12:00:00Z',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.pathname + input.search;
  return input.url;
}

describe('IA OPC Client v2 — Frontend SPA', () => {
  it('bootstraps session from ?token=, calls POST /api/auth/session, and strips token from URL', async () => {
    window.history.replaceState({}, '', '/workbench?token=ephemeral-token-42');
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/auth/session' && init?.method === 'POST') {
        expect(init.credentials).toBe('include');
        const headers = new Headers(init.headers);
        expect(headers.get('X-Requested-With')).toBe('IaOpcClient');
        expect(headers.get('Content-Type')).toBe('application/json');
        expect(JSON.parse(String(init.body))).toEqual({ token: 'ephemeral-token-42' });
        return jsonResponse({ authenticated: true }, 200);
      }
      if (url === '/api/system/info') {
        expect(init?.credentials).toBe('include');
        return jsonResponse(WINDOWS_SYSTEM_INFO, 200);
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('IA OPC Client')).toBeInTheDocument();
    });

    // Token must be stripped immediately from address bar
    expect(replaceStateSpy).toHaveBeenCalledWith({}, '', '/workbench');
    expect(window.location.search).toBe('');

    const authCall = fetchMock.mock.calls.find(
      ([url, init]) => getRequestUrl(url) === '/api/auth/session' && init?.method === 'POST',
    );
    expect(authCall).toBeDefined();
  });

  it('extractAndStripBootstrapToken strips only token and preserves other query params and hash', () => {
    window.history.replaceState({}, '', '/workbench?foo=1&token=abc&bar=2#diag');
    const replaceStateSpy = vi.spyOn(window.history, 'replaceState');

    const extracted = extractAndStripBootstrapToken();

    expect(extracted).toBe('abc');
    expect(replaceStateSpy).toHaveBeenCalledWith({}, '', '/workbench?foo=1&bar=2#diag');
    expect(window.location.search).toBe('?foo=1&bar=2');
    expect(window.location.hash).toBe('#diag');
  });

  it('shows clean session-expired gate on 401 and authenticates when token is pasted', async () => {
    const user = userEvent.setup();
    let authenticated = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/auth/session' && init?.method === 'POST') {
        const payload = JSON.parse(String(init.body)) as { token: string };
        if (payload.token === 'valid-terminal-token') {
          authenticated = true;
          return jsonResponse({ authenticated: true }, 200);
        }
        return jsonResponse({ detail: 'Token inválido' }, 401);
      }
      if (url === '/api/system/info') {
        if (!authenticated) {
          return jsonResponse({ detail: 'Unauthorized' }, 401);
        }
        return jsonResponse(WINDOWS_SYSTEM_INFO, 200);
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Sessão expirada ou não autenticada/i }),
      ).toBeInTheDocument();
    });

    const tokenField = screen.getByLabelText(/Token de sessão do terminal/i);
    await user.type(tokenField, 'valid-terminal-token');
    await user.click(screen.getByRole('button', { name: /Autenticar sessão/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Scanner de IP/i })).toBeInTheDocument();
    });
  });

  it('renders Sistema & Diagnóstico for Windows with UA, DA, AE active and OpcClassicWorker running', async () => {
    const user = userEvent.setup();
    let infoCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') {
        infoCalls += 1;
        return jsonResponse(WINDOWS_SYSTEM_INFO, 200);
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('IA OPC Client')).toBeInTheDocument();
    });

    // Sidebar displays RUNNING for running workerClassic status
    const sidebar = screen.getByLabelText('Navegação do workbench');
    expect(within(sidebar).getByText('RUNNING')).toBeInTheDocument();

    // Navigate to Diagnóstico
    await user.click(screen.getByRole('button', { name: /^Diagnóstico$/i }));

    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { name: /Sistema & Diagnóstico/i })).toBeInTheDocument();
    expect(within(main).getByText('win-x64')).toBeInTheDocument();
    expect(within(main).getByText('Windows (X64)')).toBeInTheDocument();
    expect(within(main).getByTestId('data-directory-path')).toHaveTextContent(
      'D:\\Portable\\IaOpcClient\\data',
    );
    expect(within(main).getByText('running · Em execução')).toBeInTheDocument();
    expect(within(main).queryByText(/Não suportado/i)).not.toBeInTheDocument();
    expect(within(main).getAllByText('Disponível')).toHaveLength(3);

    // Refresh status button triggers new fetch
    const callsBeforeRefresh = infoCalls;
    await user.click(within(main).getByRole('button', { name: /Atualizar status/i }));
    await waitFor(() => {
      expect(infoCalls).toBe(callsBeforeRefresh + 1);
    });
  });

  it.each<{
    status: WorkerClassicStatus;
    available: boolean;
    expectedBadge: string;
    expectedSidebar: string;
    expectUnsupportedText: boolean;
  }>([
    {
      status: 'running',
      available: true,
      expectedBadge: 'running · Em execução',
      expectedSidebar: 'RUNNING',
      expectUnsupportedText: false,
    },
    {
      status: 'stopped',
      available: true,
      expectedBadge: 'stopped · Parado',
      expectedSidebar: 'STOPPED',
      expectUnsupportedText: false,
    },
    {
      status: 'unavailable',
      available: false,
      expectedBadge: 'unavailable · Indisponível',
      expectedSidebar: 'UNAVAILABLE',
      expectUnsupportedText: false,
    },
    {
      status: 'unsupported',
      available: false,
      expectedBadge: 'unsupported · Não suportado',
      expectedSidebar: 'N/A',
      expectUnsupportedText: true,
    },
  ])(
    'renders workerClassic.status="$status" accurately in SidebarNav and SystemDiagnosticsView',
    async ({ status, available, expectedBadge, expectedSidebar, expectUnsupportedText }) => {
      const user = userEvent.setup();
      const info: SystemInfo = {
        ...WINDOWS_SYSTEM_INFO,
        workerClassic: { available, status },
      };

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = getRequestUrl(input);
        if (url === '/api/system/info') {
          return jsonResponse(info, 200);
        }
        if (url === '/api/health') {
          return jsonResponse({ status: 'ok' }, 200);
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      vi.stubGlobal('fetch', fetchMock);

      render(<App />);

      await waitFor(() => {
        expect(screen.getByText('IA OPC Client')).toBeInTheDocument();
      });

      const sidebar = screen.getByLabelText('Navegação do workbench');
      expect(within(sidebar).getByText(expectedSidebar)).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^Diagnóstico$/i }));

      const main = screen.getByRole('main');
      expect(within(main).getByText(expectedBadge)).toBeInTheDocument();
      expect(within(main).getByText(status)).toBeInTheDocument();

      if (expectUnsupportedText) {
        expect(within(main).getByText('unsupported · Não suportado')).toBeInTheDocument();
      } else {
        expect(within(main).queryByText(/Não suportado/i)).not.toBeInTheDocument();
      }
    },
  );

  it('renders Linux platform transparently with OPC DA and OPC A&E disabled and explicit reasons', async () => {
    const user = userEvent.setup();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') {
        return jsonResponse(LINUX_SYSTEM_INFO, 200);
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText('IA OPC Client')).toBeInTheDocument();
    });

    // In IP Scanner, UA is enabled while DA and A&E checkboxes are disabled
    const uaCheckbox = screen.getByRole('checkbox', { name: /OPC UA/i });
    const daCheckbox = screen.getByRole('checkbox', { name: /OPC DA/i });
    const aeCheckbox = screen.getByRole('checkbox', { name: /OPC A&E/i });

    expect(uaCheckbox).not.toBeDisabled();
    expect(daCheckbox).toBeDisabled();
    expect(aeCheckbox).toBeDisabled();

    // Navigate to Diagnóstico and verify reasons + unsupported worker
    await user.click(screen.getByRole('button', { name: /^Diagnóstico$/i }));

    const main = screen.getByRole('main');
    expect(within(main).getByText('linux-x64')).toBeInTheDocument();
    expect(within(main).getByText('unsupported · Não suportado')).toBeInTheDocument();
    expect(
      within(main).getByText('OPC DA requer Windows COM/DCOM e não é suportado no Linux.'),
    ).toBeInTheDocument();
    expect(
      within(main).getByText('OPC A&E requer Windows COM/DCOM e não é suportado no Linux.'),
    ).toBeInTheDocument();
    expect(within(main).getAllByText('Indisponível')).toHaveLength(2);
    expect(within(main).getAllByText('Disponível')).toHaveLength(1);
  });

  it('executes shutdown confirmation flow and transitions to clean shut-down state', async () => {
    const user = userEvent.setup();
    let shutdownCalls = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') {
        return jsonResponse(WINDOWS_SYSTEM_INFO, 200);
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      if (url === '/api/system/shutdown' && init?.method === 'POST') {
        shutdownCalls += 1;
        expect(init.credentials).toBe('include');
        const headers = new Headers(init.headers);
        expect(headers.get('Content-Type')).toBe('application/json');
        expect(headers.get('X-Requested-With')).toBe('IaOpcClient');
        expect(init.body).toBe('{}');
        return jsonResponse({ status: 'shutting_down' }, 202);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Encerrar Hub/i })).toBeInTheDocument();
    });

    // Open confirmation dialog and verify initial focus, focus trap, and focus restoration
    const shutdownTrigger = screen.getByRole('button', { name: /Encerrar Hub/i });
    await user.click(shutdownTrigger);
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: /Encerrar IA OPC Client Hub\?/i }),
    ).toBeInTheDocument();

    const cancelBtn = within(dialog).getByRole('button', { name: /Cancelar/i });
    const confirmBtn = within(dialog).getByRole('button', { name: /Confirmar encerramento/i });
    expect(cancelBtn).toHaveFocus();

    // Tab wraps around inside the dialog (focus trap)
    await user.tab();
    expect(confirmBtn).toHaveFocus();
    await user.tab();
    expect(cancelBtn).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirmBtn).toHaveFocus();

    // Closing via Cancel restores focus to the trigger button
    await user.click(cancelBtn);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(shutdownTrigger).toHaveFocus();
    expect(shutdownCalls).toBe(0);

    // Open again and confirm shutdown
    await user.click(screen.getByRole('button', { name: /Encerrar Hub/i }));
    const confirmDialog = screen.getByRole('dialog');
    await user.click(
      within(confirmDialog).getByRole('button', { name: /Confirmar encerramento/i }),
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: /Hub encerrado com segurança/i }),
      ).toBeInTheDocument();
    });
    expect(shutdownCalls).toBe(1);
  });

  it('escapes untrusted API text safely without injecting HTML elements', async () => {
    const user = userEvent.setup();
    const xssPayload = '<img src=x onerror="window.__xss=1" />malicious';

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') {
        return jsonResponse(
          {
            ...LINUX_SYSTEM_INFO,
            osDescription: xssPayload,
            protocols: {
              ...LINUX_SYSTEM_INFO.protocols,
              opcDa: { supported: false, reason: xssPayload },
            },
          } satisfies SystemInfo,
          200,
        );
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(<App />);

    await waitFor(() => {
      expect(screen.getByText('IA OPC Client')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^Diagnóstico$/i }));

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getAllByText(xssPayload).length).toBeGreaterThanOrEqual(2);
  });

  it('validates IP Scanner form, supports optional credentials notice, runs real scan, and navigates across all 7 workbench sections', async () => {
    const user = userEvent.setup();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') {
        return jsonResponse(WINDOWS_SYSTEM_INFO, 200);
      }
      if (url === '/api/health') {
        return jsonResponse({ status: 'ok' }, 200);
      }
      if (url === '/api/sessions') {
        return jsonResponse([], 200);
      }
      if (url === '/api/scan' && init?.method === 'POST') {
        expect(init.credentials).toBe('include');
        const headers = new Headers(init.headers);
        expect(headers.get('X-Requested-With')).toBe('IaOpcClient');
        return jsonResponse(
          {
            host: '192.168.10.50',
            scannedAtUtc: '2026-12-10T12:05:00Z',
            durationMs: 142,
            servers: [],
            protocolResults: [
              {
                protocol: 'opcUa',
                status: 'ok',
                durationMs: 80,
                diagnosticMessage: null,
                errorCode: null,
              },
            ],
          },
          200,
        );
      }
      if (url === '/api/certificates') {
        return jsonResponse([], 200);
      }
      if (url === '/api/diagnostics/dcom' && init?.method === 'POST') {
        return jsonResponse(
          {
            os: 'Windows',
            isWindows: true,
            dcomSupported: true,
            regFreeComStatus: 'OK',
            comDlls: [],
            opcEnumServiceStatus: 'Running',
            kb5004442Level: 'PacketIntegrity',
            targetHost: null,
            tcpChecks: [],
            workerExecutablePath: null,
            portableComDirectory: null,
            generatedFirewallScript: '# script',
            checklist: [],
          },
          200,
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Scanner de IP/i })).toBeInTheDocument();
    });

    // Submitting empty host displays inline error
    await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
    expect(screen.getByRole('alert')).toHaveTextContent(/Informe um endereço IP ou hostname válido/i);

    // Fill host and open collapsible Opções avançadas (Portas / Credenciais)
    await user.type(screen.getByLabelText(/IP ou Hostname alvo/i), '192.168.10.50');
    expect(screen.queryByLabelText(/Portas OPC UA/i)).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: /Opções avançadas/i }),
    );
    expect(screen.getByText(/Nunca são gravadas em logs ou em disco/i)).toBeInTheDocument();

    // Default OPC UA ports present inside advanced drawer
    expect(screen.getByLabelText(/Portas OPC UA/i)).toHaveValue(
      '4840, 4841, 4843, 49320, 53530',
    );

    // Submit valid real scan
    await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
    await waitFor(() => {
      expect(screen.getByText(/192\.168\.10\.50 · 142 ms/i)).toBeInTheDocument();
    });

    // Theme toggle dark -> light -> dark
    expect(document.documentElement.dataset.theme).toBe('dark');
    await user.click(screen.getByRole('button', { name: /Alternar para tema claro/i }));
    expect(document.documentElement.dataset.theme).toBe('light');

    // Navigate through all remaining workbench sections via grouped sidebar
    await user.click(screen.getByRole('button', { name: /^Explorer$/i }));
    expect(screen.getByRole('heading', { name: /Servidores & Explorer/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Monitoramento$/i }));
    expect(screen.getByRole('heading', { name: /Monitoramento \(UA \/ DA\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Exportar CSV/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /Alarmes \(A&E\)/i }));
    expect(screen.getByRole('heading', { name: /Alarmes & Eventos \(OPC A&E\)/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Certificados$/i }));
    expect(screen.getByRole('heading', { name: /Certificados OPC UA \(PKI\)/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^DCOM$/i }));
    expect(screen.getByRole('heading', { name: /Assistente DCOM \(OPC DA \/ A&E\)/i })).toBeInTheDocument();
  });
});
