import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from '../App';
import * as opcSignalR from '../api/opcSignalR';
import type {
  AlarmEvent,
  BrowseResponse,
  CertificateInfo,
  DcomDiagnosticsResponse,
  IpScanResponse,
  MonitoredTagItem,
  ServerSession,
  SystemInfo,
  TagValue,
} from '../types/hub';
import {
  buildAlarmsExport,
  buildMonitoringExport,
  escapeDelimitedField,
} from '../utils/exportData';

const WINDOWS_SYSTEM_INFO: SystemInfo = {
  appName: 'IA OPC Client',
  version: '2.0.0',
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

describe('IA OPC Client v2 — Fluxos Operacionais (UA + DA + A&E + PKI + DCOM)', () => {
  it('executes unified UA+DA+AE scan, filters results, opens Connect modal with safe cert default, and navigates to Explorer', async () => {
    const user = userEvent.setup();

    const scanResponse: IpScanResponse = {
      host: '10.20.30.40',
      scannedAtUtc: '2026-12-10T13:00:00Z',
      durationMs: 215,
      protocolResults: [
        {
          protocol: 'opcUa',
          status: 'ok',
          durationMs: 95,
          diagnosticMessage: '1 servidor OPC UA descoberto.',
          errorCode: null,
        },
        {
          protocol: 'opcDa',
          status: 'ok',
          durationMs: 60,
          diagnosticMessage: '1 servidor OPC DA encontrado via OPCEnum.',
          errorCode: null,
        },
        {
          protocol: 'opcAe',
          status: 'error',
          durationMs: 60,
          diagnosticMessage: 'Acesso negado no OPCEnum (0x80070005). Informe credenciais.',
          errorCode: 'E_ACCESSDENIED',
        },
      ],
      servers: [
        {
          id: 'ua-1',
          protocol: 'opcUa',
          name: 'Kepware UA Gateway',
          host: '10.20.30.40',
          endpointOrProgId: 'opc.tcp://10.20.30.40:49320',
          clsid: null,
          applicationUri: 'urn:kepware:ua',
          opcSpecifications: ['OPC UA 1.05'],
          endpoints: [
            {
              endpointUrl: 'opc.tcp://10.20.30.40:49320',
              securityMode: 'signAndEncrypt',
              securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
              securityPolicyName: 'Basic256Sha256',
              userTokenTypes: ['anonymous', 'userName'],
              securityLevel: 2,
            },
          ],
          requiresCredentialsHint: false,
          description: 'Gateway OPC UA da Linha 01',
        },
        {
          id: 'da-1',
          protocol: 'opcDa',
          name: 'Matrikon Simulation DA',
          host: '10.20.30.40',
          endpointOrProgId: 'Matrikon.OPC.Simulation.1',
          clsid: '{F8582CF2-88FB-11D0-B850-00C0F0104305}',
          applicationUri: null,
          opcSpecifications: ['OPC DA 2.05A', 'OPC DA 3.0'],
          endpoints: [],
          requiresCredentialsHint: true,
          description: 'Simulador clássico de tags DA',
        },
      ],
    };

    const createdSession: ServerSession = {
      sessionId: 'sess-ua-1',
      displayName: 'Kepware UA Gateway',
      protocol: 'opcUa',
      host: '10.20.30.40',
      endpointOrProgId: 'opc.tcp://10.20.30.40:49320',
      state: 'connected',
      connectedAtUtc: '2026-12-10T13:01:00Z',
      lastError: null,
      diagnosticHint: null,
      securitySummary: 'SignAndEncrypt / Basic256Sha256',
    };

    let capturedConnectBody: Record<string, unknown> | null = null;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions' && (!init?.method || init.method === 'GET')) {
        return jsonResponse([]);
      }
      if (url === '/api/scan' && init?.method === 'POST') {
        expect(init.credentials).toBe('include');
        const headers = new Headers(init.headers);
        expect(headers.get('X-Requested-With')).toBe('IaOpcClient');
        return jsonResponse(scanResponse);
      }
      if (url === '/api/sessions' && init?.method === 'POST') {
        expect(init.credentials).toBe('include');
        const headers = new Headers(init.headers);
        expect(headers.get('X-Requested-With')).toBe('IaOpcClient');
        capturedConnectBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse(createdSession);
      }
      if (url === '/api/browse' && init?.method === 'POST') {
        const browseRes: BrowseResponse = {
          sessionId: 'sess-ua-1',
          parentNodeId: null,
          nodes: [],
          continuationPoint: null,
        };
        return jsonResponse(browseRes);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Scanner de IP/i })).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/IP ou Hostname alvo/i), '10.20.30.40');
    await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));

    // Protocol summary & OPCEnum access-denied suggestion visible
    await waitFor(() => {
      expect(screen.getByText('Kepware UA Gateway')).toBeInTheDocument();
    });
    expect(screen.getByText('Matrikon Simulation DA')).toBeInTheDocument();
    expect(screen.getByText(/Gateway OPC UA da Linha 01/i)).toBeInTheDocument();
    expect(screen.getByText(/Acesso negado no OPCEnum/i)).toBeInTheDocument();

    // Protocol filter works
    await user.click(screen.getByRole('button', { name: /OPC DA \(1\)/i }));
    expect(screen.queryByText('Kepware UA Gateway')).not.toBeInTheDocument();
    expect(screen.getByText('Matrikon Simulation DA')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Todos \(2\)/i }));
    expect(screen.getByText('Kepware UA Gateway')).toBeInTheDocument();

    // Open Connect modal on first row (OPC UA)
    const connectButtons = screen.getAllByRole('button', { name: /^Conectar$/i });
    await user.click(connectButtons[0]);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: /Conectar a Kepware UA Gateway/i })).toBeInTheDocument();

    // Safe default: autoAcceptUntrustedCertificate must be unchecked (false)
    const autoAcceptCheckbox = within(dialog).getByLabelText(
      /Aceitar automaticamente certificado não confiável/i,
    );
    expect(autoAcceptCheckbox).not.toBeChecked();

    await user.click(within(dialog).getByRole('button', { name: /Conectar servidor/i }));

    // Navigates straight to Explorer and shows connected session
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Servidores & Explorer/i })).toBeInTheDocument();
    });
    expect(capturedConnectBody).toMatchObject({
      protocol: 'opcUa',
      host: '10.20.30.40',
      endpointOrProgId: 'opc.tcp://10.20.30.40:49320',
      autoAcceptUntrustedCertificate: false,
    });
    expect(screen.getByText('SignAndEncrypt / Basic256Sha256')).toBeInTheDocument();
  });

  it('browses Explorer tree, reads and subscribes tag, preserves Uncertain value in Monitoring, and exports CSV/TSV', async () => {
    const user = userEvent.setup();

    const activeSession: ServerSession = {
      sessionId: 'sess-da-1',
      displayName: 'Planta DA',
      protocol: 'opcDa',
      host: '192.168.1.20',
      endpointOrProgId: 'Matrikon.OPC.Simulation.1',
      state: 'connected',
      connectedAtUtc: '2026-12-10T13:00:00Z',
      lastError: null,
      diagnosticHint: null,
      securitySummary: 'DCOM PacketIntegrity',
    };

    const uncertainValue: TagValue = {
      sessionId: 'sess-da-1',
      nodeId: 'Line1.Temp',
      displayName: 'Temperatura Reator',
      value: '78.45',
      rawType: 'Double',
      quality: 'uncertain',
      statusCode: 'UncertainSubNormal',
      sourceTimestampUtc: '2026-12-10T13:05:10.000Z',
      serverTimestampUtc: '2026-12-10T13:05:10.100Z',
      protocol: 'opcDa',
    };

    let unsubscribedCalled = false;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([activeSession]);
      if (url === '/api/browse' && init?.method === 'POST') {
        const req = JSON.parse(String(init.body)) as { nodeId?: string | null };
        if (!req.nodeId) {
          return jsonResponse({
            sessionId: 'sess-da-1',
            parentNodeId: null,
            nodes: [
              {
                nodeId: 'Line1',
                displayName: 'Linha 01',
                browseName: 'Line1',
                nodeClass: 'branch',
                dataType: null,
                accessLevel: null,
                hasChildren: true,
                description: 'Grupo Linha 01',
              },
            ],
            continuationPoint: null,
          } satisfies BrowseResponse);
        }
        return jsonResponse({
          sessionId: 'sess-da-1',
          parentNodeId: 'Line1',
          nodes: [
            {
              nodeId: 'Line1.Temp',
              displayName: 'Temperatura Reator',
              browseName: 'Temp',
              nodeClass: 'leaf',
              dataType: 'Double',
              accessLevel: 'Read',
              hasChildren: false,
              description: 'Sensor PT100',
            },
          ],
          continuationPoint: null,
        } satisfies BrowseResponse);
      }
      if (url === '/api/monitoring/read' && init?.method === 'POST') {
        return jsonResponse([uncertainValue]);
      }
      if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
        return jsonResponse({
          sessionId: 'sess-da-1',
          subscribedNodeIds: ['Line1.Temp'],
        });
      }
      if (url === '/api/monitoring/unsubscribe' && init?.method === 'POST') {
        unsubscribedCalled = true;
        return jsonResponse({
          sessionId: 'sess-da-1',
          unsubscribedNodeIds: ['Line1.Temp'],
        });
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // Mock URL.createObjectURL / revokeObjectURL for download trigger
    const createObjectUrlSpy = vi.fn(() => 'blob:mock-csv');
    const revokeObjectUrlSpy = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: createObjectUrlSpy,
      revokeObjectURL: revokeObjectUrlSpy,
    }));

    render(<App initialSection="explorer" />);

    await waitFor(() => {
      expect(screen.getByText('Linha 01')).toBeInTheDocument();
    });

    // Expand branch on demand
    await user.click(screen.getByRole('button', { name: /Expandir Linha 01/i }));
    await waitFor(() => {
      expect(screen.getByText('Temperatura Reator')).toBeInTheDocument();
    });

    // Select leaf node and read immediately
    await user.click(screen.getByRole('button', { name: /Temperatura Reator/i }));
    expect(screen.getByTestId('explorer-node-id')).toHaveTextContent('Line1.Temp');

    await user.click(screen.getByRole('button', { name: /Ler agora/i }));
    await waitFor(() => {
      expect(screen.getByTestId('explorer-node-value')).toHaveTextContent('78.45');
    });

    // Add to Monitoring (starts in Parado without auto-subscribing) and jump to Monitoring
    await user.click(screen.getByRole('button', { name: /Monitorar em tempo real/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Abrir Monitoramento/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Abrir Monitoramento/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /Monitoramento \(UA \/ DA\)/i })).toBeInTheDocument();
    });

    // Click Iniciar to subscribe and fetch live/initial values
    await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));

    // Uncertain value MUST be preserved and shown with Uncertain badge
    await waitFor(() => {
      expect(screen.getByText('78.45')).toBeInTheDocument();
    });
    expect(screen.getByText('Uncertain')).toBeInTheDocument();

    // CSV/TSV export buttons enabled and trigger download
    const csvBtn = screen.getByRole('button', { name: /Exportar CSV/i });
    expect(csvBtn).not.toBeDisabled();
    await user.click(csvBtn);
    expect(createObjectUrlSpy).toHaveBeenCalled();

    // Verify RFC-4180 + UTF-8 BOM export formatting directly
    const monitoredSample: MonitoredTagItem[] = [
      {
        key: 'sess-da-1::Line1.Temp',
        sessionId: 'sess-da-1',
        sessionDisplayName: 'Planta "A", Setor 1',
        nodeId: 'Line1.Temp',
        displayName: 'Temperatura Reator',
        protocol: 'opcDa',
        samplingIntervalMs: 1000,
        latestValue: uncertainValue,
      },
    ];
    const csvOutput = buildMonitoringExport(monitoredSample, ',', 'utc');
    expect(csvOutput.startsWith('\uFEFF')).toBe(true);
    expect(csvOutput).toContain('"Planta ""A"", Setor 1"');
    expect(csvOutput).toContain('78.45,uncertain,UncertainSubNormal');
    expect(csvOutput).toContain('2026-12-10T13:05:10.000Z');

    // Unsubscribe tag via row selection + toolbar trash button + modal confirmation
    await user.click(screen.getByLabelText(/Selecionar tag Line1\.Temp/i));
    await user.click(screen.getByRole('button', { name: /Remover \(1\)/i }));
    const removeDialog = screen.getByRole('dialog');
    await user.click(
      within(removeDialog).getByRole('button', { name: /Remover selecionadas/i }),
    );
    await waitFor(() => {
      expect(unsubscribedCalled).toBe(true);
    });
  });

  it('manages OPC UA PKI certificates: own export, trust rejected certificate, and regenerate', async () => {
    const user = userEvent.setup();

    let certs: CertificateInfo[] = [
      {
        thumbprint: 'AAA111BBB222',
        subject: 'CN=IA OPC Client, O=Planta',
        issuer: 'CN=IA OPC Client, O=Planta',
        notBeforeUtc: '2026-01-01T00:00:00Z',
        notAfterUtc: '2030-01-01T00:00:00Z',
        store: 'own',
        applicationUri: 'urn:ia-opc-client:v2',
      },
      {
        thumbprint: 'REJ999888',
        subject: 'CN=PLC-Linha02',
        issuer: 'CN=PLC-Linha02',
        notBeforeUtc: '2026-01-01T00:00:00Z',
        notAfterUtc: '2028-01-01T00:00:00Z',
        store: 'rejected',
        applicationUri: 'urn:plc:linha02',
      },
    ];

    let exportedDer = false;
    let trustedPayload: Record<string, unknown> | null = null;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([]);
      if (url === '/api/certificates') return jsonResponse(certs);
      if (url === '/api/certificates/own/export?format=der') {
        exportedDer = true;
        return new Response(new Uint8Array([48, 130, 1, 10]), {
          status: 200,
          headers: {
            'Content-Type': 'application/pkix-cert',
            'Content-Disposition': 'attachment; filename="ia-opc-client.der"',
          },
        });
      }
      if (url === '/api/certificates/trust' && init?.method === 'POST') {
        trustedPayload = JSON.parse(String(init.body)) as Record<string, unknown>;
        certs = certs.map((c) =>
          c.thumbprint === 'REJ999888' ? { ...c, store: 'trusted' } : c,
        );
        return jsonResponse({ ok: true });
      }
      if (url === '/api/certificates/own/regenerate' && init?.method === 'POST') {
        const regenerated: CertificateInfo = {
          ...certs[0],
          thumbprint: 'NEW999THUMBPRINT',
        };
        certs = [regenerated, ...certs.slice(1)];
        return jsonResponse(regenerated);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: vi.fn(() => 'blob:mock-der'),
      revokeObjectURL: vi.fn(),
    }));

    render(<App initialSection="certificates" />);

    await waitFor(() => {
      expect(screen.getByText('AAA111BBB222')).toBeInTheDocument();
    });

    // Export .DER
    await user.click(screen.getByRole('button', { name: /Exportar \.DER/i }));
    await waitFor(() => {
      expect(exportedDer).toBe(true);
    });

    // Switch to Rejected tab and trust the rejected certificate
    await user.click(screen.getByRole('tab', { name: /Rejeitados/i }));
    expect(screen.getByText('CN=PLC-Linha02')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Confiar$/i }));
    await waitFor(() => {
      expect(trustedPayload).toEqual({ thumbprint: 'REJ999888', action: 'trust' });
    });

    // Regenerate own certificate via confirmation modal
    await user.click(screen.getByRole('button', { name: /^Regenerar$/i }));
    const confirmDialog = screen.getByRole('dialog');
    await user.click(
      within(confirmDialog).getByRole('button', { name: /Confirmar regeneração/i }),
    );
    await waitFor(() => {
      expect(screen.getByText('NEW999THUMBPRINT')).toBeInTheDocument();
    });
  });

  it('runs DCOM Assistant diagnostics for target IP, renders TCP/DLLs/KB5004442/checklist and PowerShell script', async () => {
    const user = userEvent.setup();

    const diagResponse: DcomDiagnosticsResponse = {
      os: 'Windows 11 Enterprise',
      isWindows: true,
      dcomSupported: true,
      regFreeComStatus: 'Reg-Free COM ativo (3/3 DLLs)',
      comDlls: [
        { name: 'opcproxy.dll', inPortableCom: true, inSystem: true, status: 'OK' },
        { name: 'opccomn_ps.dll', inPortableCom: true, inSystem: false, status: 'Portable' },
        { name: 'opcae_ps.dll', inPortableCom: true, inSystem: false, status: 'Portable' },
      ],
      opcEnumServiceStatus: 'Running',
      kb5004442Level: 'PacketIntegrity (Enforced)',
      targetHost: '192.168.50.10',
      tcpChecks: [
        { port: 135, service: 'RPC/DCOM Endpoint Mapper', reachable: true, latencyMs: 4, error: null },
        { port: 4840, service: 'OPC UA', reachable: true, latencyMs: 6, error: null },
      ],
      workerExecutablePath: 'D:\\Portable\\IaOpcClient\\OpcClassicWorker.exe',
      portableComDirectory: 'D:\\Portable\\IaOpcClient\\com',
      generatedFirewallScript: 'New-NetFirewallRule -DisplayName "IA OPC DCOM 135" -Protocol TCP -LocalPort 135 -Action Allow',
      checklist: [
        {
          id: 'step-1',
          title: 'Habilitar RPC/DCOM na porta 135',
          scope: 'Servidor Remoto',
          description: 'Permita tráfego TCP 135 e portas dinâmicas DCOM.',
          command: 'Test-NetConnection 192.168.50.10 -Port 135',
        },
      ],
    };

    const requests: unknown[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([]);
      if (url === '/api/diagnostics/dcom' && init?.method === 'POST') {
        requests.push(JSON.parse(String(init.body)));
        return jsonResponse(diagResponse);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="dcom" />);

    await waitFor(() => {
      expect(screen.getByText('opcproxy.dll')).toBeInTheDocument();
    });

    // Clear read-only notice present
    expect(
      screen.getByText(/nunca altera o Windows, o registro COM\/DCOM ou o firewall sozinho/i),
    ).toBeInTheDocument();

    // Run targeted diagnostic for IP
    await user.type(screen.getByLabelText(/IP ou Hostname alvo/i), '192.168.50.10');
    await user.click(screen.getByRole('button', { name: /Executar diagnóstico/i }));

    await waitFor(() => {
      expect(requests.length).toBeGreaterThanOrEqual(2);
    });
    expect(requests[requests.length - 1]).toMatchObject({
      targetHost: '192.168.50.10',
    });

    expect(screen.getByText('RPC/DCOM Endpoint Mapper')).toBeInTheDocument();
    expect(screen.getByText('PacketIntegrity (Enforced)')).toBeInTheDocument();

    // Switch to Checklist tab
    await user.click(screen.getByRole('tab', { name: /Checklist/i }));
    expect(screen.getByText('Habilitar RPC/DCOM na porta 135')).toBeInTheDocument();

    // Switch to Script PowerShell tab
    await user.click(screen.getByRole('tab', { name: /Script PowerShell/i }));
    expect(screen.getByTestId('dcom-firewall-script')).toHaveTextContent(
      'New-NetFirewallRule -DisplayName "IA OPC DCOM 135"',
    );
  });

  it('subscribes to OPC A&E alarms, loads history, filters by severity/search, and formats alarm CSV', async () => {
    const user = userEvent.setup();

    const aeSession: ServerSession = {
      sessionId: 'sess-ae-1',
      displayName: 'Alarmes Caldeira',
      protocol: 'opcAe',
      host: '192.168.50.10',
      endpointOrProgId: 'Matrikon.OPC.AE.1',
      state: 'connected',
      connectedAtUtc: '2026-12-10T13:00:00Z',
      lastError: null,
      diagnosticHint: null,
      securitySummary: 'DCOM PacketIntegrity',
    };

    const alarmEvents: AlarmEvent[] = [
      {
        eventId: 'ev-1',
        sessionId: 'sess-ae-1',
        source: 'Caldeira.Pressao',
        area: 'Utilidades',
        message: 'Pressão acima do limite HIHI',
        severity: 850,
        eventType: 'condition',
        eventCategory: 'Level',
        conditionName: 'HIHI',
        subConditionName: 'Critical',
        active: true,
        acknowledged: false,
        quality: 'good',
        occurredAtUtc: '2026-12-10T13:10:00Z',
        cookie: 'c1',
      },
      {
        eventId: 'ev-2',
        sessionId: 'sess-ae-1',
        source: 'Bomba.Status',
        area: 'Utilidades',
        message: 'Bomba ligada normalmente',
        severity: 200,
        eventType: 'simple',
        eventCategory: 'Info',
        conditionName: null,
        subConditionName: null,
        active: null,
        acknowledged: null,
        quality: 'good',
        occurredAtUtc: '2026-12-10T13:09:00Z',
        cookie: null,
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([aeSession]);
      if (url === '/api/alarms/subscribe' && init?.method === 'POST') {
        return jsonResponse({ sessionId: 'sess-ae-1', subscribed: true });
      }
      if (url === '/api/alarms/sess-ae-1') {
        return jsonResponse(alarmEvents);
      }
      if (url === '/api/alarms/unsubscribe' && init?.method === 'POST') {
        return jsonResponse({ sessionId: 'sess-ae-1', unsubscribed: true });
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="alarms" />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Assinar alarmes/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Assinar alarmes/i }));

    await waitFor(() => {
      expect(screen.getByText(/Pressão acima do limite HIHI/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/Bomba ligada normalmente/i)).toBeInTheDocument();

    // Filter severity >= 700 hides low-severity event
    await user.selectOptions(screen.getByLabelText(/Sev\. ≥/i), '700');
    expect(screen.getByText(/Pressão acima do limite HIHI/i)).toBeInTheDocument();
    expect(screen.queryByText(/Bomba ligada normalmente/i)).not.toBeInTheDocument();

    // CSV export format check
    const csv = buildAlarmsExport(alarmEvents, 'utc');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('Caldeira.Pressao');
    expect(csv).toContain('850,condition');
  });

  it('neutralizes CSV/TSV formula injection while preserving pure signed numeric values', () => {
    // Formula prefixes neutralized before RFC-4180 quoting
    expect(escapeDelimitedField('=CMD("calc", 1)', ',')).toBe('"\'=CMD(""calc"", 1)"');
    expect(escapeDelimitedField('=CMD(1)', ',')).toBe("'=CMD(1)");
    expect(escapeDelimitedField('+1+1', ',')).toBe("'+1+1");
    expect(escapeDelimitedField('@SUM(A1)', ',')).toBe("'@SUM(A1)");
    expect(escapeDelimitedField('-A1', ',')).toBe("'-A1");
    expect(escapeDelimitedField('\t=1+1', '\t')).toBe('"\'\t=1+1"');
    expect(escapeDelimitedField('\r=1+1', ',')).toBe('"\'\r=1+1"');

    // Pure signed numeric measurements MUST be preserved without apostrophe
    expect(escapeDelimitedField('-12.34', ',')).toBe('-12.34');
    expect(escapeDelimitedField(-12.34, ',')).toBe('-12.34');
    expect(escapeDelimitedField('+42.5', ',')).toBe('+42.5');
    expect(escapeDelimitedField('-1.5e-3', '\t')).toBe('-1.5e-3');
  });

  it('removes session and ignores late SessionStateChanged(disconnected) without creating zombie sessions', async () => {
    const user = userEvent.setup();

    const activeSession: ServerSession = {
      sessionId: 'sess-race-1',
      displayName: 'Servidor Temporário',
      protocol: 'opcUa',
      host: '10.0.0.10',
      endpointOrProgId: 'opc.tcp://10.0.0.10:4840',
      state: 'connected',
      connectedAtUtc: '2026-12-10T13:00:00Z',
      lastError: null,
      diagnosticHint: null,
      securitySummary: 'None',
    };

    let capturedHandlers: opcSignalR.OpcRealtimeHandlers | null = null;
    vi.spyOn(opcSignalR, 'createOpcRealtimeClient').mockImplementation((handlers) => {
      capturedHandlers = handlers;
      return {
        start: async () => {
          handlers.onStatusChanged('connected');
        },
        stop: async () => {
          handlers.onStatusChanged('disconnected');
        },
      };
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions' && (!init?.method || init.method === 'GET')) {
        return jsonResponse([activeSession]);
      }
      if (url === '/api/sessions/sess-race-1' && init?.method === 'DELETE') {
        return jsonResponse({ disconnected: true, sessionId: 'sess-race-1' });
      }
      if (url === '/api/browse' && init?.method === 'POST') {
        return jsonResponse({
          sessionId: 'sess-race-1',
          parentNodeId: null,
          nodes: [],
          continuationPoint: null,
        } satisfies BrowseResponse);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="explorer" />);

    await waitFor(() => {
      expect(screen.getByText('Servidor Temporário')).toBeInTheDocument();
    });

    // Disconnect locally via server ⋮ menu
    await user.click(
      screen.getByRole('button', { name: /Ações do servidor Servidor Temporário/i }),
    );
    await user.click(
      screen.getByRole('menuitem', { name: /Desconectar servidor/i }),
    );
    await waitFor(() => {
      expect(screen.getByText(/Sem conexões ativas/i)).toBeInTheDocument();
    });

    // Late SignalR SessionStateChanged(disconnected) arrives after local removal
    expect(capturedHandlers).not.toBeNull();
    act(() => {
      capturedHandlers!.onSessionStateChanged({
        ...activeSession,
        state: 'disconnected',
      });
    });

    // Must NOT re-insert as a zombie session
    expect(screen.queryByText('Servidor Temporário')).not.toBeInTheDocument();
    expect(screen.getByText(/Sem conexões ativas/i)).toBeInTheDocument();
  });

  it('shows synchronous batch-read note for OPC DA in ConnectServerModal without daUseAsync checkbox and sends daUseAsync: false', async () => {
    const user = userEvent.setup();
    let capturedConnectBody: Record<string, unknown> | null = null;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(WINDOWS_SYSTEM_INFO);
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions' && (!init?.method || init.method === 'GET')) {
        return jsonResponse([]);
      }
      if (url === '/api/sessions' && init?.method === 'POST') {
        capturedConnectBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({
          sessionId: 'sess-da-sync',
          displayName: 'DA Sync',
          protocol: 'opcDa',
          host: '10.0.0.25',
          endpointOrProgId: 'Matrikon.OPC.Simulation.1',
          state: 'connected',
          connectedAtUtc: '2026-12-10T14:00:00Z',
          lastError: null,
          diagnosticHint: null,
          securitySummary: 'DCOM Sync',
        } satisfies ServerSession);
      }
      if (url === '/api/browse' && init?.method === 'POST') {
        return jsonResponse({
          sessionId: 'sess-da-sync',
          parentNodeId: null,
          nodes: [],
          continuationPoint: null,
        } satisfies BrowseResponse);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Conexão manual/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /Conexão manual/i }));
    const dialog = screen.getByRole('dialog');

    await user.selectOptions(within(dialog).getByLabelText(/^Protocolo$/i), 'opcDa');

    // No misleading daUseAsync checkbox; informative note is displayed
    expect(within(dialog).queryByLabelText(/IOPCDataCallback/i)).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Leitura Síncrona em Lote/i)).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText(/IP ou Hostname/i), '10.0.0.25');
    await user.type(
      within(dialog).getByLabelText(/ProgID do Servidor/i),
      'Matrikon.OPC.Simulation.1',
    );
    await user.click(within(dialog).getByRole('button', { name: /Conectar servidor/i }));

    await waitFor(() => {
      expect(capturedConnectBody).not.toBeNull();
    });
    expect(capturedConnectBody).toMatchObject({
      protocol: 'opcDa',
      daUseAsync: false,
    });
  });
});
