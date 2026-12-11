import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpcRealtimeHandlers } from '../api/opcSignalR';
import App from '../App';
import type {
  AppLogEntry,
  AppLogListResponse,
  BrowseResponse,
  MonitoredTagItem,
  ServerSession,
  SystemInfo,
} from '../types/hub';
import {
  buildMonitoringClipboardTsv,
  buildMonitoringExport,
  buildTreeCsvExport,
  buildTreeJsonExport,
  type TreeJsonExportPayload,
} from '../utils/exportData';
import { collectRecursiveTreeNodes } from '../utils/treeTraversal';

let capturedRealtimeHandlers: OpcRealtimeHandlers | null = null;

vi.mock('../api/opcSignalR', () => ({
  createOpcRealtimeClient: vi.fn((handlers: OpcRealtimeHandlers) => {
    capturedRealtimeHandlers = handlers;
    return {
      start: async () => {
        handlers.onStatusChanged('connected');
      },
      stop: async () => {
        handlers.onStatusChanged('disconnected');
      },
    };
  }),
}));

function makeSystemInfo(): SystemInfo {
  return {
    appName: 'IA OPC Client',
    version: '2.0.0-test',
    os: 'Windows',
    osDescription: 'Microsoft Windows 11 Pro',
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
    dataDirectory: 'C:\\Portable\\IaOpcClient\\data',
    startedAtUtc: '2026-12-11T00:00:00Z',
  };
}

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

describe('IA OPC Client v2 — Logs ao vivo, Aviso A&E, Colunas Redimensionáveis, Sticky, Path e Busca nos Filhos', () => {
  beforeEach(() => {
    capturedRealtimeHandlers = null;
    try {
      window.localStorage?.removeItem('ia-opc-client-monitoring-col-widths');
    } catch {
      // ignore
    }
  });

  it('1. LogsView loads /api/logs, filters by level and search, appends live SignalR LogEntry (deduped), and clears via POST /api/logs/clear', async () => {
    const user = userEvent.setup();
    let clearCalled = false;

    const initialLogs: AppLogEntry[] = [
      {
        id: 1,
        timestampUtc: '2026-12-11T01:00:00Z',
        level: 'info',
        source: 'Hub',
        message: 'Hub inicializado em modo portátil.',
      },
      {
        id: 2,
        timestampUtc: '2026-12-11T01:00:05Z',
        level: 'warn',
        source: 'OpcDa',
        message: 'Timeout parcial ao consultar OPCEnum.',
      },
      {
        id: 3,
        timestampUtc: '2026-12-11T01:00:10Z',
        level: 'error',
        source: 'OpcUa',
        message: 'Certificado rejeitado pelo servidor UA.',
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([]);
      if (url.startsWith('/api/logs?') || url === '/api/logs') {
        return jsonResponse({
          entries: initialLogs,
          logDirectory: 'C:\\Portable\\IaOpcClient\\data\\logs',
          currentLogFile: 'C:\\Portable\\IaOpcClient\\data\\logs\\ia-opc-2026-12-11.log',
          totalBuffered: initialLogs.length,
        } satisfies AppLogListResponse);
      }
      if (url === '/api/logs/clear' && init?.method === 'POST') {
        clearCalled = true;
        return jsonResponse({
          cleared: true,
          totalBuffered: 1,
          entry: {
            id: 99,
            timestampUtc: '2026-12-11T01:05:00Z',
            level: 'info',
            source: 'Hub',
            message: 'Logs limpos pelo operador.',
          },
        });
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="scanner" />);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Logs$/i })).toBeInTheDocument();
    });

    // Navigate to Logs
    await user.click(screen.getByRole('button', { name: /^Logs$/i }));

    await waitFor(() => {
      expect(screen.getByText('Hub inicializado em modo portátil.')).toBeInTheDocument();
    });
    expect(screen.getByTestId('logs-file-path')).toHaveTextContent(
      'ia-opc-2026-12-11.log',
    );
    expect(screen.getByTestId('logs-table')).toHaveClass('data-table--sticky');

    // Receive live SignalR LogEntry (and duplicate id=4 to ensure deduplication)
    capturedRealtimeHandlers?.onLogEntry?.({
      id: 4,
      timestampUtc: '2026-12-11T01:01:00Z',
      level: 'error',
      source: 'WorkerClassic',
      message: 'Falha DCOM 0x80070005 ao conectar.',
    });
    capturedRealtimeHandlers?.onLogEntry?.({
      id: 4,
      timestampUtc: '2026-12-11T01:01:00Z',
      level: 'error',
      source: 'WorkerClassic',
      message: 'Falha DCOM 0x80070005 ao conectar.',
    });

    await waitFor(() => {
      expect(screen.getByText('Falha DCOM 0x80070005 ao conectar.')).toBeInTheDocument();
    });
    expect(screen.getAllByText('Falha DCOM 0x80070005 ao conectar.')).toHaveLength(1);

    // Filter by level "Erro"
    await user.click(screen.getByRole('button', { name: /^Erro$/i }));
    expect(screen.getByText('Certificado rejeitado pelo servidor UA.')).toBeInTheDocument();
    expect(screen.getByText('Falha DCOM 0x80070005 ao conectar.')).toBeInTheDocument();
    expect(screen.queryByText('Hub inicializado em modo portátil.')).not.toBeInTheDocument();

    // Filter by search text
    await user.type(screen.getByLabelText(/Buscar nos logs/i), '0x80070005');
    expect(screen.getByText('Falha DCOM 0x80070005 ao conectar.')).toBeInTheDocument();
    expect(screen.queryByText('Certificado rejeitado pelo servidor UA.')).not.toBeInTheDocument();

    // Reset filters and click Limpar
    await user.click(screen.getByRole('button', { name: /Limpar busca de logs/i }));
    await user.click(screen.getByRole('button', { name: /^Todos$/i }));
    await user.click(screen.getByRole('button', { name: /^Limpar$/i }));

    await waitFor(() => {
      expect(clearCalled).toBe(true);
      expect(screen.getByText('Logs limpos pelo operador.')).toBeInTheDocument();
    });
    expect(screen.queryByText('Falha DCOM 0x80070005 ao conectar.')).not.toBeInTheDocument();
  });

  it('2. Explorer shows neutral info notice for BrowseResponse.diagnosticMessage (OPC A&E without CreateAreaBrowser) and navigates to Alarms', async () => {
    const user = userEvent.setup();
    const aeSession: ServerSession = {
      sessionId: 'sess-ae-1',
      displayName: 'Matrikon OPC A&E',
      protocol: 'opcAe',
      host: '127.0.0.1',
      endpointOrProgId: 'Matrikon.OPC.Simulation.AE.1',
      state: 'connected',
      connectedAtUtc: '2026-12-11T01:00:00Z',
      lastError: null,
      diagnosticHint: null,
      securitySummary: 'DCOM',
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([aeSession]);
      if (url === '/api/browse' && init?.method === 'POST') {
        return jsonResponse({
          sessionId: aeSession.sessionId,
          parentNodeId: null,
          nodes: [],
          continuationPoint: null,
          diagnosticMessage:
            'Este servidor OPC A&E não suporta navegação hierárquica de áreas (CreateAreaBrowser). Use a aba Alarmes (A&E) para assinar eventos diretamente.',
        } satisfies BrowseResponse);
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="explorer" />);

    const notice = await screen.findByTestId('explorer-diagnostic-notice');
    expect(notice).toHaveClass('notice-banner--info');
    expect(notice).not.toHaveClass('notice-banner--danger');
    expect(notice).toHaveTextContent(/CreateAreaBrowser/i);

    await user.click(
      within(notice).getByRole('button', { name: /Abrir Alarmes \(A&E\)/i }),
    );
    expect(
      screen.getByRole('heading', { name: /Alarmes & Eventos \(OPC A&E\)/i }),
    ).toBeInTheDocument();
  });

  it('3. MonitoringView has fixed/sticky table layout and draggable column resize handles with min-width clamp and double-click reset', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([]);
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="monitoring" />);
    const table = await screen.findByTestId('monitoring-table');

    expect(table).toHaveClass('table-fixed', 'data-table--fixed', 'data-table--sticky');
    expect(screen.getByTestId('monitoring-table-scroll')).toHaveClass('table-scroll--fill');

    const nodeIdHandle = screen.getByTestId('col-resize-nodeId');
    expect(nodeIdHandle).toHaveAttribute('role', 'separator');
    expect(nodeIdHandle).toHaveAttribute('aria-valuenow', '260');

    // Drag right by +90px -> width becomes 350px
    fireEvent.mouseDown(nodeIdHandle, { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 290 });
    fireEvent.mouseUp(window);
    expect(nodeIdHandle).toHaveAttribute('aria-valuenow', '350');

    // Drag far left (-500px) -> clamped to minimum 80px
    fireEvent.mouseDown(nodeIdHandle, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 0 });
    fireEvent.mouseUp(window);
    expect(nodeIdHandle).toHaveAttribute('aria-valuenow', '80');

    // Double click restores default width (260px)
    fireEvent.doubleClick(nodeIdHandle);
    expect(nodeIdHandle).toHaveAttribute('aria-valuenow', '260');
  });

  it('3b. MonitoringView cleans up window resize listeners when unmounted mid-drag without errors or late updates', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([]);
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const removeListenerSpy = vi.spyOn(window, 'removeEventListener');
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const { unmount } = render(<App initialSection="monitoring" />);
    const nodeIdHandle = await screen.findByTestId('col-resize-nodeId');

    // Start dragging without releasing mouseup
    fireEvent.mouseDown(nodeIdHandle, { clientX: 200 });
    fireEvent.mouseMove(window, { clientX: 260 });
    expect(nodeIdHandle).toHaveAttribute('aria-valuenow', '320');

    removeListenerSpy.mockClear();

    // Unmount mid-drag -> all 5 window listeners must be removed immediately
    unmount();

    const removedEvents = removeListenerSpy.mock.calls.map(([ev]) => ev);
    expect(removedEvents).toEqual(
      expect.arrayContaining([
        'mousemove',
        'pointermove',
        'mouseup',
        'pointerup',
        'pointercancel',
      ]),
    );

    // Firing mousemove/mouseup after unmount must not throw or log React errors
    expect(() => {
      fireEvent.mouseMove(window, { clientX: 450 });
      fireEvent.mouseUp(window);
    }).not.toThrow();
    expect(errorSpy).not.toHaveBeenCalled();

    removeListenerSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('4. Path column is populated and formula-sanitized in Monitoring CSV/TSV/Excel exports and Explorer CSV/JSON exports', async () => {
    const monitored: MonitoredTagItem[] = [
      {
        key: 's1::ns=2;s=Sim.Int1',
        sessionId: 's1',
        sessionDisplayName: 'Prosys UA',
        nodeId: 'ns=2;s=Sim.Int1',
        displayName: 'Int1',
        tagPath: 'Simulation Items / Random / Int1',
        protocol: 'opcUa',
        samplingIntervalMs: 1000,
        paused: false,
        latestValue: {
          sessionId: 's1',
          nodeId: 'ns=2;s=Sim.Int1',
          displayName: 'Int1',
          value: '42',
          rawType: 'Int32',
          quality: 'good',
          statusCode: 'Good',
          sourceTimestampUtc: '2026-12-11T01:10:00Z',
          serverTimestampUtc: '2026-12-11T01:10:00Z',
          protocol: 'opcUa',
        },
      },
      {
        key: 's1::ns=2;s=FormulaTag',
        sessionId: 's1',
        sessionDisplayName: 'Prosys UA',
        nodeId: 'ns=2;s=FormulaTag',
        displayName: '=CMD()',
        tagPath: '=HYPERLINK("http://x") / Leaf',
        protocol: 'opcUa',
        samplingIntervalMs: 1000,
        paused: false,
        latestValue: null,
      },
    ];

    const csv = buildMonitoringExport(monitored, ',', 'utc');
    expect(csv).toContain('Session,Protocol,Path,NodeId,DisplayName,Value');
    expect(csv).toContain('Simulation Items / Random / Int1,ns=2;s=Sim.Int1');
    expect(csv).toContain('"\'=HYPERLINK(""http://x"") / Leaf"');

    const tsv = buildMonitoringExport(monitored, '\t', 'utc');
    expect(tsv).toContain('Session\tProtocol\tPath\tNodeId\tDisplayName');
    expect(tsv).toContain('Simulation Items / Random / Int1\tns=2;s=Sim.Int1');

    const excelTsv = buildMonitoringClipboardTsv(monitored, 'utc');
    const excelLines = excelTsv.split('\r\n');
    expect(excelLines[0]).toBe(
      'Protocolo\tServidor\tPath\tNodeId\tValor\tQualidade\tTimestamp\tTipo',
    );
    expect(excelLines[1]).toContain(
      'OPC UA\tProsys UA\tSimulation Items / Random / Int1\tns=2;s=Sim.Int1\t42\tgood',
    );
    expect(excelLines[2]).toContain('"\'=HYPERLINK(""http://x"") / Leaf"');

    // Explorer tree export CSV + JSON includes non-empty Path alongside ParentPath and NodeId
    const treeResult = await collectRecursiveTreeNodes({
      sessionId: 's1',
      rootNode: null,
      fetcher: async (req) => {
        if (req.nodeId === null) {
          return {
            sessionId: 's1',
            parentNodeId: null,
            continuationPoint: null,
            nodes: [
              {
                nodeId: 'F1',
                displayName: 'Simulation Items',
                browseName: 'Simulation Items',
                nodeClass: 'folder',
                dataType: null,
                accessLevel: null,
                hasChildren: true,
                description: null,
              },
            ],
          };
        }
        if (req.nodeId === 'F1') {
          return {
            sessionId: 's1',
            parentNodeId: 'F1',
            continuationPoint: null,
            nodes: [
              {
                nodeId: 'F2',
                displayName: 'Random',
                browseName: 'Random',
                nodeClass: 'folder',
                dataType: null,
                accessLevel: null,
                hasChildren: true,
                description: null,
              },
            ],
          };
        }
        return {
          sessionId: 's1',
          parentNodeId: 'F2',
          continuationPoint: null,
          nodes: [
            {
              nodeId: 'Random.Int1',
              displayName: 'Int1',
              browseName: 'Int1',
              nodeClass: 'leaf',
              dataType: 'Int16',
              accessLevel: 'Read',
              hasChildren: false,
              description: null,
            },
          ],
        };
      },
    });

    const leaf = treeResult.nodes.find((n) => n.nodeId === 'Random.Int1');
    expect(leaf?.path).toBe('Simulation Items / Random / Int1');
    expect(leaf?.parentPath).toBe('Simulation Items/Random');

    const treeCsv = buildTreeCsvExport('opcDa', 'Matrikon', treeResult.nodes);
    expect(treeCsv).toContain(
      'Protocol,Server,Path,ParentPath,NodeId,DisplayName',
    );
    expect(treeCsv).toContain(
      'OPCDA,Matrikon,Simulation Items / Random / Int1,Simulation Items/Random,Random.Int1',
    );

    const treeJson = JSON.parse(
      buildTreeJsonExport({
        protocol: 'opcDa',
        serverName: 'Matrikon',
        rootNodeId: null,
        truncated: false,
        nodes: treeResult.nodes,
      }),
    ) as TreeJsonExportPayload;
    expect(treeJson.nodes.every((n) => n.path.trim().length > 0)).toBe(true);
    expect(treeJson.nodes.find((n) => n.nodeId === 'Random.Int1')?.path).toBe(
      'Simulation Items / Random / Int1',
    );
  });

  it('5. Explorer filter finds cached children inside collapsed folders and "Buscar nos filhos" loads unopened subfolders', async () => {
    const user = userEvent.setup();
    const session: ServerSession = {
      sessionId: 'sess-search-1',
      displayName: 'Prosys Search',
      protocol: 'opcUa',
      host: '127.0.0.1',
      endpointOrProgId: 'opc.tcp://127.0.0.1:53530/OPCUA/SimulationServer',
      state: 'connected',
      connectedAtUtc: '2026-12-11T01:00:00Z',
      lastError: null,
      diagnosticHint: null,
      securitySummary: 'None',
    };

    const browsedParents: (string | null)[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([session]);
      if (url === '/api/browse' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { nodeId?: string | null };
        const parent = body.nodeId ?? null;
        browsedParents.push(parent);

        if (parent === null) {
          return jsonResponse({
            sessionId: session.sessionId,
            parentNodeId: null,
            continuationPoint: null,
            nodes: [
              {
                nodeId: 'ns=2;s=FolderA',
                displayName: 'Pasta A',
                browseName: 'PastaA',
                nodeClass: 'folder',
                dataType: null,
                accessLevel: null,
                hasChildren: true,
                description: null,
              },
              {
                nodeId: 'ns=2;s=FolderB',
                displayName: 'Pasta B Fechada',
                browseName: 'PastaB',
                nodeClass: 'folder',
                dataType: null,
                accessLevel: null,
                hasChildren: true,
                description: null,
              },
            ],
          } satisfies BrowseResponse);
        }

        if (parent === 'ns=2;s=FolderA') {
          return jsonResponse({
            sessionId: session.sessionId,
            parentNodeId: 'ns=2;s=FolderA',
            continuationPoint: null,
            nodes: [
              {
                nodeId: 'ns=2;s=FolderA.CachedLeaf',
                displayName: 'PressaoCaldeira',
                browseName: 'PressaoCaldeira',
                nodeClass: 'variable',
                dataType: 'Double',
                accessLevel: 'Read',
                hasChildren: false,
                description: null,
              },
            ],
          } satisfies BrowseResponse);
        }

        if (parent === 'ns=2;s=FolderB') {
          return jsonResponse({
            sessionId: session.sessionId,
            parentNodeId: 'ns=2;s=FolderB',
            continuationPoint: null,
            nodes: [
              {
                nodeId: 'ns=2;s=FolderB.DeepLeaf',
                displayName: 'TemperaturaTurbina',
                browseName: 'TemperaturaTurbina',
                nodeClass: 'variable',
                dataType: 'Double',
                accessLevel: 'Read',
                hasChildren: false,
                description: null,
              },
            ],
          } satisfies BrowseResponse);
        }
      }
      throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="explorer" />);

    await waitFor(() => {
      expect(screen.getByText('Pasta A')).toBeInTheDocument();
      expect(screen.getByText('Pasta B Fechada')).toBeInTheDocument();
    });

    // Expand Pasta A (loads PressaoCaldeira into cache), then COLLAPSE Pasta A
    await user.click(screen.getByRole('button', { name: /Expandir Pasta A/i }));
    await waitFor(() => {
      expect(screen.getByText('PressaoCaldeira')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /Recolher Pasta A/i }));
    expect(screen.queryByText('PressaoCaldeira')).not.toBeInTheDocument();

    // Instant filter finds cached child INSIDE collapsed Pasta A and auto-expands it!
    const filterInput = screen.getByLabelText(/Filtrar nós e filhos/i);
    await user.type(filterInput, 'Pressao');
    expect(screen.getByText('Pasta A')).toBeInTheDocument();
    expect(screen.getByText('PressaoCaldeira')).toBeInTheDocument();
    expect(screen.getByTestId('explorer-filter-count')).toHaveTextContent(
      /1 resultado encontrado/i,
    );

    // Clear filter via × button
    await user.click(screen.getByRole('button', { name: /Limpar filtro/i }));
    expect(filterInput).toHaveValue('');

    // Now search for a tag inside UNOPENED Pasta B Fechada and click "Buscar nos filhos"
    await user.type(filterInput, 'Turbina');
    expect(screen.queryByText('TemperaturaTurbina')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Buscar nos filhos/i }));
    await waitFor(() => {
      expect(screen.getByText('TemperaturaTurbina')).toBeInTheDocument();
    });
    expect(browsedParents).toContain('ns=2;s=FolderB');
    expect(screen.getByTestId('explorer-filter-count')).toHaveTextContent(
      /1 resultado encontrado/i,
    );
  });
});
