import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Activity,
  AlertCircle,
  Check,
  Clock,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react';
import { HubApiError } from '../api/hubClient';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import type {
  MonitoredTagItem,
  RealtimeStatus,
  ServerSession,
} from '../types/hub';
import {
  buildMonitoringClipboardTsv,
  buildMonitoringExport,
  triggerTextDownload,
} from '../utils/exportData';
import { formatTimestampByMode } from '../utils/formatters';
import { getQualityMeta, PROTOCOL_META } from '../utils/protocolMeta';

interface MonitoringViewProps {
  sessions: ServerSession[];
  monitoredTags: MonitoredTagItem[];
  isRunning: boolean;
  realtimeStatus: RealtimeStatus;
  onStartMonitoring: () => Promise<void>;
  onStopMonitoring: () => Promise<void>;
  onReadBatch: () => Promise<void>;
  onSubscribeManualNode: (
    session: ServerSession,
    nodeId: string,
    samplingIntervalMs: number,
  ) => Promise<{ addedCount: number; totalCount: number; isRunning: boolean }>;
  onUnsubscribeNode: (item: MonitoredTagItem) => Promise<void>;
  onUnsubscribeAll: () => Promise<void>;
}

interface RowContextMenuState {
  x: number;
  y: number;
  item: MonitoredTagItem;
}

type ResizableColumnKey =
  | 'session'
  | 'nodeId'
  | 'value'
  | 'quality'
  | 'timestamp'
  | 'type';

type ColumnWidths = Record<ResizableColumnKey, number>;

const COLUMN_WIDTHS_STORAGE_KEY = 'ia-opc-client-monitoring-col-widths';
const MIN_COLUMN_WIDTH = 80;
const MAX_COLUMN_WIDTH = 720;

const DEFAULT_COLUMN_WIDTHS: ColumnWidths = {
  session: 170,
  nodeId: 260,
  value: 220,
  quality: 120,
  timestamp: 185,
  type: 100,
};

function clampColumnWidth(value: number): number {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(value)));
}

function loadSavedColumnWidths(): ColumnWidths {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_COLUMN_WIDTHS };
    }
    const raw = window.localStorage.getItem(COLUMN_WIDTHS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_COLUMN_WIDTHS };
    const parsed = JSON.parse(raw) as Partial<Record<ResizableColumnKey, unknown>>;
    const next: ColumnWidths = { ...DEFAULT_COLUMN_WIDTHS };
    for (const key of Object.keys(DEFAULT_COLUMN_WIDTHS) as ResizableColumnKey[]) {
      const candidate = parsed[key];
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        next[key] = clampColumnWidth(candidate);
      }
    }
    return next;
  } catch {
    return { ...DEFAULT_COLUMN_WIDTHS };
  }
}

function saveColumnWidths(widths: ColumnWidths): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(COLUMN_WIDTHS_STORAGE_KEY, JSON.stringify(widths));
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'range',
  'color',
  'file',
  'image',
]);

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has((target.type || 'text').toLowerCase());
  }
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return target.isContentEditable;
}

export function MonitoringView({
  sessions,
  monitoredTags,
  isRunning,
  realtimeStatus,
  onStartMonitoring,
  onStopMonitoring,
  onReadBatch,
  onSubscribeManualNode,
  onUnsubscribeNode,
  onUnsubscribeAll,
}: MonitoringViewProps) {
  const [timestampMode, setTimestampMode] = useState<'utc' | 'local'>('utc');
  const [showManualForm, setShowManualForm] = useState(false);

  const [readingBatch, setReadingBatch] = useState(false);
  const [togglingRun, setTogglingRun] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const lastSelectedIndexRef = useRef<number | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [rowMenu, setRowMenu] = useState<RowContextMenuState | null>(null);
  const handleCloseRowMenu = useCallback(() => setRowMenu(null), []);

  const [colWidths, setColWidths] = useState<ColumnWidths>(loadSavedColumnWidths);
  const [resizingCol, setResizingCol] = useState<ResizableColumnKey | null>(null);
  const activeResizeRef = useRef<{
    col: ResizableColumnKey;
    startX: number;
    startWidth: number;
  } | null>(null);
  const activeResizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    saveColumnWidths(colWidths);
  }, [colWidths]);

  useEffect(() => {
    return () => {
      activeResizeCleanupRef.current?.();
    };
  }, []);

  const startColumnResize = useCallback(
    (col: ResizableColumnKey, startX: number) => {
      activeResizeCleanupRef.current?.();
      activeResizeRef.current = {
        col,
        startX,
        startWidth: colWidths[col],
      };
      setResizingCol(col);

      const handleMove = (clientX: number) => {
        const drag = activeResizeRef.current;
        if (!drag) return;
        const delta = clientX - drag.startX;
        const nextWidth = clampColumnWidth(drag.startWidth + delta);
        setColWidths((prev) =>
          prev[drag.col] === nextWidth ? prev : { ...prev, [drag.col]: nextWidth },
        );
      };

      const onMouseMove = (ev: globalThis.MouseEvent) => handleMove(ev.clientX);
      const onPointerMove = (ev: globalThis.PointerEvent) => handleMove(ev.clientX);

      const cleanup = () => {
        activeResizeRef.current = null;
        setResizingCol(null);
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('mouseup', cleanup);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        activeResizeCleanupRef.current = null;
      };

      activeResizeCleanupRef.current = cleanup;

      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('mouseup', cleanup);
      window.addEventListener('pointerup', cleanup);
      window.addEventListener('pointercancel', cleanup);
    },
    [colWidths],
  );

  const handleResetColumnWidths = useCallback(() => {
    setColWidths({ ...DEFAULT_COLUMN_WIDTHS });
  }, []);

  const handleResizeKeyDown = useCallback(
    (col: ResizableColumnKey, event: ReactKeyboardEvent<HTMLSpanElement>) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setColWidths((prev) => ({
          ...prev,
          [col]: clampColumnWidth(prev[col] - 16),
        }));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        setColWidths((prev) => ({
          ...prev,
          [col]: clampColumnWidth(prev[col] + 16),
        }));
      } else if (event.key === 'Home' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleResetColumnWidths();
      }
    },
    [handleResetColumnWidths],
  );

  const renderResizeHandle = (col: ResizableColumnKey, label: string) => (
    <span
      role="separator"
      aria-orientation="vertical"
      aria-label={`Redimensionar coluna ${label}`}
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuemax={MAX_COLUMN_WIDTH}
      aria-valuenow={colWidths[col]}
      tabIndex={0}
      data-testid={`col-resize-${col}`}
      className={`col-resize-handle ${
        resizingCol === col ? 'col-resize-handle--active' : ''
      }`}
      title="Arraste para redimensionar · Duplo clique para restaurar larguras padrão"
      onMouseDown={(e: MouseEvent<HTMLSpanElement>) => {
        e.preventDefault();
        e.stopPropagation();
        startColumnResize(col, e.clientX);
      }}
      onPointerDown={(e: ReactPointerEvent<HTMLSpanElement>) => {
        e.preventDefault();
        e.stopPropagation();
        startColumnResize(col, e.clientX);
      }}
      onDoubleClick={(e: MouseEvent<HTMLSpanElement>) => {
        e.preventDefault();
        e.stopPropagation();
        handleResetColumnWidths();
      }}
      onKeyDown={(e) => handleResizeKeyDown(col, e)}
    />
  );

  const totalTableWidth =
    38 +
    colWidths.session +
    colWidths.nodeId +
    colWidths.value +
    colWidths.quality +
    colWidths.timestamp +
    colWidths.type +
    56;

  const tagSessions = useMemo(
    () => sessions.filter((s) => s.protocol !== 'opcAe'),
    [sessions],
  );
  const connectedSessionIds = useMemo(
    () => new Set(sessions.map((s) => s.sessionId)),
    [sessions],
  );
  const [manualSessionId, setManualSessionId] = useState<string>('');
  const [manualNodeId, setManualNodeId] = useState('');
  const [samplingMs, setSamplingMs] = useState('1000');
  const [addingManual, setAddingManual] = useState(false);

  const effectiveSessionId =
    manualSessionId && tagSessions.some((s) => s.sessionId === manualSessionId)
      ? manualSessionId
      : tagSessions[0]?.sessionId ?? '';

  // Keep selectedKeys aligned when items are removed
  useEffect(() => {
    const validKeys = new Set(monitoredTags.map((t) => t.key));
    setSelectedKeys((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (validKeys.has(k)) {
          next.add(k);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [monitoredTags]);

  // Clear toast timer on unmount
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((message: string) => {
    setToastMsg(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  const copyPlainText = useCallback(
    async (text: string, confirmation: string) => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          showToast(confirmation);
        } else {
          setErrorMsg('Área de transferência indisponível neste navegador.');
        }
      } catch {
        setErrorMsg('Não foi possível copiar para a área de transferência.');
      }
    },
    [showToast],
  );

  const selectedItems = useMemo(
    () => monitoredTags.filter((item) => selectedKeys.has(item.key)),
    [monitoredTags, selectedKeys],
  );

  const allSelected =
    monitoredTags.length > 0 && selectedItems.length === monitoredTags.length;
  const someSelected =
    selectedItems.length > 0 && selectedItems.length < monitoredTags.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  const handleCopyExcel = useCallback(
    async (targetItems?: MonitoredTagItem[]) => {
      const source =
        targetItems && targetItems.length > 0
          ? targetItems
          : selectedItems.length > 0
            ? selectedItems
            : monitoredTags;
      if (source.length === 0) return;

      const tsv = buildMonitoringClipboardTsv(source, timestampMode);
      await copyPlainText(
        tsv,
        `${source.length} ${source.length === 1 ? 'linha copiada' : 'linhas copiadas'} para Excel / Bloco de Notas (TSV).`,
      );
    },
    [selectedItems, monitoredTags, timestampMode, copyPlainText],
  );

  // Ctrl+C copies selected rows in TSV when no input is focused and no text is selected manually
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== 'c'
      ) {
        return;
      }
      if (selectedItems.length === 0) return;
      if (isEditableElement(document.activeElement)) return;
      const selectionText = window.getSelection?.()?.toString().trim() ?? '';
      if (selectionText.length > 0) return;

      event.preventDefault();
      void handleCopyExcel(selectedItems);
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedItems, handleCopyExcel]);

  const startableCount = useMemo(
    () =>
      monitoredTags.filter((item) => connectedSessionIds.has(item.sessionId))
        .length,
    [monitoredTags, connectedSessionIds],
  );

  const monitoringState = useMemo(() => {
    if (isRunning && monitoredTags.length > 0) {
      return {
        label: 'Lendo',
        badgeClass: 'badge badge--ok',
        ledClass: 'led led--ok led--pulse',
      };
    }
    if (monitoredTags.length > 0) {
      return {
        label: 'Parado',
        badgeClass: 'badge badge--warn',
        ledClass: 'led led--warn',
      };
    }
    return {
      label: 'Parado',
      badgeClass: 'badge badge--neutral',
      ledClass: 'led led--muted',
    };
  }, [isRunning, monitoredTags.length]);

  const busyTransition = togglingRun || clearingAll;

  const handleToggleRun = async () => {
    setTogglingRun(true);
    setErrorMsg(null);
    try {
      if (isRunning) {
        await onStopMonitoring();
      } else {
        await onStartMonitoring();
      }
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : isRunning
            ? 'Falha ao parar leitura das tags.'
            : 'Falha ao iniciar leitura das tags.',
      );
    } finally {
      setTogglingRun(false);
    }
  };

  const handleReadBatchClick = async () => {
    setReadingBatch(true);
    setErrorMsg(null);
    try {
      await onReadBatch();
      showToast('Leitura pontual concluída.');
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao ler lote de tags monitoradas.',
      );
    } finally {
      setReadingBatch(false);
    }
  };

  const handleClearAllClick = async () => {
    setClearingAll(true);
    setErrorMsg(null);
    try {
      await onUnsubscribeAll();
      setSelectedKeys(new Set());
      lastSelectedIndexRef.current = null;
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao limpar as tags monitoradas.',
      );
    } finally {
      setClearingAll(false);
    }
  };

  const handleRemoveItem = useCallback(
    async (item: MonitoredTagItem) => {
      setRemovingKey(item.key);
      setErrorMsg(null);
      try {
        await onUnsubscribeNode(item);
      } catch (error) {
        setErrorMsg(
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao remover tag da lista.',
        );
      } finally {
        setRemovingKey(null);
      }
    },
    [onUnsubscribeNode],
  );

  const handleAddManualSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const targetSession = tagSessions.find(
      (s) => s.sessionId === effectiveSessionId,
    );
    const cleanedNodeId = manualNodeId.trim();
    if (!targetSession || !cleanedNodeId) {
      setErrorMsg('Selecione uma sessão UA/DA ativa e informe o NodeId / ItemId.');
      return;
    }

    const parsedSampling = Number.parseInt(samplingMs, 10);
    const interval = Number.isFinite(parsedSampling)
      ? Math.min(60000, Math.max(50, parsedSampling))
      : 1000;

    setAddingManual(true);
    setErrorMsg(null);
    try {
      const res = await onSubscribeManualNode(
        targetSession,
        cleanedNodeId,
        interval,
      );
      setManualNodeId('');
      showToast(
        res.isRunning
          ? `Tag "${cleanedNodeId}" adicionada e lendo em tempo real.`
          : `Tag "${cleanedNodeId}" adicionada (Parado — clique em Iniciar para ler).`,
      );
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao adicionar tag manualmente.',
      );
    } finally {
      setAddingManual(false);
    }
  };

  const handleExport = (format: 'csv' | 'tsv') => {
    if (monitoredTags.length === 0) return;
    const delimiter = format === 'csv' ? ',' : '\t';
    const content = buildMonitoringExport(monitoredTags, delimiter, timestampMode);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    triggerTextDownload(
      content,
      `ia-opc-monitoring-${stamp}.${format}`,
      format === 'csv'
        ? 'text/csv;charset=utf-8'
        : 'text/tab-separated-values;charset=utf-8',
    );
  };

  const handleToggleSelectAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set());
      lastSelectedIndexRef.current = null;
    } else {
      setSelectedKeys(new Set(monitoredTags.map((item) => item.key)));
    }
  };

  const handleToggleRowCheckbox = (index: number, key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    lastSelectedIndexRef.current = index;
  };

  const handleRowClick = (
    event: MouseEvent<HTMLTableRowElement>,
    index: number,
    key: string,
  ) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest('button, input, a')) {
      return;
    }

    if (event.shiftKey && lastSelectedIndexRef.current !== null) {
      const start = Math.min(lastSelectedIndexRef.current, index);
      const end = Math.max(lastSelectedIndexRef.current, index);
      setSelectedKeys((prev) => {
        const next = new Set(event.ctrlKey || event.metaKey ? prev : []);
        for (let i = start; i <= end; i += 1) {
          const tag = monitoredTags[i];
          if (tag) next.add(tag.key);
        }
        return next;
      });
      return;
    }

    if (event.ctrlKey || event.metaKey) {
      handleToggleRowCheckbox(index, key);
      return;
    }

    setSelectedKeys((prev) => {
      if (prev.size === 1 && prev.has(key)) {
        return new Set();
      }
      return new Set([key]);
    });
    lastSelectedIndexRef.current = index;
  };

  const rowMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!rowMenu) return [];
    const { item } = rowMenu;
    const fullValue = item.latestValue
      ? item.latestValue.value ?? '(null)'
      : '';

    return [
      {
        id: 'copy-node-id',
        label: 'Copiar NodeId / ItemId',
        icon: Copy,
        onSelect: () =>
          void copyPlainText(item.nodeId, `NodeId "${item.nodeId}" copiado.`),
      },
      {
        id: 'copy-full-value',
        label: 'Copiar Valor completo',
        icon: Copy,
        disabled: !item.latestValue,
        onSelect: () =>
          void copyPlainText(fullValue, 'Valor completo copiado.'),
      },
      {
        id: 'copy-row-tsv',
        label: 'Copiar linha (Excel / TSV)',
        icon: FileSpreadsheet,
        dividerBefore: true,
        onSelect: () => void handleCopyExcel([item]),
      },
      {
        id: 'copy-selected-tsv',
        label:
          selectedItems.length > 0
            ? `Copiar selecionadas (${selectedItems.length}) (Excel / TSV)`
            : 'Copiar selecionadas (Excel / TSV)',
        icon: FileSpreadsheet,
        disabled: selectedItems.length === 0,
        onSelect: () => void handleCopyExcel(selectedItems),
      },
      {
        id: 'remove-row',
        label: 'Remover tag',
        icon: Trash2,
        danger: true,
        dividerBefore: true,
        disabled: busyTransition || removingKey === item.key,
        onSelect: () => void handleRemoveItem(item),
      },
    ];
  }, [
    rowMenu,
    selectedItems,
    busyTransition,
    removingKey,
    copyPlainText,
    handleCopyExcel,
    handleRemoveItem,
  ]);

  const realtimeBadge = (() => {
    switch (realtimeStatus) {
      case 'connected':
        return { label: 'SignalR', className: 'badge badge--ok', led: 'led led--ok' };
      case 'connecting':
      case 'reconnecting':
        return {
          label: 'Reconectando',
          className: 'badge badge--warn',
          led: 'led led--warn',
        };
      default:
        return {
          label: 'Manual',
          className: 'badge badge--neutral',
          led: 'led led--muted',
        };
    }
  })();

  return (
    <section
      className="view-sticky-shell"
      aria-labelledby="monitoring-heading"
    >
      <div className="view-header">
        <div className="view-title-row">
          <h1 id="monitoring-heading" className="view-title">
            Monitoramento (UA / DA)
          </h1>
          <span
            className={monitoringState.badgeClass}
            data-testid="monitoring-state-badge"
            role="status"
            aria-live="polite"
          >
            <span className={monitoringState.ledClass} aria-hidden="true" />
            <span>{monitoringState.label}</span>
          </span>
          <span className={realtimeBadge.className} title="Canal SignalR em tempo real">
            <span className={realtimeBadge.led} aria-hidden="true" />
            <span>{realtimeBadge.label}</span>
          </span>
        </div>

        <div className="view-actions">
          <button
            type="button"
            className={`btn btn--sm ${isRunning ? 'btn--warn-ghost' : 'btn--primary'}`}
            disabled={
              busyTransition || (!isRunning && startableCount === 0)
            }
            onClick={() => void handleToggleRun()}
          >
            {togglingRun ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : isRunning ? (
              <Square size={13} aria-hidden="true" />
            ) : (
              <Play size={14} aria-hidden="true" />
            )}
            <span>
              {togglingRun
                ? isRunning
                  ? 'Parando…'
                  : 'Iniciando…'
                : isRunning
                  ? 'Parar'
                  : 'Iniciar'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={startableCount === 0 || readingBatch || busyTransition}
            onClick={() => void handleReadBatchClick()}
          >
            {readingBatch ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>{readingBatch ? 'Lendo…' : 'Ler agora'}</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={monitoredTags.length === 0}
            onClick={() => void handleCopyExcel()}
          >
            <FileSpreadsheet size={14} aria-hidden="true" />
            <span>
              {selectedItems.length > 0
                ? `Copiar (Excel · ${selectedItems.length})`
                : 'Copiar (Excel)'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={monitoredTags.length === 0}
            onClick={() => handleExport('csv')}
            aria-label="Exportar CSV"
          >
            <Download size={14} aria-hidden="true" />
            <span>CSV</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={monitoredTags.length === 0}
            onClick={() => handleExport('tsv')}
            aria-label="Exportar TSV"
          >
            <Download size={14} aria-hidden="true" />
            <span>TSV</span>
          </button>

          <button
            type="button"
            className={`btn btn--sm ${showManualForm ? 'btn--accent-ghost' : ''}`}
            aria-expanded={showManualForm}
            aria-controls="monitoring-manual-form"
            disabled={tagSessions.length === 0}
            onClick={() => setShowManualForm((prev) => !prev)}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Adicionar tag</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            onClick={() =>
              setTimestampMode((prev) => (prev === 'utc' ? 'local' : 'utc'))
            }
            aria-label="Alternar fuso horário dos timestamps"
          >
            <Clock size={14} aria-hidden="true" />
            <span className="mono">{timestampMode === 'utc' ? 'UTC' : 'Local'}</span>
          </button>

          <button
            type="button"
            className="btn btn--danger-ghost btn--sm"
            disabled={monitoredTags.length === 0 || busyTransition}
            onClick={() => void handleClearAllClick()}
          >
            {clearingAll ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <Trash2 size={13} aria-hidden="true" />
            )}
            <span>Limpar</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {toastMsg && (
        <div
          className="notice-banner notice-banner--info"
          role="status"
          aria-live="polite"
          data-testid="monitoring-toast"
        >
          <Check size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{toastMsg}</span>
        </div>
      )}

      {showManualForm && tagSessions.length > 0 && (
        <form
          id="monitoring-manual-form"
          className="panel"
          onSubmit={(e) => void handleAddManualSubmit(e)}
          noValidate
          aria-label="Adicionar tag manualmente"
        >
          <div className="panel-body">
            <div className="form-grid">
              <div className="field col-4">
                <label htmlFor="mon-session-select" className="field-label">
                  Sessão UA / DA
                </label>
                <select
                  id="mon-session-select"
                  className="input"
                  value={effectiveSessionId}
                  onChange={(e) => setManualSessionId(e.target.value)}
                  disabled={addingManual}
                >
                  {tagSessions.map((s) => (
                    <option key={s.sessionId} value={s.sessionId}>
                      [{PROTOCOL_META[s.protocol].shortLabel}] {s.displayName || s.endpointOrProgId}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field col-5">
                <label htmlFor="mon-node-input" className="field-label">
                  NodeId / ItemId
                </label>
                <input
                  id="mon-node-input"
                  type="text"
                  className="input input--mono"
                  placeholder="Ex.: ns=2;s=Line1.Temp ou Random.Real8"
                  value={manualNodeId}
                  onChange={(e) => setManualNodeId(e.target.value)}
                  disabled={addingManual}
                />
              </div>

              <div className="field col-3">
                <label htmlFor="mon-interval-input" className="field-label">
                  Intervalo (ms)
                </label>
                <div className="toolbar-inline">
                  <input
                    id="mon-interval-input"
                    type="number"
                    min={50}
                    max={60000}
                    step={50}
                    className="input input--mono"
                    style={{ flex: 1 }}
                    value={samplingMs}
                    onChange={(e) => setSamplingMs(e.target.value)}
                    disabled={addingManual}
                  />
                  <button
                    type="submit"
                    className="btn btn--primary"
                    disabled={addingManual}
                  >
                    {addingManual ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Plus size={14} aria-hidden="true" />
                    )}
                    <span>Adicionar</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
      )}

      <div className="panel panel--sticky-table">
        <div className="panel-header">
          <h2 className="panel-title">
            <Activity size={15} aria-hidden="true" />
            <span>Tags Monitoradas</span>
          </h2>
          <div className="toolbar-inline">
            {selectedItems.length > 0 && (
              <span className="badge badge--accent">
                {selectedItems.length} selecionada(s) · Ctrl+C
              </span>
            )}
            <span className="badge badge--neutral">
              {monitoredTags.length}{' '}
              {monitoredTags.length === 1 ? 'tag' : 'tags'}
            </span>
          </div>
        </div>

        <div className="panel-body panel-body--flush panel-body--fill">
          <div
            className="table-scroll table-scroll--fill"
            data-testid="monitoring-table-scroll"
          >
            <table
              className="data-table data-table--fixed data-table--sticky table-fixed"
              data-testid="monitoring-table"
              style={{ width: `${totalTableWidth}px`, minWidth: '100%' }}
            >
              <colgroup>
                <col style={{ width: '38px' }} />
                <col data-col-key="session" style={{ width: `${colWidths.session}px` }} />
                <col data-col-key="nodeId" style={{ width: `${colWidths.nodeId}px` }} />
                <col data-col-key="value" style={{ width: `${colWidths.value}px` }} />
                <col data-col-key="quality" style={{ width: `${colWidths.quality}px` }} />
                <col data-col-key="timestamp" style={{ width: `${colWidths.timestamp}px` }} />
                <col data-col-key="type" style={{ width: `${colWidths.type}px` }} />
                <col style={{ width: '56px' }} />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="cell-checkbox">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      aria-label="Selecionar todas"
                      checked={allSelected}
                      disabled={monitoredTags.length === 0}
                      onChange={handleToggleSelectAll}
                    />
                  </th>
                  <th scope="col" className="th-resizable">
                    <span>Sessão</span>
                    {renderResizeHandle('session', 'Sessão')}
                  </th>
                  <th scope="col" className="th-resizable">
                    <span>Tag / NodeId</span>
                    {renderResizeHandle('nodeId', 'Tag / NodeId')}
                  </th>
                  <th scope="col" className="th-resizable">
                    <span>Valor</span>
                    {renderResizeHandle('value', 'Valor')}
                  </th>
                  <th scope="col" className="th-resizable">
                    <span>Qualidade</span>
                    {renderResizeHandle('quality', 'Qualidade')}
                  </th>
                  <th scope="col" className="th-resizable">
                    <span>Timestamp ({timestampMode === 'utc' ? 'UTC' : 'Local'})</span>
                    {renderResizeHandle('timestamp', 'Timestamp')}
                  </th>
                  <th scope="col" className="th-resizable">
                    <span>Tipo</span>
                    {renderResizeHandle('type', 'Tipo')}
                  </th>
                  <th scope="col">Ação</th>
                </tr>
              </thead>
              <tbody>
                {monitoredTags.length === 0 ? (
                  <tr>
                    <td colSpan={8} style={{ padding: 0, borderBottom: 0 }}>
                      <div className="empty-state">
                        <span className="empty-state-icon" aria-hidden="true">
                          <Activity size={20} />
                        </span>
                        <h3 className="empty-state-title">
                          Nenhuma tag na lista
                        </h3>
                        <p className="empty-state-desc">
                          Adicione tags pelo Explorer ou clique em &ldquo;Adicionar
                          tag&rdquo; acima e depois clique em <strong>Iniciar</strong>{' '}
                          para ler em tempo real.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  monitoredTags.map((item, index) => {
                    const proto = PROTOCOL_META[item.protocol];
                    const tv = item.latestValue;
                    const qMeta = tv ? getQualityMeta(tv.quality) : null;
                    const tsIso =
                      tv?.sourceTimestampUtc ?? tv?.serverTimestampUtc ?? null;
                    const isStoppedRow = !isRunning || Boolean(item.paused);
                    const isSelected = selectedKeys.has(item.key);
                    const fullValue = tv ? (tv.value ?? '(null)') : '—';
                    const nodeTitle =
                      item.displayName && item.displayName !== item.nodeId
                        ? `${item.nodeId} (${item.displayName})`
                        : item.nodeId;

                    return (
                      <tr
                        key={item.key}
                        aria-selected={isSelected}
                        className={`${
                          isSelected
                            ? 'table-row--selected'
                            : isStoppedRow
                              ? 'table-row--paused'
                              : ''
                        }`}
                        onClick={(event) => handleRowClick(event, index, item.key)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setRowMenu({
                            x: event.clientX,
                            y: event.clientY,
                            item,
                          });
                        }}
                      >
                        <td className="cell-checkbox">
                          <input
                            type="checkbox"
                            aria-label={`Selecionar tag ${item.nodeId}`}
                            checked={isSelected}
                            onChange={() =>
                              handleToggleRowCheckbox(index, item.key)
                            }
                          />
                        </td>
                        <td title={`${proto.label} · ${item.sessionDisplayName}`}>
                          <span className="cell-inline-truncate">
                            <span className={proto.badgeClass}>{proto.shortLabel}</span>
                            <span className="cell-truncate-text">
                              {item.sessionDisplayName}
                            </span>
                          </span>
                        </td>
                        <td title={nodeTitle}>
                          <div className="cell-copy-wrap">
                            <span className="mono cell-truncate-text">
                              {item.nodeId}
                            </span>
                            <button
                              type="button"
                              className="cell-copy-btn"
                              aria-label={`Copiar NodeId ${item.nodeId}`}
                              title="Copiar NodeId"
                              onClick={(e) => {
                                e.stopPropagation();
                                void copyPlainText(
                                  item.nodeId,
                                  `NodeId "${item.nodeId}" copiado.`,
                                );
                              }}
                            >
                              <Copy size={12} aria-hidden="true" />
                            </button>
                          </div>
                        </td>
                        <td title={fullValue}>
                          <div className="cell-copy-wrap">
                            <span className="value-cell-strong cell-truncate-text">
                              {fullValue}
                            </span>
                            {tv && (
                              <button
                                type="button"
                                className="cell-copy-btn"
                                aria-label={`Copiar valor de ${item.nodeId}`}
                                title="Copiar valor completo"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void copyPlainText(
                                    fullValue,
                                    'Valor completo copiado.',
                                  );
                                }}
                              >
                                <Copy size={12} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </td>
                        <td
                          title={
                            tv
                              ? `${qMeta?.label ?? tv.quality}${tv.statusCode ? ` · ${tv.statusCode}` : ''}${isStoppedRow ? ' (Parado)' : ''}`
                              : isStoppedRow
                                ? 'Parado'
                                : 'Aguardando'
                          }
                        >
                          {qMeta && tv ? (
                            <span className={qMeta.badgeClass}>
                              <span className={qMeta.ledClass} aria-hidden="true" />
                              <span>{qMeta.label}</span>
                            </span>
                          ) : isStoppedRow ? (
                            <span className="badge badge--warn">
                              <span className="led led--warn" aria-hidden="true" />
                              <span>Parado</span>
                            </span>
                          ) : (
                            <span className="badge badge--neutral">Aguardando</span>
                          )}
                        </td>
                        <td
                          className="mono"
                          title={formatTimestampByMode(tsIso, timestampMode)}
                        >
                          {formatTimestampByMode(tsIso, timestampMode)}
                        </td>
                        <td className="mono" title={tv?.rawType ?? '—'}>
                          {tv?.rawType ?? '—'}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn--danger-ghost btn--sm btn--icon-sm"
                            disabled={removingKey === item.key || busyTransition}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleRemoveItem(item);
                            }}
                            aria-label={`Remover tag ${item.nodeId}`}
                            title="Remover tag"
                          >
                            {removingKey === item.key ? (
                              <Loader2 size={13} className="spin" aria-hidden="true" />
                            ) : (
                              <Trash2 size={13} aria-hidden="true" />
                            )}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ContextMenu
        open={Boolean(rowMenu)}
        x={rowMenu?.x ?? 0}
        y={rowMenu?.y ?? 0}
        ariaLabel={
          rowMenu ? `Ações da tag ${rowMenu.item.nodeId}` : 'Ações da tag'
        }
        items={rowMenuItems}
        onClose={handleCloseRowMenu}
      />
    </section>
  );
}
