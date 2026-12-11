import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from '../App';
import * as opcSignalR from '../api/opcSignalR';
import type {
  BrowseRequest,
  BrowseResponse,
  DcomDiagnosticsResponse,
  IpScanResponse,
  MonitoredTagItem,
  ServerSession,
  SystemInfo,
  TagValue,
} from '../types/hub';
import {
  buildMonitoringClipboardTsv,
  buildTreeCsvExport,
  buildTreeJsonExport,
  type TreeJsonExportPayload,
} from '../utils/exportData';
import { mergeUaPorts, parseScanTarget } from '../utils/scanTarget';
import { collectRecursiveTreeNodes } from '../utils/treeTraversal';

function makeSystemInfo(
  workerStatus: SystemInfo['workerClassic']['status'] = 'running',
): SystemInfo {
  return {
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
      status: workerStatus,
    },
    dataDirectory: 'D:\\Portable\\IaOpcClient\\data',
    startedAtUtc: '2026-12-10T12:00:00Z',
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

describe('IA OPC Client v2 — Melhorias de UX e Refinamento Visual', () => {
  describe('1. Scanner URL / host:port parsing e opções avançadas recolhíveis', () => {
    it('parses opc.tcp://plc-host-01:48450, path, host:port, IPv6 and rejects non-OPC schemes', () => {
      const opcUrl = parseScanTarget('opc.tcp://plc-host-01:48450');
      expect(opcUrl).toMatchObject({
        valid: true,
        host: 'plc-host-01',
        requestHost: 'plc-host-01',
        port: 48450,
        path: null,
        hasOpcTcpScheme: true,
      });

      const opcUrlWithPath = parseScanTarget(
        'opc.tcp://plc-host-01:48450/UA/PlantServer',
      );
      expect(opcUrlWithPath).toMatchObject({
        valid: true,
        host: 'plc-host-01',
        requestHost: 'opc.tcp://plc-host-01:48450/UA/PlantServer',
        port: 48450,
        path: '/UA/PlantServer',
        hasOpcTcpScheme: true,
      });

      const hostPort = parseScanTarget('plc-host-01:48450');
      expect(hostPort).toMatchObject({
        valid: true,
        host: 'plc-host-01',
        requestHost: 'plc-host-01',
        port: 48450,
        hasOpcTcpScheme: false,
      });

      const ipv6Port = parseScanTarget('[::1]:48450');
      expect(ipv6Port).toMatchObject({
        valid: true,
        host: '::1',
        requestHost: '::1',
        port: 48450,
      });

      const httpBad = parseScanTarget('http://plc-host-01:8080');
      expect(httpBad.valid).toBe(false);
      expect(httpBad.isUnsupportedScheme).toBe(true);
      expect(httpBad.error).toMatch(/não é suportado/i);

      const badPort = parseScanTarget('plc-host-01:99999');
      expect(badPort.valid).toBe(false);
      expect(badPort.error).toMatch(/Porta inválida/i);

      expect(mergeUaPorts(48450, [4840, 48450, 4841])).toEqual([
        48450,
        4840,
        4841,
      ]);
    });

    it('keeps advanced options collapsed by default, shows real-time hint, blocks http:// inline, and merges port into POST /api/scan', async () => {
      const user = userEvent.setup();
      const scanPayloads: Record<string, unknown>[] = [];

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([]);
          if (url === '/api/scan' && init?.method === 'POST') {
            scanPayloads.push(
              JSON.parse(String(init.body)) as Record<string, unknown>,
            );
            return jsonResponse({
              host: 'plc-host-01',
              scannedAtUtc: '2026-12-10T15:00:00Z',
              durationMs: 110,
              servers: [],
              protocolResults: [],
            } satisfies IpScanResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="scanner" />);
      await waitFor(() => {
        expect(screen.getByLabelText(/IP ou Hostname alvo/i)).toBeInTheDocument();
      });

      // Advanced options (Ports / Credentials) collapsed by default
      expect(screen.queryByLabelText(/Portas OPC UA/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/Usuário/i)).not.toBeInTheDocument();

      // Clean TopBar: no OS or protocol pills in header
      const header = screen.getByRole('banner');
      expect(within(header).queryByText(/Windows \/ X64/i)).not.toBeInTheDocument();
      expect(within(header).queryByText('OPC UA')).not.toBeInTheDocument();

      // Grouped Sidebar: OPERAÇÃO and SISTEMA
      const sidebar = screen.getByLabelText('Navegação do workbench');
      expect(within(sidebar).getByText('OPERAÇÃO')).toBeInTheDocument();
      expect(within(sidebar).getByText('SISTEMA')).toBeInTheDocument();

      const targetInput = screen.getByLabelText(/IP ou Hostname alvo/i);

      // Non-OPC scheme shows inline error immediately and blocks submission
      await user.type(targetInput, 'http://192.168.10.50:80');
      expect(screen.getByRole('alert')).toHaveTextContent(
        /Esquema "http:\/\/" não é suportado/i,
      );
      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
      expect(scanPayloads).toHaveLength(0);

      // Valid opc.tcp://host:port shows real-time hint and merges port at the front of uaPorts
      await user.clear(targetInput);
      await user.type(targetInput, 'opc.tcp://plc-host-01:48450');
      expect(
        within(screen.getByRole('main')).getByRole('status'),
      ).toHaveTextContent(
        'Detectado host plc-host-01 · porta OPC UA 48450 incluída no scan',
      );

      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
      await waitFor(() => {
        expect(scanPayloads).toHaveLength(1);
      });
      expect(scanPayloads[0]).toMatchObject({
        host: 'plc-host-01',
        uaPorts: [48450, 4840, 4841, 4843, 49320, 53530],
      });

      // Expanding advanced options reveals ports & credentials
      await user.click(
        screen.getByRole('button', {
          name: /Opções avançadas \(Portas \/ Credenciais\)/i,
        }),
      );
      expect(screen.getByLabelText(/Portas OPC UA/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/Usuário/i)).toBeInTheDocument();

      // Explicit path is preserved in host payload so backend can also probe it
      await user.clear(targetInput);
      await user.type(targetInput, 'opc.tcp://plc-host-01:48450/UA/Custom');
      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
      await waitFor(() => {
        expect(scanPayloads).toHaveLength(2);
      });
      expect(scanPayloads[1]).toMatchObject({
        host: 'opc.tcp://plc-host-01:48450/UA/Custom',
        uaPorts: [48450, 4840, 4841, 4843, 49320, 53530],
      });
    });
  });

  describe('2. Menu de contexto na árvore do Explorer + Monitoramento iniciando em Parado', () => {
    it('adds direct and recursive leaf tags in STOP state WITHOUT calling /api/monitoring/subscribe until Iniciar is clicked', async () => {
      const user = userEvent.setup();

      const uaSession: ServerSession = {
        sessionId: 'sess-ua-ctx',
        displayName: 'PLC Planta 01',
        protocol: 'opcUa',
        host: '10.0.0.5',
        endpointOrProgId: 'opc.tcp://10.0.0.5:4840',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'None',
      };

      const subscribedBatches: string[][] = [];
      const readBatches: string[][] = [];

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([uaSession]);
          if (url === '/api/browse' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as BrowseRequest;
            if (!req.nodeId) {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: null,
                nodes: [
                  {
                    nodeId: 'ns=2;s=Line1',
                    displayName: 'Linha 01',
                    browseName: 'Line1',
                    nodeClass: 'folder',
                    dataType: null,
                    accessLevel: null,
                    hasChildren: true,
                    description: 'Pasta raiz da linha',
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            if (req.nodeId === 'ns=2;s=Line1') {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: 'ns=2;s=Line1',
                nodes: [
                  {
                    nodeId: 'ns=2;s=Line1.Temp',
                    displayName: 'Temperatura',
                    browseName: 'Temp',
                    nodeClass: 'variable',
                    dataType: 'Double',
                    accessLevel: 'CurrentRead',
                    hasChildren: false,
                    description: null,
                  },
                  {
                    nodeId: 'ns=2;s=Line1.Sub',
                    displayName: 'Subestação',
                    browseName: 'Sub',
                    nodeClass: 'folder',
                    dataType: null,
                    accessLevel: null,
                    hasChildren: true,
                    description: null,
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            if (req.nodeId === 'ns=2;s=Line1.Sub') {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: 'ns=2;s=Line1.Sub',
                nodes: [
                  {
                    nodeId: 'ns=2;s=Line1.Sub.Press',
                    displayName: 'Pressão',
                    browseName: 'Press',
                    nodeClass: 'variable',
                    dataType: 'Float',
                    accessLevel: 'CurrentRead',
                    hasChildren: false,
                    description: null,
                  },
                  // Cycle back to parent folder must be ignored cleanly
                  {
                    nodeId: 'ns=2;s=Line1',
                    displayName: 'Linha 01 (ciclo)',
                    browseName: 'Line1',
                    nodeClass: 'folder',
                    dataType: null,
                    accessLevel: null,
                    hasChildren: true,
                    description: null,
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            return jsonResponse({
              sessionId: uaSession.sessionId,
              parentNodeId: req.nodeId,
              nodes: [],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as { nodeIds: string[] };
            subscribedBatches.push(req.nodeIds);
            return jsonResponse({
              sessionId: uaSession.sessionId,
              subscribedNodeIds: req.nodeIds,
            });
          }
          if (url === '/api/monitoring/read' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as { nodeIds: string[] };
            readBatches.push(req.nodeIds);
            return jsonResponse(
              req.nodeIds.map(
                (id): TagValue => ({
                  sessionId: uaSession.sessionId,
                  nodeId: id,
                  displayName: id,
                  value: '42.5',
                  rawType: 'Double',
                  quality: 'good',
                  statusCode: 'Good',
                  sourceTimestampUtc: '2026-12-10T15:01:00Z',
                  serverTimestampUtc: '2026-12-10T15:01:00Z',
                  protocol: 'opcUa',
                }),
              ),
            );
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="explorer" />);

      await waitFor(() => {
        expect(screen.getByText('Linha 01')).toBeInTheDocument();
      });

      const folderRow = screen.getByText('Linha 01').closest('.tree-row')!;
      fireEvent.contextMenu(folderRow, { clientX: 120, clientY: 160 });

      // Escape closes context menu
      expect(screen.getByRole('menu')).toBeInTheDocument();
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();

      // Monitor direct children -> adds Line1.Temp in Parado WITHOUT calling subscribe!
      fireEvent.contextMenu(folderRow, { clientX: 120, clientY: 160 });
      await user.click(
        screen.getByRole('menuitem', {
          name: /Monitorar filhos diretos \(tags\)/i,
        }),
      );

      await waitFor(() => {
        expect(
          screen.getByText(
            /1 tag\(s\) direta\(s\) adicionada\(s\) ao Monitoramento \(Parado — clique em Iniciar para ler\)/i,
          ),
        ).toBeInTheDocument();
      });
      expect(subscribedBatches).toHaveLength(0);

      // Monitor recursively -> adds Line1.Sub.Press too (anti-cycle) still WITHOUT calling subscribe!
      fireEvent.contextMenu(folderRow, { clientX: 120, clientY: 160 });
      await user.click(
        screen.getByRole('menuitem', {
          name: /Monitorar pasta recursivamente/i,
        }),
      );

      await waitFor(() => {
        expect(
          screen.getByText(/Parado — clique em Iniciar para ler.*2 encontrada\(s\)/i),
        ).toBeInTheDocument();
      });
      expect(subscribedBatches).toHaveLength(0);

      // Read direct children works on-demand
      fireEvent.contextMenu(folderRow, { clientX: 120, clientY: 160 });
      await user.click(
        screen.getByRole('menuitem', { name: /Ler filhos agora/i }),
      );
      await waitFor(() => {
        expect(readBatches).toEqual([['ns=2;s=Line1.Temp']]);
      });

      // Open Monitoring -> still Parado, 0 subscribe calls so far, folders excluded
      await user.click(screen.getByRole('button', { name: /^Monitoramento\b/i }));
      expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
        'Parado',
      );
      expect(screen.getByText('ns=2;s=Line1.Temp')).toBeInTheDocument();
      expect(screen.getByText('ns=2;s=Line1.Sub.Press')).toBeInTheDocument();
      expect(screen.queryByText('ns=2;s=Line1')).not.toBeInTheDocument();
      expect(screen.queryByText('ns=2;s=Line1.Sub')).not.toBeInTheDocument();
      expect(subscribedBatches).toHaveLength(0);

      // Click Iniciar -> NOW calls POST /api/monitoring/subscribe in batch for both tags!
      await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));
      await waitFor(() => {
        expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
          'Lendo',
        );
      });
      expect(subscribedBatches).toEqual([
        ['ns=2;s=Line1.Temp', 'ns=2;s=Line1.Sub.Press'],
      ]);
    });

    it('shows OPC A&E area context menu actions (Assinar área A&E and Exportar áreas/fontes CSV/JSON)', async () => {
      const aeSession: ServerSession = {
        sessionId: 'sess-ae-ctx',
        displayName: 'Alarmes Caldeira',
        protocol: 'opcAe',
        host: '10.0.0.9',
        endpointOrProgId: 'Matrikon.OPC.AE.1',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'DCOM',
      };

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([aeSession]);
          if (url === '/api/browse' && init?.method === 'POST') {
            return jsonResponse({
              sessionId: aeSession.sessionId,
              parentNodeId: null,
              nodes: [
                {
                  nodeId: 'Area.Utilidades',
                  displayName: 'Utilidades',
                  browseName: 'Utilidades',
                  nodeClass: 'area',
                  dataType: null,
                  accessLevel: null,
                  hasChildren: true,
                  description: 'Área de utilidades',
                },
              ],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="explorer" />);
      await waitFor(() => {
        expect(screen.getByText('Utilidades')).toBeInTheDocument();
      });

      const areaRow = screen.getByText('Utilidades').closest('.tree-row')!;
      fireEvent.contextMenu(areaRow, { clientX: 100, clientY: 140 });

      const menu = screen.getByRole('menu');
      expect(
        within(menu).getByRole('menuitem', { name: /Assinar área A&E/i }),
      ).toBeInTheDocument();
      expect(
        within(menu).getByRole('menuitem', {
          name: /Exportar áreas\/fontes \(CSV\)/i,
        }),
      ).toBeInTheDocument();
      expect(
        within(menu).getByRole('menuitem', {
          name: /Exportar áreas\/fontes \(JSON\)/i,
        }),
      ).toBeInTheDocument();
    });
  });

  describe('3. Exportação recursiva anti-ciclo + proteção CSV Formula Injection + JSON', () => {
    it('prevents cycles, flags truncation, neutralizes CSV formula injection while keeping signed numbers, and outputs structured JSON', async () => {
      const graph: Record<string, BrowseResponse['nodes']> = {
        __ROOT__: [
          {
            nodeId: 'A',
            displayName: 'Area A',
            browseName: 'AreaA',
            nodeClass: 'folder',
            dataType: null,
            accessLevel: null,
            hasChildren: true,
            description: '=CMD("calc")',
          },
        ],
        A: [
          {
            nodeId: 'B',
            displayName: 'Sub B',
            browseName: 'SubB',
            nodeClass: 'folder',
            dataType: null,
            accessLevel: null,
            hasChildren: true,
            description: '+SUM(A1:A2)',
          },
          {
            nodeId: 'Tag1',
            displayName: '-12.5',
            browseName: 'TempNeg',
            nodeClass: 'variable',
            dataType: 'Double',
            accessLevel: 'Read',
            hasChildren: false,
            description: '-12.5',
          },
        ],
        B: [
          {
            nodeId: 'A',
            displayName: 'Cycle to A',
            browseName: 'AreaA',
            nodeClass: 'folder',
            dataType: null,
            accessLevel: null,
            hasChildren: true,
            description: null,
          },
          {
            nodeId: 'B',
            displayName: 'Self loop B',
            browseName: 'SubB',
            nodeClass: 'folder',
            dataType: null,
            accessLevel: null,
            hasChildren: true,
            description: null,
          },
          {
            nodeId: 'Tag2',
            displayName: '@HYPERLINK("x")',
            browseName: 'UnsafeTag',
            nodeClass: 'variable',
            dataType: 'String',
            accessLevel: 'Read',
            hasChildren: false,
            description: '-A1',
          },
        ],
      };

      const fetcher = vi.fn(async (req: BrowseRequest): Promise<BrowseResponse> => {
        const key = req.nodeId ?? '__ROOT__';
        return {
          sessionId: 'sess-1',
          parentNodeId: req.nodeId ?? null,
          nodes: graph[key] ?? [],
          continuationPoint: null,
        };
      });

      const result = await collectRecursiveTreeNodes({
        fetcher,
        sessionId: 'sess-1',
        rootNode: null,
        maxNodes: 5000,
        maxDepth: 12,
      });

      expect(result.truncated).toBe(false);
      expect(result.nodes.map((n) => n.nodeId)).toEqual(['A', 'B', 'Tag1', 'Tag2']);
      expect(result.nodes.find((n) => n.nodeId === 'Tag2')?.parentPath).toBe(
        'Area A/Sub B',
      );

      const csv = buildTreeCsvExport('opcUa', 'Server =Test', result.nodes);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain(
        'Protocol,Server,Path,ParentPath,NodeId,DisplayName,BrowseName,NodeClass,DataType,AccessLevel,Description',
      );
      expect(csv).toContain('"\'=CMD(""calc"")"');
      expect(csv).toContain("'+SUM(A1:A2)");
      expect(csv).toContain('"\'@HYPERLINK(""x"")"');
      expect(csv).toContain("'-A1");
      expect(csv).toContain(',-12.5,TempNeg,variable,Double,Read,-12.5');

      const jsonText = buildTreeJsonExport({
        protocol: 'opcUa',
        serverName: 'Server 01',
        rootNodeId: null,
        truncated: result.truncated,
        nodes: result.nodes,
        exportedAt: '2026-12-10T15:00:00.000Z',
      });
      const parsed = JSON.parse(jsonText) as TreeJsonExportPayload;
      expect(parsed).toMatchObject({
        exportedAt: '2026-12-10T15:00:00.000Z',
        protocol: 'opcUa',
        serverName: 'Server 01',
        rootNodeId: null,
        truncated: false,
        totalNodes: 4,
      });
      expect(parsed.nodes).toHaveLength(4);

      const capped = await collectRecursiveTreeNodes({
        fetcher,
        sessionId: 'sess-1',
        rootNode: null,
        maxNodes: 2,
      });
      expect(capped.truncated).toBe(true);
      expect(capped.nodes).toHaveLength(2);
    });
  });

  describe('4. Menu de contexto na lista "Servidores" conectada (cards compactos sem botão vermelho)', () => {
    it('opens server context menu via ⋮ button and right-click to export JSON, reload tree, and disconnect', async () => {
      const user = userEvent.setup();
      let rootBrowseCalls = 0;
      let disconnected = false;

      const serverSession: ServerSession = {
        sessionId: 'sess-srv-1',
        displayName: 'Servidor Caldeira',
        protocol: 'opcUa',
        host: '10.1.2.3',
        endpointOrProgId: 'opc.tcp://10.1.2.3:4840',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'None',
      };

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([serverSession]);
          if (url === '/api/browse' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as BrowseRequest;
            if (!req.nodeId) rootBrowseCalls += 1;
            return jsonResponse({
              sessionId: serverSession.sessionId,
              parentNodeId: req.nodeId ?? null,
              nodes: req.nodeId
                ? []
                : [
                    {
                      nodeId: 'ns=2;s=RootTag',
                      displayName: 'RootTag',
                      browseName: 'RootTag',
                      nodeClass: 'variable',
                      dataType: 'Int32',
                      accessLevel: 'Read',
                      hasChildren: false,
                      description: null,
                    },
                  ],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          if (
            url === '/api/sessions/sess-srv-1' &&
            init?.method === 'DELETE'
          ) {
            disconnected = true;
            return jsonResponse({
              disconnected: true,
              sessionId: 'sess-srv-1',
            });
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);
      const createObjectUrlSpy = vi.fn(() => 'blob:mock-tree');
      vi.stubGlobal(
        'URL',
        Object.assign(URL, {
          createObjectURL: createObjectUrlSpy,
          revokeObjectURL: vi.fn(),
        }),
      );

      render(<App initialSection="explorer" />);

      await waitFor(() => {
        expect(screen.getByText('Servidor Caldeira')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(rootBrowseCalls).toBe(1);
      });

      // Compact server card: no red inline Disconnect button on the card
      expect(
        screen.queryByRole('button', { name: /Desconectar Servidor Caldeira/i }),
      ).not.toBeInTheDocument();

      // Open via accessible ⋮ button and export JSON
      await user.click(
        screen.getByRole('button', {
          name: /Ações do servidor Servidor Caldeira/i,
        }),
      );
      const menu = screen.getByRole('menu');
      await user.click(
        within(menu).getByRole('menuitem', {
          name: /Exportar árvore do servidor \(JSON\)/i,
        }),
      );
      await waitFor(() => {
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      });
      expect(
        screen.getByText(/Exportação JSON concluída \(1 nó\(s\)\)/i),
      ).toBeInTheDocument();

      // Right-click server card to reload tree
      const card = screen
        .getByText('Servidor Caldeira')
        .closest('.session-card')!;
      fireEvent.contextMenu(card, { clientX: 80, clientY: 120 });
      await user.click(
        screen.getByRole('menuitem', { name: /Recarregar árvore/i }),
      );
      await waitFor(() => {
        expect(rootBrowseCalls).toBeGreaterThanOrEqual(3);
      });

      // Right-click server card to disconnect
      fireEvent.contextMenu(card, { clientX: 80, clientY: 120 });
      await user.click(
        screen.getByRole('menuitem', { name: /Desconectar servidor/i }),
      );
      await waitFor(() => {
        expect(disconnected).toBe(true);
      });
      expect(screen.getByText(/Sem conexões ativas/i)).toBeInTheDocument();
    });
  });

  describe('5. Monitoramento: STOP inicial, Iniciar/Parar/Ler agora/Limpar, tabela fixa e Copiar Excel (TSV + Ctrl+C)', () => {
    it('builds formula-sanitized Excel TSV without BOM preserving pure signed numbers', () => {
      const sample: MonitoredTagItem[] = [
        {
          key: 's1::ns=2;s=Formula',
          sessionId: 's1',
          sessionDisplayName: 'PLC 01',
          nodeId: 'ns=2;s=Formula',
          displayName: 'Formula',
          protocol: 'opcUa',
          samplingIntervalMs: 1000,
          paused: false,
          latestValue: {
            sessionId: 's1',
            nodeId: 'ns=2;s=Formula',
            displayName: 'Formula',
            value: '=CMD("calc")',
            rawType: 'String',
            quality: 'good',
            statusCode: 'Good',
            sourceTimestampUtc: '2026-12-10T15:00:00.000Z',
            serverTimestampUtc: '2026-12-10T15:00:00.000Z',
            protocol: 'opcUa',
          },
        },
        {
          key: 's1::ns=2;s=Neg',
          sessionId: 's1',
          sessionDisplayName: 'PLC 01',
          nodeId: 'ns=2;s=Neg',
          displayName: 'Neg',
          protocol: 'opcDa',
          samplingIntervalMs: 1000,
          paused: false,
          latestValue: {
            sessionId: 's1',
            nodeId: 'ns=2;s=Neg',
            displayName: 'Neg',
            value: '-42.75',
            rawType: 'Double',
            quality: 'good',
            statusCode: 'Good',
            sourceTimestampUtc: '2026-12-10T15:00:01.000Z',
            serverTimestampUtc: '2026-12-10T15:00:01.000Z',
            protocol: 'opcDa',
          },
        },
      ];

      const tsv = buildMonitoringClipboardTsv(sample, 'utc');
      expect(tsv.startsWith('\uFEFF')).toBe(false);
      const lines = tsv.split('\r\n');
      expect(lines[0]).toBe(
        'Protocolo\tServidor\tPath\tNodeId\tValor\tQualidade\tTimestamp\tTipo',
      );
      expect(lines[1]).toContain('"\'=CMD(""calc"")"');
      expect(lines[2]).toContain('OPC DA\tPLC 01\tNeg\tns=2;s=Neg\t-42.75\tgood');
    });

    it('starts in Parado, uses fixed table layout, handles Iniciar/Parar/Ler agora/Limpar, selection, Copiar (Excel) and Ctrl+C', async () => {
      const user = userEvent.setup();
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextMock },
      });

      const uaSession: ServerSession = {
        sessionId: 'sess-mon-1',
        displayName: 'PLC Monitor',
        protocol: 'opcUa',
        host: '10.0.0.10',
        endpointOrProgId: 'opc.tcp://10.0.0.10:4840',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'None',
      };

      let capturedHandlers: opcSignalR.OpcRealtimeHandlers | null = null;
      vi.spyOn(opcSignalR, 'createOpcRealtimeClient').mockImplementation(
        (handlers) => {
          capturedHandlers = handlers;
          return {
            start: async () => handlers.onStatusChanged('connected'),
            stop: async () => handlers.onStatusChanged('disconnected'),
          };
        },
      );

      const unsubscribeCalls: { sessionId: string; nodeIds: string[] }[] = [];
      const subscribeCalls: { sessionId: string; nodeIds: string[] }[] = [];
      const readCalls: { sessionId: string; nodeIds: string[] }[] = [];
      const longArrayValue =
        '[10.123456, 20.654321, 30.987654, 40.111222, 50.333444, 60.555666]';

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([uaSession]);
          if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as {
              sessionId: string;
              nodeIds: string[];
            };
            subscribeCalls.push(req);
            return jsonResponse({
              sessionId: req.sessionId,
              subscribedNodeIds: req.nodeIds,
            });
          }
          if (url === '/api/monitoring/unsubscribe' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as {
              sessionId: string;
              nodeIds: string[];
            };
            unsubscribeCalls.push(req);
            return jsonResponse({
              sessionId: req.sessionId,
              unsubscribedNodeIds: req.nodeIds,
            });
          }
          if (url === '/api/monitoring/read' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as {
              sessionId: string;
              nodeIds: string[];
            };
            readCalls.push(req);
            return jsonResponse(
              req.nodeIds.map(
                (id): TagValue => ({
                  sessionId: uaSession.sessionId,
                  nodeId: id,
                  displayName: id,
                  value: id.includes('Array') ? longArrayValue : '=SUM(A1)',
                  rawType: id.includes('Array') ? 'Double[]' : 'String',
                  quality: 'good',
                  statusCode: 'Good',
                  sourceTimestampUtc: '2026-12-10T15:05:00.000Z',
                  serverTimestampUtc: '2026-12-10T15:05:00.000Z',
                  protocol: 'opcUa',
                }),
              ),
            );
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="monitoring" />);

      await waitFor(() => {
        expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
          'Parado',
        );
      });

      // Fixed-layout table verified
      const table = screen.getByTestId('monitoring-table');
      expect(table).toHaveClass('table-fixed');
      expect(table).toHaveClass('data-table--fixed');
      expect(table.querySelector('colgroup')).not.toBeNull();

      // Manual form is collapsed by default; open via "+ Adicionar tag"
      expect(screen.queryByLabelText(/NodeId \/ ItemId/i)).not.toBeInTheDocument();
      const addTagBtn = screen.getByRole('button', { name: /Adicionar tag/i });
      await waitFor(() => expect(addTagBtn).not.toBeDisabled());
      await user.click(addTagBtn);

      const nodeInput = screen.getByLabelText(/NodeId \/ ItemId/i);
      await user.type(nodeInput, 'ns=2;s=Reactor.Array');
      await user.click(screen.getByRole('button', { name: /^Adicionar$/i }));
      await user.type(nodeInput, 'ns=2;s=Reactor.Formula');
      await user.click(screen.getByRole('button', { name: /^Adicionar$/i }));

      // Still Parado — ZERO /api/monitoring/subscribe calls!
      expect(subscribeCalls).toHaveLength(0);
      expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
        'Parado',
      );

      // Ler agora performs point-in-time read WITHOUT starting continuous subscription
      await user.click(screen.getByRole('button', { name: /Ler agora/i }));
      await waitFor(() => {
        expect(readCalls).toHaveLength(1);
      });
      expect(subscribeCalls).toHaveLength(0);
      expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
        'Parado',
      );
      // Long Double[] value is shown with full title tooltip
      const arrayCell = screen.getByText(longArrayValue).closest('td')!;
      expect(arrayCell).toHaveAttribute('title', longArrayValue);

      // Click Iniciar -> subscribes batch and transitions to Lendo
      await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));
      await waitFor(() => {
        expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
          'Lendo',
        );
      });
      expect(subscribeCalls).toEqual([
        {
          sessionId: 'sess-mon-1',
          nodeIds: ['ns=2;s=Reactor.Array', 'ns=2;s=Reactor.Formula'],
          samplingIntervalMs: 1000,
        },
      ]);

      // Select second row via checkbox and click "Copiar (Excel · 1)"
      await user.click(
        screen.getByRole('checkbox', {
          name: /Selecionar tag ns=2;s=Reactor\.Formula/i,
        }),
      );
      await user.click(screen.getByRole('button', { name: /Copiar \(Excel/i }));
      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledTimes(1);
      });
      const copiedText = String(writeTextMock.mock.calls[0][0]);
      expect(copiedText).toContain(
        'Protocolo\tServidor\tPath\tNodeId\tValor\tQualidade\tTimestamp\tTipo',
      );
      expect(copiedText).toContain("'=SUM(A1)");
      expect(copiedText).not.toContain('Reactor.Array');

      // Ctrl+C shortcut copies selected row in TSV and displays toast
      fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledTimes(2);
      });
      expect(screen.getByTestId('monitoring-toast')).toHaveTextContent(
        /1 linha copiada para Excel/i,
      );

      // Row right-click context menu copies full value
      const row = screen.getByText('ns=2;s=Reactor.Array').closest('tr')!;
      fireEvent.contextMenu(row, { clientX: 200, clientY: 200 });
      await user.click(
        screen.getByRole('menuitem', { name: /Copiar Valor completo/i }),
      );
      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledTimes(3);
      });
      expect(writeTextMock.mock.calls[2][0]).toBe(longArrayValue);

      // Click Parar -> unsubscribes in batch and keeps rows + values in Parado
      await user.click(screen.getByRole('button', { name: /^Parar$/i }));
      await waitFor(() => {
        expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
          'Parado',
        );
      });
      expect(unsubscribeCalls).toEqual([
        {
          sessionId: 'sess-mon-1',
          nodeIds: ['ns=2;s=Reactor.Array', 'ns=2;s=Reactor.Formula'],
        },
      ]);
      expect(screen.getByText(longArrayValue)).toBeInTheDocument();

      // Late SignalR push while stopped is ignored
      act(() => {
        capturedHandlers!.onTagValuesUpdated([
          {
            sessionId: uaSession.sessionId,
            nodeId: 'ns=2;s=Reactor.Array',
            displayName: 'Reactor.Array',
            value: '999.9',
            rawType: 'Double',
            quality: 'good',
            statusCode: 'Good',
            sourceTimestampUtc: '2026-12-10T15:06:00Z',
            serverTimestampUtc: '2026-12-10T15:06:00Z',
            protocol: 'opcUa',
          },
        ]);
      });
      expect(screen.queryByText('999.9')).not.toBeInTheDocument();

      // Deselect row so Limpar targets all rows, then confirm in modal
      await user.click(
        screen.getByRole('checkbox', {
          name: /Selecionar tag ns=2;s=Reactor\.Formula/i,
        }),
      );
      await user.click(screen.getByRole('button', { name: /^Limpar$/i }));
      const clearDialog = screen.getByRole('dialog');
      await user.click(
        within(clearDialog).getByRole('button', { name: /Limpar tudo/i }),
      );
      await waitFor(() => {
        expect(
          screen.getByText(/Nenhuma tag na lista/i),
        ).toBeInTheDocument();
      });
    });
  });

  describe('6. DCOM em 3 abas horizontais e sincronização automática de Worker Classic', () => {
    it('renders DCOM Assistant organized into 3 tabs (Resumo & Rede, Checklist, Script PowerShell)', async () => {
      const user = userEvent.setup();
      const diagResponse: DcomDiagnosticsResponse = {
        os: 'Windows 11',
        isWindows: true,
        dcomSupported: true,
        regFreeComStatus: 'OK (3/3)',
        comDlls: [
          {
            name: 'opcproxy.dll',
            inPortableCom: true,
            inSystem: true,
            status: 'OK',
          },
        ],
        opcEnumServiceStatus: 'Running',
        kb5004442Level: 'PacketIntegrity',
        targetHost: null,
        tcpChecks: [],
        workerExecutablePath: null,
        portableComDirectory: null,
        generatedFirewallScript: 'Get-NetFirewallRule -Name "OPC*"',
        checklist: [
          {
            id: 'c1',
            title: 'Liberar porta 135',
            scope: 'Servidor',
            description: 'Permitir RPC Endpoint Mapper.',
            command: 'Test-NetConnection -Port 135',
          },
        ],
      };

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([]);
          if (url === '/api/diagnostics/dcom' && init?.method === 'POST') {
            return jsonResponse(diagResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="dcom" />);

      await waitFor(() => {
        expect(
          screen.getByRole('tab', { name: /Resumo & Rede/i }),
        ).toHaveAttribute('aria-selected', 'true');
      });
      expect(screen.getByText('opcproxy.dll')).toBeInTheDocument();
      expect(screen.queryByText('Liberar porta 135')).not.toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: /Checklist \(1\)/i }));
      expect(screen.getByText('Liberar porta 135')).toBeInTheDocument();
      expect(
        screen.queryByTestId('dcom-firewall-script'),
      ).not.toBeInTheDocument();

      await user.click(
        screen.getByRole('tab', { name: /Script PowerShell/i }),
      );
      expect(screen.getByTestId('dcom-firewall-script')).toHaveTextContent(
        'Get-NetFirewallRule -Name "OPC*"',
      );
    });

    it('refreshes /api/system/info after DA scan, DA connect, and DA disconnect so STOPPED transitions to RUNNING', async () => {
      const user = userEvent.setup();
      let workerStatus: SystemInfo['workerClassic']['status'] = 'stopped';
      let systemInfoCalls = 0;

      const daSession: ServerSession = {
        sessionId: 'sess-da-worker',
        displayName: 'Matrikon DA',
        protocol: 'opcDa',
        host: '127.0.0.1',
        endpointOrProgId: 'Matrikon.OPC.Simulation.1',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:10:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'DCOM Sync',
      };

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') {
            systemInfoCalls += 1;
            return jsonResponse(makeSystemInfo(workerStatus));
          }
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions' && (!init?.method || init.method === 'GET')) {
            return jsonResponse([]);
          }
          if (url === '/api/scan' && init?.method === 'POST') {
            workerStatus = 'running';
            return jsonResponse({
              host: '127.0.0.1',
              scannedAtUtc: '2026-12-10T15:10:00Z',
              durationMs: 95,
              servers: [
                {
                  id: 'da-1',
                  protocol: 'opcDa',
                  name: 'Matrikon DA',
                  host: '127.0.0.1',
                  endpointOrProgId: 'Matrikon.OPC.Simulation.1',
                  clsid: null,
                  applicationUri: null,
                  opcSpecifications: ['OPC DA 2.05A'],
                  endpoints: [],
                  requiresCredentialsHint: false,
                  description: 'Simulador DA',
                },
              ],
              protocolResults: [],
            } satisfies IpScanResponse);
          }
          if (url === '/api/sessions' && init?.method === 'POST') {
            workerStatus = 'running';
            return jsonResponse(daSession);
          }
          if (
            url === '/api/sessions/sess-da-worker' &&
            init?.method === 'DELETE'
          ) {
            workerStatus = 'stopped';
            return jsonResponse({
              disconnected: true,
              sessionId: 'sess-da-worker',
            });
          }
          if (url === '/api/browse' && init?.method === 'POST') {
            return jsonResponse({
              sessionId: daSession.sessionId,
              parentNodeId: null,
              nodes: [],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="scanner" />);

      await waitFor(() => {
        expect(
          screen.getByTestId('sidebar-worker-classic-status'),
        ).toHaveTextContent('STOPPED');
      });
      const initialCalls = systemInfoCalls;

      await user.type(screen.getByLabelText(/IP ou Hostname alvo/i), '127.0.0.1');
      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));

      await waitFor(() => {
        expect(
          screen.getByTestId('sidebar-worker-classic-status'),
        ).toHaveTextContent('RUNNING');
      });
      expect(systemInfoCalls).toBeGreaterThan(initialCalls);

      const callsBeforeConnect = systemInfoCalls;
      await user.click(screen.getByRole('button', { name: /^Conectar$/i }));
      const dialog = screen.getByRole('dialog');
      await user.click(
        within(dialog).getByRole('button', { name: /Conectar servidor/i }),
      );

      await waitFor(() => {
        expect(systemInfoCalls).toBeGreaterThan(callsBeforeConnect);
      });

      // Disconnect DA server via server ⋮ menu -> sidebar updates back to STOPPED
      await user.click(
        screen.getByRole('button', { name: /Ações do servidor Matrikon DA/i }),
      );
      await user.click(
        screen.getByRole('menuitem', { name: /Desconectar servidor/i }),
      );
      await waitFor(() => {
        expect(
          screen.getByTestId('sidebar-worker-classic-status'),
        ).toHaveTextContent('STOPPED');
      });
    });
  });

  describe('7. Regressões pontuais (Ctrl+C após checkbox, lote misto em Lendo, Ler agora sem injetar tags)', () => {
    it('copies selected row via Ctrl+C immediately after checking a row checkbox (while checkbox keeps focus) and ignores Ctrl+Shift+C / Ctrl+Alt+C', async () => {
      const user = userEvent.setup();
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: writeTextMock },
      });

      const uaSession: ServerSession = {
        sessionId: 'sess-ctrlc',
        displayName: 'PLC CtrlC',
        protocol: 'opcUa',
        host: '10.0.0.21',
        endpointOrProgId: 'opc.tcp://10.0.0.21:4840',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'None',
      };

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([uaSession]);
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="monitoring" />);

      const addTagBtn = await screen.findByRole('button', {
        name: /Adicionar tag/i,
      });
      await waitFor(() => expect(addTagBtn).not.toBeDisabled());
      await user.click(addTagBtn);

      await user.type(
        screen.getByLabelText(/NodeId \/ ItemId/i),
        'ns=2;s=Tank.Level',
      );
      await user.click(screen.getByRole('button', { name: /^Adicionar$/i }));

      const rowCheckbox = await screen.findByRole('checkbox', {
        name: /Selecionar tag ns=2;s=Tank\.Level/i,
      });

      // Click checkbox and immediately fire Ctrl+C without clicking any other element
      await user.click(rowCheckbox);
      expect(document.activeElement).toBe(rowCheckbox);

      // Ctrl+Shift+C and Ctrl+Alt+C must be ignored
      fireEvent.keyDown(window, { key: 'c', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(window, { key: 'c', ctrlKey: true, altKey: true });
      expect(writeTextMock).not.toHaveBeenCalled();

      // Plain Ctrl+C immediately copies the selected row
      fireEvent.keyDown(window, { key: 'c', ctrlKey: true });
      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledTimes(1);
      });
      expect(String(writeTextMock.mock.calls[0][0])).toContain(
        'ns=2;s=Tank.Level',
      );
    });

    it('subscribes and reads ONLY new tags when adding a mixed batch (already active + new) while Monitoring is Lendo', async () => {
      const user = userEvent.setup();

      const uaSession: ServerSession = {
        sessionId: 'sess-mixed',
        displayName: 'PLC Lote Misto',
        protocol: 'opcUa',
        host: '10.0.0.22',
        endpointOrProgId: 'opc.tcp://10.0.0.22:4840',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'None',
      };

      const subscribeCalls: string[][] = [];
      const readCalls: string[][] = [];

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([uaSession]);
          if (url === '/api/browse' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as BrowseRequest;
            if (!req.nodeId) {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: null,
                nodes: [
                  {
                    nodeId: 'ns=2;s=FolderMix',
                    displayName: 'Pasta Mista',
                    browseName: 'FolderMix',
                    nodeClass: 'folder',
                    dataType: null,
                    accessLevel: null,
                    hasChildren: true,
                    description: null,
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            if (req.nodeId === 'ns=2;s=FolderMix') {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: 'ns=2;s=FolderMix',
                nodes: [
                  {
                    nodeId: 'ns=2;s=FolderMix.Active',
                    displayName: 'Tag Ativa',
                    browseName: 'Active',
                    nodeClass: 'variable',
                    dataType: 'Double',
                    accessLevel: 'CurrentRead',
                    hasChildren: false,
                    description: null,
                  },
                  {
                    nodeId: 'ns=2;s=FolderMix.NewTag',
                    displayName: 'Tag Nova',
                    browseName: 'NewTag',
                    nodeClass: 'variable',
                    dataType: 'Double',
                    accessLevel: 'CurrentRead',
                    hasChildren: false,
                    description: null,
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            return jsonResponse({
              sessionId: uaSession.sessionId,
              parentNodeId: req.nodeId,
              nodes: [],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as { nodeIds: string[] };
            subscribeCalls.push(req.nodeIds);
            return jsonResponse({
              sessionId: uaSession.sessionId,
              subscribedNodeIds: req.nodeIds,
            });
          }
          if (url === '/api/monitoring/read' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as { nodeIds: string[] };
            readCalls.push(req.nodeIds);
            return jsonResponse(
              req.nodeIds.map(
                (id): TagValue => ({
                  sessionId: uaSession.sessionId,
                  nodeId: id,
                  displayName: id,
                  value: '12.3',
                  rawType: 'Double',
                  quality: 'good',
                  statusCode: 'Good',
                  sourceTimestampUtc: '2026-12-10T15:10:00Z',
                  serverTimestampUtc: '2026-12-10T15:10:00Z',
                  protocol: 'opcUa',
                }),
              ),
            );
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      // Start on Monitoring, add FolderMix.Active, and start Monitoring (Lendo)
      render(<App initialSection="monitoring" />);
      const addTagBtn = await screen.findByRole('button', {
        name: /Adicionar tag/i,
      });
      await waitFor(() => expect(addTagBtn).not.toBeDisabled());
      await user.click(addTagBtn);
      await user.type(
        screen.getByLabelText(/NodeId \/ ItemId/i),
        'ns=2;s=FolderMix.Active',
      );
      await user.click(screen.getByRole('button', { name: /^Adicionar$/i }));
      await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));
      await waitFor(() => {
        expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
          'Lendo',
        );
      });
      expect(subscribeCalls).toEqual([['ns=2;s=FolderMix.Active']]);
      expect(readCalls).toEqual([['ns=2;s=FolderMix.Active']]);

      // Go to Explorer and monitor direct children of FolderMix (contains Active + NewTag)
      await user.click(screen.getByRole('button', { name: /^Explorer\b/i }));
      await waitFor(() => {
        expect(screen.getByText('Pasta Mista')).toBeInTheDocument();
      });

      const folderRow = screen.getByText('Pasta Mista').closest('.tree-row')!;
      fireEvent.contextMenu(folderRow, { clientX: 120, clientY: 160 });
      await user.click(
        screen.getByRole('menuitem', {
          name: /Monitorar filhos diretos \(tags\)/i,
        }),
      );

      await waitFor(() => {
        expect(subscribeCalls).toHaveLength(2);
      });
      // Only the NEW tag was subscribed and read; Active was NOT re-subscribed
      expect(subscribeCalls[1]).toEqual(['ns=2;s=FolderMix.NewTag']);
      expect(readCalls[1]).toEqual(['ns=2;s=FolderMix.NewTag']);
    });

    it('does NOT inject unsubscribed tags into Monitoring when using "Ler filhos agora" or "Ler agora" in Explorer while Monitoring is Lendo', async () => {
      const user = userEvent.setup();

      const uaSession: ServerSession = {
        sessionId: 'sess-read-no-inject',
        displayName: 'PLC Leitura Avulsa',
        protocol: 'opcUa',
        host: '10.0.0.23',
        endpointOrProgId: 'opc.tcp://10.0.0.23:4840',
        state: 'connected',
        connectedAtUtc: '2026-12-10T15:00:00Z',
        lastError: null,
        diagnosticHint: null,
        securitySummary: 'None',
      };

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([uaSession]);
          if (url === '/api/browse' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as BrowseRequest;
            if (!req.nodeId) {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: null,
                nodes: [
                  {
                    nodeId: 'ns=2;s=AreaRead',
                    displayName: 'Área Leitura',
                    browseName: 'AreaRead',
                    nodeClass: 'folder',
                    dataType: null,
                    accessLevel: null,
                    hasChildren: true,
                    description: null,
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            if (req.nodeId === 'ns=2;s=AreaRead') {
              return jsonResponse({
                sessionId: uaSession.sessionId,
                parentNodeId: 'ns=2;s=AreaRead',
                nodes: [
                  {
                    nodeId: 'ns=2;s=AreaRead.Subscribed',
                    displayName: 'Tag Assinada',
                    browseName: 'Subscribed',
                    nodeClass: 'variable',
                    dataType: 'Double',
                    accessLevel: 'CurrentRead',
                    hasChildren: false,
                    description: null,
                  },
                  {
                    nodeId: 'ns=2;s=AreaRead.AdHoc',
                    displayName: 'Tag Avulsa',
                    browseName: 'AdHoc',
                    nodeClass: 'variable',
                    dataType: 'Double',
                    accessLevel: 'CurrentRead',
                    hasChildren: false,
                    description: null,
                  },
                ],
                continuationPoint: null,
              } satisfies BrowseResponse);
            }
            return jsonResponse({
              sessionId: uaSession.sessionId,
              parentNodeId: req.nodeId,
              nodes: [],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as { nodeIds: string[] };
            return jsonResponse({
              sessionId: uaSession.sessionId,
              subscribedNodeIds: req.nodeIds,
            });
          }
          if (url === '/api/monitoring/read' && init?.method === 'POST') {
            const req = JSON.parse(String(init.body)) as { nodeIds: string[] };
            return jsonResponse(
              req.nodeIds.map(
                (id): TagValue => ({
                  sessionId: uaSession.sessionId,
                  nodeId: id,
                  displayName: id,
                  value: id.includes('AdHoc') ? '777.0' : '55.5',
                  rawType: 'Double',
                  quality: 'good',
                  statusCode: 'Good',
                  sourceTimestampUtc: '2026-12-10T15:15:00Z',
                  serverTimestampUtc: '2026-12-10T15:15:00Z',
                  protocol: 'opcUa',
                }),
              ),
            );
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      // Start Monitoring in Lendo with only AreaRead.Subscribed
      render(<App initialSection="monitoring" />);
      const addTagBtn = await screen.findByRole('button', {
        name: /Adicionar tag/i,
      });
      await waitFor(() => expect(addTagBtn).not.toBeDisabled());
      await user.click(addTagBtn);
      await user.type(
        screen.getByLabelText(/NodeId \/ ItemId/i),
        'ns=2;s=AreaRead.Subscribed',
      );
      await user.click(screen.getByRole('button', { name: /^Adicionar$/i }));
      await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));
      await waitFor(() => {
        expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent(
          'Lendo',
        );
      });

      // Switch to Explorer and run "Ler filhos agora" on AreaRead (contains Subscribed + AdHoc)
      await user.click(screen.getByRole('button', { name: /^Explorer\b/i }));
      await waitFor(() => {
        expect(screen.getByText('Área Leitura')).toBeInTheDocument();
      });

      const folderRow = screen.getByText('Área Leitura').closest('.tree-row')!;
      fireEvent.contextMenu(folderRow, { clientX: 120, clientY: 160 });
      await user.click(
        screen.getByRole('menuitem', { name: /Ler filhos agora/i }),
      );
      await waitFor(() => {
        expect(screen.getByText(/Leitura em lote concluída/i)).toBeInTheDocument();
      });

      // Expand folder and also run "Ler agora" on the unsubscribed leaf Tag Avulsa
      await user.click(
        within(folderRow as HTMLElement).getByRole('button', {
          name: /Expandir/i,
        }),
      );
      await waitFor(() => {
        expect(screen.getByText('Tag Avulsa')).toBeInTheDocument();
      });
      await user.click(screen.getByText('Tag Avulsa'));
      await user.click(screen.getByRole('button', { name: /^Ler agora$/i }));
      await waitFor(() => {
        expect(screen.getByText('777.0')).toBeInTheDocument();
      });

      // Return to Monitoring: ONLY AreaRead.Subscribed must be present; AreaRead.AdHoc must NOT be injected
      await user.click(screen.getByRole('button', { name: /^Monitoramento\b/i }));
      expect(screen.getByText('ns=2;s=AreaRead.Subscribed')).toBeInTheDocument();
      expect(screen.queryByText('ns=2;s=AreaRead.AdHoc')).not.toBeInTheDocument();
      expect(screen.queryByText('777.0')).not.toBeInTheDocument();
    });
  });

  describe('8. Persistência do Scanner, Modal travado, Endpoints claros e Atalho PKI 1 clique', () => {
    it('persists Scanner target, results and filter across tab switches and clears only on Limpar or new scan', async () => {
      const user = userEvent.setup();
      let scanCalls = 0;

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([]);
          if (url === '/api/certificates') return jsonResponse([]);
          if (url === '/api/scan' && init?.method === 'POST') {
            scanCalls += 1;
            const req = JSON.parse(String(init.body)) as { host: string };
            return jsonResponse({
              host: req.host,
              scannedAtUtc: '2026-12-10T16:00:00Z',
              durationMs: 85,
              servers: [
                {
                  id: `srv-${scanCalls}`,
                  protocol: 'opcUa',
                  name: `Servidor Persistido ${scanCalls}`,
                  host: req.host,
                  endpointOrProgId: `opc.tcp://${req.host}:4840`,
                  clsid: null,
                  applicationUri: null,
                  opcSpecifications: ['OPC UA 1.05'],
                  endpoints: [],
                  requiresCredentialsHint: false,
                  description: 'Gateway UA',
                },
              ],
              protocolResults: [
                {
                  protocol: 'opcUa',
                  status: 'ok',
                  durationMs: 80,
                  diagnosticMessage: null,
                  errorCode: null,
                },
              ],
            } satisfies IpScanResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="scanner" />);
      await waitFor(() => {
        expect(screen.getByLabelText(/IP ou Hostname alvo/i)).toBeInTheDocument();
      });

      await user.type(
        screen.getByLabelText(/IP ou Hostname alvo/i),
        '10.30.40.50:4840',
      );
      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
      await waitFor(() => {
        expect(screen.getByText('Servidor Persistido 1')).toBeInTheDocument();
      });

      // Navigate to Explorer -> Monitoring -> Certificates -> back to Scanner
      await user.click(screen.getByRole('button', { name: /^Explorer\b/i }));
      expect(
        screen.getByRole('heading', { name: /Servidores & Explorer/i }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^Monitoramento\b/i }));
      expect(
        screen.getByRole('heading', { name: /Monitoramento \(UA \/ DA\)/i }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^Certificados$/i }));
      expect(
        screen.getByRole('heading', { name: /Certificados OPC UA \(PKI\)/i }),
      ).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^Scanner$/i }));

      // Target input and previous results MUST still be intact
      expect(screen.getByLabelText(/IP ou Hostname alvo/i)).toHaveValue(
        '10.30.40.50:4840',
      );
      expect(screen.getByText('Servidor Persistido 1')).toBeInTheDocument();

      // Clicking Limpar explicitly clears target and results
      await user.click(screen.getByRole('button', { name: /^Limpar$/i }));
      expect(screen.getByLabelText(/IP ou Hostname alvo/i)).toHaveValue('');
      expect(
        screen.queryByText('Servidor Persistido 1'),
      ).not.toBeInTheDocument();
    });

    it('keeps ConnectServerModal open on backdrop click and Escape, pre-selects best security endpoint, and closes only on X or Cancelar', async () => {
      const user = userEvent.setup();

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions') return jsonResponse([]);
          if (url === '/api/scan' && init?.method === 'POST') {
            return jsonResponse({
              host: '10.40.50.60',
              scannedAtUtc: '2026-12-10T16:10:00Z',
              durationMs: 70,
              servers: [
                {
                  id: 'ua-multi',
                  protocol: 'opcUa',
                  name: 'Prosys Simulation',
                  host: '10.40.50.60',
                  endpointOrProgId: 'opc.tcp://10.40.50.60:53530/OPCUA/SimulationServer',
                  clsid: null,
                  applicationUri: 'urn:prosys:sim',
                  opcSpecifications: ['OPC UA 1.05'],
                  endpoints: [
                    {
                      endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/SimulationServer',
                      securityMode: 'none',
                      securityPolicyUri: 'http://opcfoundation.org/UA/SecurityPolicy#None',
                      securityPolicyName: 'None',
                      userTokenTypes: ['anonymous'],
                      securityLevel: 0,
                    },
                    {
                      endpointUrl: 'opc.tcp://10.40.50.60:53530/OPCUA/SimulationServer',
                      securityMode: 'signAndEncrypt',
                      securityPolicyUri:
                        'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
                      securityPolicyName: 'Basic256Sha256',
                      userTokenTypes: ['anonymous', 'userName'],
                      securityLevel: 2,
                    },
                  ],
                  requiresCredentialsHint: false,
                  description: 'Simulador UA',
                },
              ],
              protocolResults: [],
            } satisfies IpScanResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="scanner" />);
      await waitFor(() => {
        expect(screen.getByLabelText(/IP ou Hostname alvo/i)).toBeInTheDocument();
      });

      await user.type(
        screen.getByLabelText(/IP ou Hostname alvo/i),
        '10.40.50.60',
      );
      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
      await waitFor(() => {
        expect(screen.getByText('Prosys Simulation')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: /^Conectar$/i }));
      const dialog = screen.getByRole('dialog');

      // Summary & pre-selected highest-security endpoint
      expect(
        within(dialog).getByTestId('discovered-endpoints-summary'),
      ).toHaveTextContent(
        /Descobertos 2 endpoints neste servidor — selecione um abaixo para preencher Modo e Política automaticamente/i,
      );
      const endpointSelect = within(dialog).getByLabelText(
        /Endpoint & Política descobertos pelo servidor/i,
      ) as HTMLSelectElement;
      expect(endpointSelect.value).toBe('1');
      expect(endpointSelect.options[1].textContent).toContain(
        'SignAndEncrypt · Basic256Sha256 (Recomendado)',
      );
      expect(endpointSelect.options[0].textContent).toContain(
        'None · None (Sem criptografia)',
      );
      expect(
        within(dialog).getByLabelText(/Modo de Segurança UA/i),
      ).toHaveValue('signAndEncrypt');
      expect(
        within(dialog).getByLabelText(/Política de Segurança UA/i),
      ).toHaveValue('Basic256Sha256');

      // Clicking backdrop does NOT close modal
      fireEvent.click(screen.getByTestId('connect-modal-backdrop'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      // Pressing Escape does NOT close modal
      await user.keyboard('{Escape}');
      expect(screen.getByRole('dialog')).toBeInTheDocument();

      // Clicking Cancelar closes modal
      await user.click(within(dialog).getByRole('button', { name: /^Cancelar$/i }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      // Re-open and close via X button
      await user.click(screen.getByRole('button', { name: /^Conectar$/i }));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      await user.click(
        screen.getByRole('button', { name: /Fechar diálogo de conexão/i }),
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('offers 1-click "Confiar neste certificado (PKI) e conectar" on opcua_certificate_untrusted and also allows opening Certificados without losing Scanner search', async () => {
      const user = userEvent.setup();
      const thumbprint = 'A1B2C3D4E5F60718293A4B5C6D7E8F9011223344';
      let trusted = false;
      const trustPayloads: Record<string, unknown>[] = [];
      let connectAttempts = 0;

      const fetchMock = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = getRequestUrl(input);
          if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
          if (url === '/api/health') return jsonResponse({ status: 'ok' });
          if (url === '/api/sessions' && (!init?.method || init.method === 'GET')) {
            return jsonResponse([]);
          }
          if (url === '/api/certificates') return jsonResponse([]);
          if (url === '/api/scan' && init?.method === 'POST') {
            return jsonResponse({
              host: '10.50.60.70',
              scannedAtUtc: '2026-12-10T16:20:00Z',
              durationMs: 65,
              servers: [
                {
                  id: 'ua-secure',
                  protocol: 'opcUa',
                  name: 'PLC Seguro',
                  host: '10.50.60.70',
                  endpointOrProgId: 'opc.tcp://10.50.60.70:4840',
                  clsid: null,
                  applicationUri: null,
                  opcSpecifications: ['OPC UA 1.05'],
                  endpoints: [
                    {
                      endpointUrl: 'opc.tcp://10.50.60.70:4840',
                      securityMode: 'signAndEncrypt',
                      securityPolicyUri:
                        'http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256',
                      securityPolicyName: 'Basic256Sha256',
                      userTokenTypes: ['anonymous'],
                      securityLevel: 2,
                    },
                  ],
                  requiresCredentialsHint: false,
                  description: null,
                },
              ],
              protocolResults: [],
            } satisfies IpScanResponse);
          }
          if (url === '/api/sessions' && init?.method === 'POST') {
            connectAttempts += 1;
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            expect(body.autoAcceptUntrustedCertificate).toBe(false);
            if (!trusted) {
              return jsonResponse(
                {
                  error: 'opcua_certificate_untrusted',
                  message: `Certificado do servidor (Thumbprint ${thumbprint}) não está na lista de confiáveis.`,
                },
                400,
              );
            }
            return jsonResponse({
              sessionId: 'sess-ua-trusted',
              displayName: 'PLC Seguro',
              protocol: 'opcUa',
              host: '10.50.60.70',
              endpointOrProgId: 'opc.tcp://10.50.60.70:4840',
              state: 'connected',
              connectedAtUtc: '2026-12-10T16:21:00Z',
              lastError: null,
              diagnosticHint: null,
              securitySummary: 'SignAndEncrypt / Basic256Sha256',
            } satisfies ServerSession);
          }
          if (url === '/api/certificates/trust' && init?.method === 'POST') {
            const body = JSON.parse(String(init.body)) as Record<string, unknown>;
            trustPayloads.push(body);
            trusted = true;
            return jsonResponse({ ok: true });
          }
          if (url === '/api/browse' && init?.method === 'POST') {
            return jsonResponse({
              sessionId: 'sess-ua-trusted',
              parentNodeId: null,
              nodes: [],
              continuationPoint: null,
            } satisfies BrowseResponse);
          }
          throw new Error(`Unexpected request: ${init?.method ?? 'GET'} ${url}`);
        },
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<App initialSection="scanner" />);
      await waitFor(() => {
        expect(screen.getByLabelText(/IP ou Hostname alvo/i)).toBeInTheDocument();
      });

      await user.type(
        screen.getByLabelText(/IP ou Hostname alvo/i),
        '10.50.60.70',
      );
      await user.click(screen.getByRole('button', { name: /Iniciar Scan/i }));
      await waitFor(() => {
        expect(screen.getByText('PLC Seguro')).toBeInTheDocument();
      });

      // Open Connect modal and attempt connection -> untrusted cert error
      await user.click(screen.getByRole('button', { name: /^Conectar$/i }));
      const dialog = screen.getByRole('dialog');
      await user.click(
        within(dialog).getByRole('button', { name: /Conectar servidor/i }),
      );

      await waitFor(() => {
        expect(
          within(dialog).getByRole('button', {
            name: /Confiar neste certificado \(PKI\) e conectar/i,
          }),
        ).toBeInTheDocument();
      });
      expect(
        within(dialog).getByRole('button', {
          name: /Abrir Certificados \(PKI\)/i,
        }),
      ).toBeInTheDocument();

      // Test "Abrir Certificados (PKI)" closes modal, opens Certificados, and preserves Scanner search
      await user.click(
        within(dialog).getByRole('button', {
          name: /Abrir Certificados \(PKI\)/i,
        }),
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: /Certificados OPC UA \(PKI\)/i }),
      ).toBeInTheDocument();

      // Return to Scanner -> search result still preserved!
      await user.click(screen.getByRole('button', { name: /^Scanner$/i }));
      expect(screen.getByText('PLC Seguro')).toBeInTheDocument();

      // Re-open Connect modal, trigger untrusted error, and use 1-click "Confiar neste certificado (PKI) e conectar"
      await user.click(screen.getByRole('button', { name: /^Conectar$/i }));
      const dialog2 = screen.getByRole('dialog');
      await user.click(
        within(dialog2).getByRole('button', { name: /Conectar servidor/i }),
      );

      const trustAndConnectBtn = await within(dialog2).findByRole('button', {
        name: /Confiar neste certificado \(PKI\) e conectar/i,
      });
      await user.click(trustAndConnectBtn);

      // Calls POST /api/certificates/trust with thumbprint + action:'trust', then reconnects and navigates to Explorer
      await waitFor(() => {
        expect(
          screen.getByRole('heading', { name: /Servidores & Explorer/i }),
        ).toBeInTheDocument();
      });
      expect(trustPayloads).toEqual([{ thumbprint, action: 'trust' }]);
      expect(connectAttempts).toBe(3);
    });
  });
});
