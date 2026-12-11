import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MonitoredTagItem, ServerSession } from '../types/hub';
import { MonitoringView } from '../views/MonitoringView';

const sampleSessionA: ServerSession = {
  sessionId: 'sess-ua-a',
  protocol: 'opcUa',
  displayName: 'Alpha PLC',
  host: '10.0.0.10',
  endpointOrProgId: 'opc.tcp://10.0.0.10:4840',
  state: 'connected',
  connectedAtUtc: '2026-12-11T10:00:00Z',
  lastError: null,
  diagnosticHint: null,
  securitySummary: 'None / None',
};

const sampleSessionB: ServerSession = {
  sessionId: 'sess-da-b',
  protocol: 'opcDa',
  displayName: 'Beta Matrikon',
  host: '10.0.0.20',
  endpointOrProgId: 'Matrikon.OPC.Simulation.1',
  state: 'connected',
  connectedAtUtc: '2026-12-11T10:01:00Z',
  lastError: null,
  diagnosticHint: null,
  securitySummary: 'DCOM',
};

function makeSampleTags(): MonitoredTagItem[] {
  return [
    {
      key: 'sess-ua-a::ns=2;s=Tank.Level',
      sessionId: sampleSessionA.sessionId,
      sessionDisplayName: sampleSessionA.displayName,
      nodeId: 'ns=2;s=Tank.Level',
      displayName: 'Tank Level',
      tagPath: 'Area1/Tank/Level',
      protocol: 'opcUa',
      samplingIntervalMs: 1000,
      paused: false,
      latestValue: {
        sessionId: sampleSessionA.sessionId,
        nodeId: 'ns=2;s=Tank.Level',
        displayName: 'Tank Level',
        value: '100',
        rawType: 'Double',
        quality: 'good',
        statusCode: 'Good',
        sourceTimestampUtc: '2026-12-11T12:00:30Z',
        serverTimestampUtc: '2026-12-11T12:00:30Z',
        protocol: 'opcUa',
      },
    },
    {
      key: 'sess-da-b::Line1.Offset',
      sessionId: sampleSessionB.sessionId,
      sessionDisplayName: sampleSessionB.displayName,
      nodeId: 'Line1.Offset',
      displayName: 'Line Offset',
      tagPath: 'Line1/Offset',
      protocol: 'opcDa',
      samplingIntervalMs: 1000,
      paused: false,
      latestValue: {
        sessionId: sampleSessionB.sessionId,
        nodeId: 'Line1.Offset',
        displayName: 'Line Offset',
        value: '-5',
        rawType: 'Int32',
        quality: 'uncertain',
        statusCode: 'Uncertain',
        sourceTimestampUtc: '2026-12-11T12:00:10Z',
        serverTimestampUtc: '2026-12-11T12:00:10Z',
        protocol: 'opcDa',
      },
    },
    {
      key: 'sess-ua-a::ns=2;s=Pump.Speed',
      sessionId: sampleSessionA.sessionId,
      sessionDisplayName: sampleSessionA.displayName,
      nodeId: 'ns=2;s=Pump.Speed',
      displayName: 'Pump Speed',
      tagPath: 'Area2/Pump/Speed',
      protocol: 'opcUa',
      samplingIntervalMs: 1000,
      paused: false,
      latestValue: {
        sessionId: sampleSessionA.sessionId,
        nodeId: 'ns=2;s=Pump.Speed',
        displayName: 'Pump Speed',
        value: '2',
        rawType: 'Float',
        quality: 'bad',
        statusCode: 'BadSensorFailure',
        sourceTimestampUtc: '2026-12-11T12:00:20Z',
        serverTimestampUtc: '2026-12-11T12:00:20Z',
        protocol: 'opcUa',
      },
    },
  ];
}

function renderMonitoringView(tags = makeSampleTags()) {
  return render(
    <MonitoringView
      sessions={[sampleSessionA, sampleSessionB]}
      monitoredTags={tags}
      isRunning={true}
      realtimeStatus="connected"
      onStartMonitoring={vi.fn(async () => {})}
      onStopMonitoring={vi.fn(async () => {})}
      onReadBatch={vi.fn(async () => {})}
      onSubscribeManualNode={vi.fn(async () => ({
        addedCount: 1,
        totalCount: 1,
        isRunning: true,
      }))}
      onUnsubscribeNode={vi.fn(async () => {})}
      onRemoveTags={vi.fn(async () => {})}
      onUnsubscribeAll={vi.fn(async () => {})}
    />,
  );
}

function getColumnValues(table: HTMLElement, colKey: string): string[] {
  const rows = within(table).getAllByRole('row').slice(1);
  return rows.map((row) => {
    const cell = row.querySelector(`td[data-col-key="${colKey}"]`);
    return (cell?.textContent ?? '').trim();
  });
}

describe('MonitoringView advanced table features', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    try {
      window.localStorage?.removeItem?.('ia-opc-client-monitoring-col-widths');
      window.localStorage?.removeItem?.('ia-opc-client-monitoring-col-order');
      window.localStorage?.removeItem?.('ia-opc-client-monitoring-col-hidden');
    } catch {
      // Ignore environments without full localStorage
    }
  });

  it('1. sorts ascending, descending, and resets to original order including numeric sorting on Valor (-5, 2, 100)', async () => {
    const user = userEvent.setup();
    renderMonitoringView();

    const table = screen.getByTestId('monitoring-table');
    const valueHeader = table.querySelector('th[data-col-key="value"]')!;
    expect(valueHeader).toHaveAttribute('aria-sort', 'none');

    // Original order: 100, -5, 2
    expect(getColumnValues(table, 'value')).toEqual(['100', '-5', '2']);

    const sortValueBtn = screen.getByRole('button', { name: /Ordenar por Valor/i });

    // Click 1 -> ascending numeric: -5, 2, 100
    await user.click(sortValueBtn);
    expect(valueHeader).toHaveAttribute('aria-sort', 'ascending');
    expect(getColumnValues(table, 'value')).toEqual(['-5', '2', '100']);

    // Click 2 -> descending numeric: 100, 2, -5
    await user.click(sortValueBtn);
    expect(valueHeader).toHaveAttribute('aria-sort', 'descending');
    expect(getColumnValues(table, 'value')).toEqual(['100', '2', '-5']);

    // Click 3 -> reset to original order: 100, -5, 2
    await user.click(sortValueBtn);
    expect(valueHeader).toHaveAttribute('aria-sort', 'none');
    expect(getColumnValues(table, 'value')).toEqual(['100', '-5', '2']);
  });

  it('2. hides and restores columns via header right-click context menu and Colunas popover, preventing 0 visible columns', async () => {
    const user = userEvent.setup();
    renderMonitoringView();

    const table = screen.getByTestId('monitoring-table');
    expect(table.querySelector('th[data-col-key="type"]')).toBeInTheDocument();

    // Right-click "Tipo" column header -> hide column
    fireEvent.contextMenu(table.querySelector('th[data-col-key="type"]')!, {
      clientX: 300,
      clientY: 120,
    });
    await user.click(screen.getByRole('menuitem', { name: /Ocultar coluna/i }));

    expect(table.querySelector('th[data-col-key="type"]')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Colunas \(5\/6\)/i })).toBeInTheDocument();

    // Open Colunas popover and hide 4 more columns (leaving only "Valor")
    await user.click(screen.getByRole('button', { name: /Colunas \(5\/6\)/i }));
    const popover = screen.getByRole('dialog', { name: /Configurar colunas visíveis/i });

    await user.click(within(popover).getByLabelText('Sessão'));
    await user.click(within(popover).getByLabelText('Tag / NodeId'));
    await user.click(within(popover).getByLabelText('Qualidade'));
    await user.click(within(popover).getByLabelText('Timestamp'));

    // Only "Valor" remains visible -> its checkbox MUST be disabled so 0 columns is impossible
    const valorCheckbox = within(popover).getByLabelText('Valor');
    expect(valorCheckbox).toBeChecked();
    expect(valorCheckbox).toBeDisabled();
    expect(screen.getByRole('button', { name: /Colunas \(1\/6\)/i })).toBeInTheDocument();

    // Re-check "Tipo" via popover -> now 2 visible and Valor is enabled again
    await user.click(within(popover).getByLabelText('Tipo'));
    expect(table.querySelector('th[data-col-key="type"]')).toBeInTheDocument();
    expect(within(popover).getByLabelText('Valor')).toBeEnabled();

    // Click "Restaurar padrão" -> all 6 columns visible again
    await user.click(within(popover).getByRole('button', { name: /Restaurar padrão/i }));
    expect(screen.getByRole('button', { name: /^Colunas$/i })).toBeInTheDocument();
    expect(table.querySelectorAll('thead th[data-col-key]')).toHaveLength(6);
  });

  it('3. reorders columns via drag-and-drop and updates the rendered order of headers and row cells', () => {
    renderMonitoringView();

    const table = screen.getByTestId('monitoring-table');
    const getHeaderOrder = () =>
      Array.from(table.querySelectorAll('thead th[data-col-key]')).map((el) =>
        el.getAttribute('data-col-key'),
      );
    const getFirstRowCellOrder = () => {
      const firstRow = within(table).getAllByRole('row')[1];
      return Array.from(firstRow.querySelectorAll('td[data-col-key]')).map((el) =>
        el.getAttribute('data-col-key'),
      );
    };

    expect(getHeaderOrder()).toEqual([
      'session',
      'nodeId',
      'value',
      'quality',
      'timestamp',
      'type',
    ]);

    const valueHeader = table.querySelector('th[data-col-key="value"]')!;
    const sessionHeader = table.querySelector('th[data-col-key="session"]')!;

    const dataTransfer = {
      effectAllowed: 'move',
      dropEffect: 'move',
      types: ['text/plain'],
      setData: vi.fn(),
      getData: vi.fn(() => 'value'),
    };

    // Drag "Valor" onto "Sessão"
    fireEvent.dragStart(valueHeader, { dataTransfer });
    fireEvent.dragOver(sessionHeader, { dataTransfer });
    fireEvent.drop(sessionHeader, { dataTransfer });
    fireEvent.dragEnd(valueHeader);

    const expectedOrder = [
      'value',
      'session',
      'nodeId',
      'quality',
      'timestamp',
      'type',
    ];
    expect(getHeaderOrder()).toEqual(expectedOrder);
    expect(getFirstRowCellOrder()).toEqual(expectedOrder);

    // Dragging the resize handle must NOT reorder columns
    const resizeHandle = screen.getByTestId('col-resize-nodeId');
    expect(resizeHandle).toHaveAttribute('draggable', 'false');
    fireEvent.dragStart(resizeHandle, { dataTransfer });
    fireEvent.drop(table.querySelector('th[data-col-key="type"]')!, {
      dataTransfer: { ...dataTransfer, getData: () => '' },
    });
    expect(getHeaderOrder()).toEqual(expectedOrder);
  });

  it('4. filters monitored tags in memory, displays "Exibindo X de Y tags", and restores all when cleared', async () => {
    const user = userEvent.setup();
    renderMonitoringView();

    const searchInput = screen.getByLabelText(/Pesquisar tags monitoradas/i);
    const countBadge = screen.getByTestId('monitoring-count-badge');

    expect(countBadge).toHaveTextContent('3 tags');

    // Filter by tagPath / displayName
    await user.type(searchInput, 'Area2');
    expect(countBadge).toHaveTextContent('Exibindo 1 de 3 tags');
    expect(screen.getByText('ns=2;s=Pump.Speed')).toBeInTheDocument();
    expect(screen.queryByText('ns=2;s=Tank.Level')).not.toBeInTheDocument();
    expect(screen.queryByText('Line1.Offset')).not.toBeInTheDocument();

    // Filter matching nothing -> friendly empty state + Limpar filtro button
    await user.clear(searchInput);
    await user.type(searchInput, 'TagInexistenteXYZ');
    expect(countBadge).toHaveTextContent('Exibindo 0 de 3 tags');
    expect(screen.getByText(/Nenhuma tag corresponde ao filtro/i)).toBeInTheDocument();

    // Click Limpar filtro -> restores all 3 tags
    await user.click(screen.getByRole('button', { name: /Limpar filtro/i }));
    expect(searchInput).toHaveValue('');
    expect(countBadge).toHaveTextContent('3 tags');
    expect(screen.getByText('ns=2;s=Tank.Level')).toBeInTheDocument();
    expect(screen.getByText('Line1.Offset')).toBeInTheDocument();
    expect(screen.getByText('ns=2;s=Pump.Speed')).toBeInTheDocument();
  });

  it('5. partitions numeric values before text in mixed Valor sorting deterministically', async () => {
    const user = userEvent.setup();
    const makeValueTag = (id: string, value: string): MonitoredTagItem => ({
      key: `sess-ua-a::ns=2;s=${id}`,
      sessionId: sampleSessionA.sessionId,
      sessionDisplayName: sampleSessionA.displayName,
      nodeId: `ns=2;s=${id}`,
      displayName: id,
      tagPath: `Mix/${id}`,
      protocol: 'opcUa',
      samplingIntervalMs: 1000,
      paused: false,
      latestValue: {
        sessionId: sampleSessionA.sessionId,
        nodeId: `ns=2;s=${id}`,
        displayName: id,
        value,
        rawType: 'String',
        quality: 'good',
        statusCode: 'Good',
        sourceTimestampUtc: '2026-12-11T12:00:00Z',
        serverTimestampUtc: '2026-12-11T12:00:00Z',
        protocol: 'opcUa',
      },
    });

    // Case A: ['-5x', '-2', '-10'] -> ascending must be ['-10', '-2', '-5x']
    const firstRender = renderMonitoringView([
      makeValueTag('A', '-5x'),
      makeValueTag('B', '-2'),
      makeValueTag('C', '-10'),
    ]);
    let table = screen.getByTestId('monitoring-table');
    let sortValueBtn = screen.getByRole('button', { name: /Ordenar por Valor/i });

    await user.click(sortValueBtn);
    expect(getColumnValues(table, 'value')).toEqual(['-10', '-2', '-5x']);

    await user.click(sortValueBtn);
    expect(getColumnValues(table, 'value')).toEqual(['-5x', '-2', '-10']);
    firstRender.unmount();

    // Case B: ['200ms', '1e3', '500'] -> ascending must be ['500', '1e3', '200ms']
    renderMonitoringView([
      makeValueTag('D', '200ms'),
      makeValueTag('E', '1e3'),
      makeValueTag('F', '500'),
    ]);
    table = screen.getByTestId('monitoring-table');
    sortValueBtn = screen.getByRole('button', { name: /Ordenar por Valor/i });

    await user.click(sortValueBtn);
    expect(getColumnValues(table, 'value')).toEqual(['500', '1e3', '200ms']);

    await user.click(sortValueBtn);
    expect(getColumnValues(table, 'value')).toEqual(['200ms', '1e3', '500']);
  });

  it('6. resolves Shift+Click anchor by tag key after sorting and filtering', async () => {
    const user = userEvent.setup();
    renderMonitoringView();

    const table = screen.getByTestId('monitoring-table');
    const getSelectedNodeIds = () =>
      within(table)
        .getAllByRole('row')
        .slice(1)
        .filter((row) => row.getAttribute('aria-selected') === 'true')
        .map((row) =>
          (row.querySelector('td[data-col-key="nodeId"]')?.textContent ?? '').trim(),
        );

    // Original order: Tank.Level (100), Line1.Offset (-5), Pump.Speed (2)
    // Click Tank.Level (index 0) to set anchor = Tank.Level
    const initialRows = within(table).getAllByRole('row').slice(1);
    fireEvent.click(initialRows[0]);
    expect(getSelectedNodeIds()).toEqual(['ns=2;s=Tank.Level']);

    // Sort by Valor ascending -> order becomes: Line1.Offset (-5), Pump.Speed (2), Tank.Level (100)
    await user.click(screen.getByRole('button', { name: /Ordenar por Valor/i }));
    const sortedRows = within(table).getAllByRole('row').slice(1);
    expect(getColumnValues(table, 'nodeId')).toEqual([
      'Line1.Offset',
      'ns=2;s=Pump.Speed',
      'ns=2;s=Tank.Level',
    ]);

    // Shift+Click on Pump.Speed (index 1) -> anchor is Tank.Level (now index 2), so range is [1..2]
    fireEvent.click(sortedRows[1], { shiftKey: true });
    expect(getSelectedNodeIds()).toEqual(['ns=2;s=Pump.Speed', 'ns=2;s=Tank.Level']);

    // Now filter out the anchor (Tank.Level) by searching "Line1"
    const searchInput = screen.getByLabelText(/Pesquisar tags monitoradas/i);
    await user.type(searchInput, 'Line1');
    const filteredRows = within(table).getAllByRole('row').slice(1);
    expect(filteredRows).toHaveLength(1);

    // Shift+Click on Line1.Offset when anchor is not visible -> selects ONLY Line1.Offset and updates anchor
    fireEvent.click(filteredRows[0], { shiftKey: true });
    expect(getSelectedNodeIds()).toEqual(['Line1.Offset']);

    // Clear filter and Shift+Click Pump.Speed (index 1) -> new anchor is Line1.Offset (index 0), range [0..1]
    await user.clear(searchInput);
    const restoredRows = within(table).getAllByRole('row').slice(1);
    fireEvent.click(restoredRows[1], { shiftKey: true });
    expect(getSelectedNodeIds()).toEqual(['Line1.Offset', 'ns=2;s=Pump.Speed']);
  });

  it('7. disables Copiar (Excel) when filter yields 0 visible tags and nothing is selected', async () => {
    const user = userEvent.setup();
    renderMonitoringView();

    const copyBtn = screen.getByRole('button', { name: /Copiar \(Excel/i });
    expect(copyBtn).toBeEnabled();

    const searchInput = screen.getByLabelText(/Pesquisar tags monitoradas/i);
    await user.type(searchInput, 'SemCorrespondenciaXYZ');

    expect(screen.getByTestId('monitoring-count-badge')).toHaveTextContent(
      'Exibindo 0 de 3 tags',
    );
    expect(copyBtn).toBeDisabled();

    // Clearing filter re-enables the button
    await user.clear(searchInput);
    expect(copyBtn).toBeEnabled();
  });
});
