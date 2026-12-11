import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpcRealtimeHandlers } from '../api/opcSignalR';
import App from '../App';
import type { ServerSession, SystemInfo } from '../types/hub';

vi.mock('../api/opcSignalR', () => ({
  createOpcRealtimeClient: vi.fn((handlers: OpcRealtimeHandlers) => ({
    start: async () => {
      handlers.onStatusChanged('connected');
    },
    stop: async () => {
      handlers.onStatusChanged('disconnected');
    },
  })),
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

const uaSession: ServerSession = {
  sessionId: 'sess-ua-1',
  protocol: 'opcUa',
  displayName: 'Prosys Sim',
  host: '127.0.0.1',
  endpointOrProgId: 'opc.tcp://127.0.0.1:53530/OPCUA/SimulationServer',
  state: 'connected',
  connectedAtUtc: '2026-12-11T10:00:00Z',
  lastError: null,
  diagnosticHint: null,
  securitySummary: 'None / None',
};

async function addManualTag(user: ReturnType<typeof userEvent.setup>, nodeId: string) {
  const input = screen.getByLabelText(/NodeId \/ ItemId/i);
  await user.clear(input);
  await user.type(input, nodeId);
  await user.click(screen.getByRole('button', { name: /^Adicionar$/i }));
  await waitFor(() => {
    expect(screen.getByText(nodeId)).toBeInTheDocument();
  });
}

describe('Monitoring smart trash button and confirmation modal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('removes the Ação column and per-row trash buttons from the monitoring table', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([uaSession]);
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="monitoring" />);
    const table = await screen.findByTestId('monitoring-table');

    // Empty state: Limpar button disabled and no Ação column header
    expect(screen.getByRole('button', { name: /^Limpar$/i })).toBeDisabled();
    expect(within(table).queryByRole('columnheader', { name: /^Ação$/i })).not.toBeInTheDocument();
    expect(within(table).getAllByRole('columnheader')).toHaveLength(7);

    // Add 2 tags and verify no per-row trash buttons exist
    await user.click(screen.getByRole('button', { name: /Adicionar tag/i }));
    await addManualTag(user, 'ns=2;s=Tag.Alpha');
    await addManualTag(user, 'ns=2;s=Tag.Beta');

    expect(
      within(table).queryByRole('button', { name: /Remover tag ns=2;s=Tag\.Alpha/i }),
    ).not.toBeInTheDocument();
    expect(
      within(table).queryByRole('button', { name: /Remover tag ns=2;s=Tag\.Beta/i }),
    ).not.toBeInTheDocument();

    const dataRows = within(table).getAllByRole('row').slice(1);
    expect(dataRows).toHaveLength(2);
    for (const row of dataRows) {
      expect(within(row).getAllByRole('cell')).toHaveLength(7);
    }
  });

  it('removes ONLY selected tags after modal confirmation and calls unsubscribeTags only for them when running', async () => {
    const user = userEvent.setup();
    const unsubscribeCalls: { sessionId: string; nodeIds: string[] }[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([uaSession]);
      if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
        return jsonResponse({ subscribed: true });
      }
      if (url === '/api/monitoring/read' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { sessionId: string; nodeIds: string[] };
        return jsonResponse(
          body.nodeIds.map((nodeId) => ({
            sessionId: body.sessionId,
            nodeId,
            displayName: nodeId,
            value: '42',
            rawType: 'Double',
            quality: 'good',
            statusCode: 'Good',
            sourceTimestampUtc: '2026-12-11T10:05:00Z',
            serverTimestampUtc: '2026-12-11T10:05:00Z',
            protocol: 'opcUa',
          })),
        );
      }
      if (url === '/api/monitoring/unsubscribe' && init?.method === 'POST') {
        unsubscribeCalls.push(
          JSON.parse(String(init.body)) as { sessionId: string; nodeIds: string[] },
        );
        return jsonResponse({ unsubscribed: true });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="monitoring" />);
    await screen.findByTestId('monitoring-table');

    await user.click(screen.getByRole('button', { name: /Adicionar tag/i }));
    await addManualTag(user, 'ns=2;s=Tag.1');
    await addManualTag(user, 'ns=2;s=Tag.2');
    await addManualTag(user, 'ns=2;s=Tag.3');

    // Start monitoring so tags are actively subscribed
    await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));
    await waitFor(() => {
      expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent('Lendo');
    });

    // Select 2 of 3 tags
    await user.click(screen.getByLabelText(/Selecionar tag ns=2;s=Tag\.1/i));
    await user.click(screen.getByLabelText(/Selecionar tag ns=2;s=Tag\.3/i));

    const trashBtn = screen.getByRole('button', { name: /Remover \(2\)/i });
    expect(trashBtn).toHaveAttribute('title', 'Remover 2 tag(s) selecionada(s)');

    // Clicking toolbar trash opens confirmation modal (never deletes directly)
    await user.click(trashBtn);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(
      within(dialog).getByText('Remover 2 tag(s) selecionada(s) do monitoramento?'),
    ).toBeInTheDocument();

    // Safe initial focus is on Cancelar
    const cancelBtn = within(dialog).getByRole('button', { name: /^Cancelar$/i });
    expect(cancelBtn).toHaveFocus();

    // Clicking backdrop must NOT close modal
    fireEvent.click(screen.getByTestId('monitoring-remove-backdrop'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Clicking Cancelar closes modal and preserves all 3 tags without calling unsubscribe
    await user.click(cancelBtn);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('ns=2;s=Tag.1')).toBeInTheDocument();
    expect(screen.getByText('ns=2;s=Tag.2')).toBeInTheDocument();
    expect(screen.getByText('ns=2;s=Tag.3')).toBeInTheDocument();
    expect(unsubscribeCalls).toHaveLength(0);

    // Re-open and confirm removal of the 2 selected tags
    await user.click(screen.getByRole('button', { name: /Remover \(2\)/i }));
    const dialogAgain = screen.getByRole('dialog');
    await user.click(
      within(dialogAgain).getByRole('button', { name: /Remover selecionadas/i }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    expect(unsubscribeCalls).toEqual([
      {
        sessionId: 'sess-ua-1',
        nodeIds: ['ns=2;s=Tag.1', 'ns=2;s=Tag.3'],
      },
    ]);
    expect(screen.queryByText('ns=2;s=Tag.1')).not.toBeInTheDocument();
    expect(screen.queryByText('ns=2;s=Tag.3')).not.toBeInTheDocument();
    expect(screen.getByText('ns=2;s=Tag.2')).toBeInTheDocument();
    // Selection is cleared -> toolbar button returns to Limpar
    expect(screen.getByRole('button', { name: /^Limpar$/i })).toBeEnabled();
  });

  it('clears all tags when no selection is active only after modal confirmation, and preserves all on cancel or X', async () => {
    const user = userEvent.setup();
    const unsubscribeCalls: { sessionId: string; nodeIds: string[] }[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = getRequestUrl(input);
      if (url === '/api/system/info') return jsonResponse(makeSystemInfo());
      if (url === '/api/health') return jsonResponse({ status: 'ok' });
      if (url === '/api/sessions') return jsonResponse([uaSession]);
      if (url === '/api/monitoring/subscribe' && init?.method === 'POST') {
        return jsonResponse({ subscribed: true });
      }
      if (url === '/api/monitoring/read' && init?.method === 'POST') {
        return jsonResponse([]);
      }
      if (url === '/api/monitoring/unsubscribe' && init?.method === 'POST') {
        unsubscribeCalls.push(
          JSON.parse(String(init.body)) as { sessionId: string; nodeIds: string[] },
        );
        return jsonResponse({ unsubscribed: true });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<App initialSection="monitoring" />);
    await screen.findByTestId('monitoring-table');

    await user.click(screen.getByRole('button', { name: /Adicionar tag/i }));
    await addManualTag(user, 'ns=2;s=All.A');
    await addManualTag(user, 'ns=2;s=All.B');

    await user.click(screen.getByRole('button', { name: /^Iniciar$/i }));
    await waitFor(() => {
      expect(screen.getByTestId('monitoring-state-badge')).toHaveTextContent('Lendo');
    });

    const clearBtn = screen.getByRole('button', { name: /^Limpar$/i });
    expect(clearBtn).toHaveAttribute('title', 'Limpar todas as 2 tags');

    // Open modal -> focus on Cancelar -> close via Cancelar preserves everything
    await user.click(clearBtn);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(
      within(dialog).getByText('Limpar todas as 2 tags do monitoramento?'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /^Cancelar$/i })).toHaveFocus();

    await user.click(within(dialog).getByRole('button', { name: /^Cancelar$/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('ns=2;s=All.A')).toBeInTheDocument();
    expect(screen.getByText('ns=2;s=All.B')).toBeInTheDocument();
    expect(unsubscribeCalls).toHaveLength(0);

    // Open again -> close via X preserves everything
    await user.click(clearBtn);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: /Fechar confirmação/i,
      }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('ns=2;s=All.A')).toBeInTheDocument();

    // Open again -> confirm "Limpar tudo" clears all tags and unsubscribes
    await user.click(clearBtn);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: /Limpar tudo/i }),
    );

    await waitFor(() => {
      expect(screen.getByText(/Nenhuma tag na lista/i)).toBeInTheDocument();
    });
    expect(unsubscribeCalls).toEqual([
      {
        sessionId: 'sess-ua-1',
        nodeIds: ['ns=2;s=All.A', 'ns=2;s=All.B'],
      },
    ]);
    expect(screen.getByRole('button', { name: /^Limpar$/i })).toBeDisabled();
  });
});
