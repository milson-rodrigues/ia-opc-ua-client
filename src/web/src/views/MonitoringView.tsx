import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Clock,
  Columns3,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  X,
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
  onUnsubscribeNode?: (item: MonitoredTagItem) => Promise<void>;
  onRemoveTags: (items: MonitoredTagItem[]) => Promise<void>;
  onUnsubscribeAll: () => Promise<void>;
}

type RemoveConfirmState =
  | { kind: 'selected'; items: MonitoredTagItem[] }
  | { kind: 'all'; count: number }
  | { kind: 'single'; item: MonitoredTagItem };

const DIALOG_FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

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

type SortDirection = 'asc' | 'desc';

interface SortState {
  col: ResizableColumnKey;
  direction: SortDirection;
}

interface HeaderContextMenuState {
  x: number;
  y: number;
  col: ResizableColumnKey;
}

type ColumnWidths = Record<ResizableColumnKey, number>;

const COLUMN_WIDTHS_STORAGE_KEY = 'ia-opc-client-monitoring-col-widths';
const COLUMN_ORDER_STORAGE_KEY = 'ia-opc-client-monitoring-col-order';
const HIDDEN_COLUMNS_STORAGE_KEY = 'ia-opc-client-monitoring-col-hidden';
const MIN_COLUMN_WIDTH = 80;
const MAX_COLUMN_WIDTH = 720;

const DEFAULT_COLUMN_ORDER: ResizableColumnKey[] = [
  'session',
  'nodeId',
  'value',
  'quality',
  'timestamp',
  'type',
];

const VALID_COLUMN_KEYS = new Set<string>(DEFAULT_COLUMN_ORDER);

const COLUMN_LABELS: Record<ResizableColumnKey, string> = {
  session: 'Sessão',
  nodeId: 'Tag / NodeId',
  value: 'Valor',
  quality: 'Qualidade',
  timestamp: 'Timestamp',
  type: 'Tipo',
};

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

function loadSavedColumnOrder(): ResizableColumnKey[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return [...DEFAULT_COLUMN_ORDER];
    }
    const raw = window.localStorage.getItem(COLUMN_ORDER_STORAGE_KEY);
    if (!raw) return [...DEFAULT_COLUMN_ORDER];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_COLUMN_ORDER];
    const seen = new Set<ResizableColumnKey>();
    const ordered: ResizableColumnKey[] = [];
    for (const entry of parsed) {
      if (typeof entry === 'string' && VALID_COLUMN_KEYS.has(entry)) {
        const key = entry as ResizableColumnKey;
        if (!seen.has(key)) {
          seen.add(key);
          ordered.push(key);
        }
      }
    }
    for (const key of DEFAULT_COLUMN_ORDER) {
      if (!seen.has(key)) {
        ordered.push(key);
      }
    }
    return ordered;
  } catch {
    return [...DEFAULT_COLUMN_ORDER];
  }
}

function saveColumnOrder(order: ResizableColumnKey[]): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(COLUMN_ORDER_STORAGE_KEY, JSON.stringify(order));
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function loadSavedHiddenColumns(): Set<ResizableColumnKey> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return new Set();
    }
    const raw = window.localStorage.getItem(HIDDEN_COLUMNS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    const hidden = new Set<ResizableColumnKey>();
    for (const entry of parsed) {
      if (typeof entry === 'string' && VALID_COLUMN_KEYS.has(entry)) {
        hidden.add(entry as ResizableColumnKey);
      }
    }
    // Never allow 0 visible columns
    if (hidden.size >= DEFAULT_COLUMN_ORDER.length) {
      return new Set();
    }
    return hidden;
  } catch {
    return new Set();
  }
}

function saveHiddenColumns(hidden: Set<ResizableColumnKey>): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(
        HIDDEN_COLUMNS_STORAGE_KEY,
        JSON.stringify(Array.from(hidden)),
      );
    }
  } catch {
    // Ignore storage errors in restricted environments
  }
}

function parseFiniteNumeric(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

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
  onRemoveTags,
  onUnsubscribeAll,
}: MonitoringViewProps) {
  const [timestampMode, setTimestampMode] = useState<'utc' | 'local'>('utc');
  const [showManualForm, setShowManualForm] = useState(false);

  const [readingBatch, setReadingBatch] = useState(false);
  const [togglingRun, setTogglingRun] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);
  const [removeConfirm, setRemoveConfirm] = useState<RemoveConfirmState | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const lastSelectedKeyRef = useRef<string | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);
  const confirmCancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  const [rowMenu, setRowMenu] = useState<RowContextMenuState | null>(null);
  const handleCloseRowMenu = useCallback(() => setRowMenu(null), []);
  const [headerMenu, setHeaderMenu] = useState<HeaderContextMenuState | null>(
    null,
  );
  const handleCloseHeaderMenu = useCallback(() => setHeaderMenu(null), []);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortState, setSortState] = useState<SortState | null>(null);
  const [columnOrder, setColumnOrder] =
    useState<ResizableColumnKey[]>(loadSavedColumnOrder);
  const [hiddenColumns, setHiddenColumns] =
    useState<Set<ResizableColumnKey>>(loadSavedHiddenColumns);
  const [columnsPopoverOpen, setColumnsPopoverOpen] = useState(false);
  const columnsPopoverRef = useRef<HTMLDivElement | null>(null);
  const columnsTriggerRef = useRef<HTMLButtonElement | null>(null);

  const [draggedCol, setDraggedCol] = useState<ResizableColumnKey | null>(null);
  const [dragOverCol, setDragOverCol] = useState<ResizableColumnKey | null>(
    null,
  );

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
    saveColumnOrder(columnOrder);
  }, [columnOrder]);

  useEffect(() => {
    saveHiddenColumns(hiddenColumns);
  }, [hiddenColumns]);

  useEffect(() => {
    if (!columnsPopoverOpen) return;

    const handlePointerDownOutside = (event: globalThis.MouseEvent) => {
      const target = event.target as Node | null;
      if (
        columnsPopoverRef.current?.contains(target) ||
        columnsTriggerRef.current?.contains(target)
      ) {
        return;
      }
      setColumnsPopoverOpen(false);
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setColumnsPopoverOpen(false);
        columnsTriggerRef.current?.focus();
      }
    };

    window.addEventListener('mousedown', handlePointerDownOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      window.removeEventListener('mousedown', handlePointerDownOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [columnsPopoverOpen]);

  const visibleColumns = useMemo(() => {
    const visible = columnOrder.filter((col) => !hiddenColumns.has(col));
    return visible.length > 0 ? visible : [...DEFAULT_COLUMN_ORDER];
  }, [columnOrder, hiddenColumns]);

  const handleToggleSort = useCallback((col: ResizableColumnKey) => {
    setSortState((prev) => {
      if (!prev || prev.col !== col) {
        return { col, direction: 'asc' };
      }
      if (prev.direction === 'asc') {
        return { col, direction: 'desc' };
      }
      return null;
    });
  }, []);

  const handleToggleColumnVisibility = useCallback((col: ResizableColumnKey) => {
    setHiddenColumns((prev) => {
      const next = new Set(prev);
      if (next.has(col)) {
        next.delete(col);
      } else {
        const remainingVisible = DEFAULT_COLUMN_ORDER.length - next.size;
        if (remainingVisible <= 1) {
          return prev;
        }
        next.add(col);
      }
      return next;
    });
  }, []);

  const handleShowAllColumns = useCallback(() => {
    setHiddenColumns(new Set());
  }, []);

  const handleResetAllColumns = useCallback(() => {
    setColumnOrder([...DEFAULT_COLUMN_ORDER]);
    setHiddenColumns(new Set());
    setColWidths({ ...DEFAULT_COLUMN_WIDTHS });
  }, []);

  const handleHeaderDragStart = useCallback(
    (col: ResizableColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
      if (resizingCol !== null) {
        event.preventDefault();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target?.closest('.col-resize-handle, .th-sort-btn, button')) {
        event.preventDefault();
        return;
      }
      setDraggedCol(col);
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', col);
      }
    },
    [resizingCol],
  );

  const handleHeaderDragOver = useCallback(
    (col: ResizableColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
      if (!draggedCol && !event.dataTransfer?.types.includes('text/plain')) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'move';
      }
      if (dragOverCol !== col) {
        setDragOverCol(col);
      }
    },
    [draggedCol, dragOverCol],
  );

  const handleHeaderDragLeave = useCallback(
    (col: ResizableColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
      if (
        !event.currentTarget.contains(event.relatedTarget as Node | null) &&
        dragOverCol === col
      ) {
        setDragOverCol(null);
      }
    },
    [dragOverCol],
  );

  const handleHeaderDrop = useCallback(
    (targetCol: ResizableColumnKey, event: ReactDragEvent<HTMLTableCellElement>) => {
      event.preventDefault();
      const rawSource = draggedCol ?? event.dataTransfer?.getData('text/plain') ?? null;
      setDraggedCol(null);
      setDragOverCol(null);

      if (!rawSource || !VALID_COLUMN_KEYS.has(rawSource)) return;
      const sourceCol = rawSource as ResizableColumnKey;
      if (sourceCol === targetCol) return;

      setColumnOrder((prev) => {
        const fromIdx = prev.indexOf(sourceCol);
        const toIdx = prev.indexOf(targetCol);
        if (fromIdx === -1 || toIdx === -1) return prev;
        const next = [...prev];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved);
        return next;
      });
    },
    [draggedCol],
  );

  const handleHeaderDragEnd = useCallback(() => {
    setDraggedCol(null);
    setDragOverCol(null);
  }, []);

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
      draggable={false}
      data-testid={`col-resize-${col}`}
      className={`col-resize-handle ${
        resizingCol === col ? 'col-resize-handle--active' : ''
      }`}
      title="Arraste para redimensionar · Duplo clique para restaurar larguras padrão"
      onDragStart={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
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
    38 + visibleColumns.reduce((sum, col) => sum + colWidths[col], 0);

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

  const normalizedSearch = searchQuery.trim().toLowerCase();
  const isFiltered = normalizedSearch.length > 0;

  const filteredTags = useMemo(() => {
    if (!normalizedSearch) return monitoredTags;
    return monitoredTags.filter((item) => {
      const proto = PROTOCOL_META[item.protocol];
      const tv = item.latestValue;
      const qualityLabel = tv
        ? getQualityMeta(tv.quality).label
        : !isRunning || item.paused
          ? 'Parado'
          : 'Aguardando';
      const formattedValue = tv ? (tv.value ?? '(null)') : '';

      const haystack = [
        item.nodeId,
        item.displayName,
        item.tagPath ?? '',
        item.sessionDisplayName,
        item.protocol,
        proto.label,
        proto.shortLabel,
        formattedValue,
        tv?.quality ?? '',
        tv?.statusCode ?? '',
        qualityLabel,
        tv?.rawType ?? '',
      ]
        .join('\n')
        .toLowerCase();

      return haystack.includes(normalizedSearch);
    });
  }, [monitoredTags, normalizedSearch, isRunning]);

  const visibleTags = useMemo(() => {
    if (!sortState) return filteredTags;
    const { col, direction } = sortState;
    const dir = direction === 'asc' ? 1 : -1;

    return [...filteredTags].sort((a, b) => {
      let cmp = 0;

      if (col === 'value') {
        const aRaw = a.latestValue?.value ?? null;
        const bRaw = b.latestValue?.value ?? null;
        if (aRaw === null && bRaw === null) {
          cmp = 0;
        } else if (aRaw === null) {
          cmp = 1;
        } else if (bRaw === null) {
          cmp = -1;
        } else {
          const aNum = parseFiniteNumeric(aRaw);
          const bNum = parseFiniteNumeric(bRaw);
          if (aNum !== null && bNum !== null) {
            cmp = aNum - bNum;
          } else if (aNum !== null) {
            cmp = -1;
          } else if (bNum !== null) {
            cmp = 1;
          } else {
            cmp = NATURAL_COLLATOR.compare(aRaw, bRaw);
          }
        }
      } else if (col === 'timestamp') {
        const aIso =
          a.latestValue?.sourceTimestampUtc ??
          a.latestValue?.serverTimestampUtc ??
          null;
        const bIso =
          b.latestValue?.sourceTimestampUtc ??
          b.latestValue?.serverTimestampUtc ??
          null;
        const aMs = aIso ? Date.parse(aIso) : Number.NaN;
        const bMs = bIso ? Date.parse(bIso) : Number.NaN;
        if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
          cmp = aMs - bMs;
        } else if (Number.isFinite(aMs)) {
          cmp = -1;
        } else if (Number.isFinite(bMs)) {
          cmp = 1;
        } else {
          cmp = 0;
        }
      } else if (col === 'session') {
        const aStr = `${PROTOCOL_META[a.protocol].shortLabel} ${a.sessionDisplayName}`;
        const bStr = `${PROTOCOL_META[b.protocol].shortLabel} ${b.sessionDisplayName}`;
        cmp = NATURAL_COLLATOR.compare(aStr, bStr);
      } else if (col === 'nodeId') {
        cmp = NATURAL_COLLATOR.compare(a.nodeId, b.nodeId);
      } else if (col === 'quality') {
        const aStr = a.latestValue
          ? getQualityMeta(a.latestValue.quality).label
          : !isRunning || a.paused
            ? 'Parado'
            : 'Aguardando';
        const bStr = b.latestValue
          ? getQualityMeta(b.latestValue.quality).label
          : !isRunning || b.paused
            ? 'Parado'
            : 'Aguardando';
        cmp = NATURAL_COLLATOR.compare(aStr, bStr);
      } else if (col === 'type') {
        const aStr = a.latestValue?.rawType ?? '';
        const bStr = b.latestValue?.rawType ?? '';
        cmp = NATURAL_COLLATOR.compare(aStr, bStr);
      }

      return cmp * dir;
    });
  }, [filteredTags, sortState, isRunning]);

  const selectedItems = useMemo(
    () => monitoredTags.filter((item) => selectedKeys.has(item.key)),
    [monitoredTags, selectedKeys],
  );

  const visibleSelectedCount = useMemo(
    () => visibleTags.filter((item) => selectedKeys.has(item.key)).length,
    [visibleTags, selectedKeys],
  );

  const allSelected =
    visibleTags.length > 0 && visibleSelectedCount === visibleTags.length;
  const someSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleTags.length;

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
            : visibleTags;
      if (source.length === 0) return;

      const tsv = buildMonitoringClipboardTsv(source, timestampMode);
      await copyPlainText(
        tsv,
        `${source.length} ${source.length === 1 ? 'linha copiada' : 'linhas copiadas'} para Excel / Bloco de Notas (TSV).`,
      );
    },
    [selectedItems, visibleTags, timestampMode, copyPlainText],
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

  const isRemoveConfirmOpen = removeConfirm !== null;

  useEffect(() => {
    if (!isRemoveConfirmOpen) return;

    previousActiveElementRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    confirmCancelBtnRef.current?.focus();

    return () => {
      const previous = previousActiveElementRef.current;
      previousActiveElementRef.current = null;
      if (previous && previous.isConnected) {
        previous.focus();
      }
    };
  }, [isRemoveConfirmOpen]);

  useEffect(() => {
    if (!isRemoveConfirmOpen) return;

    const handleDialogKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const dialog = confirmDialogRef.current;
      if (!dialog) return;

      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR),
      );
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleDialogKeyDown);
    return () => window.removeEventListener('keydown', handleDialogKeyDown);
  }, [isRemoveConfirmOpen]);

  const handleCloseRemoveConfirm = useCallback(() => {
    if (clearingAll) return;
    setRemoveConfirm(null);
  }, [clearingAll]);

  const handleRequestToolbarRemove = () => {
    if (monitoredTags.length === 0 || busyTransition) return;
    if (selectedItems.length > 0) {
      setRemoveConfirm({ kind: 'selected', items: selectedItems });
    } else {
      setRemoveConfirm({ kind: 'all', count: monitoredTags.length });
    }
  };

  const handleConfirmRemove = async () => {
    if (!removeConfirm || clearingAll) return;
    const pending = removeConfirm;
    setClearingAll(true);
    setErrorMsg(null);
    try {
      if (pending.kind === 'all') {
        await onUnsubscribeAll();
        setSelectedKeys(new Set());
        lastSelectedKeyRef.current = null;
      } else if (pending.kind === 'selected') {
        await onRemoveTags(pending.items);
        setSelectedKeys(new Set());
        lastSelectedKeyRef.current = null;
      } else {
        if (onUnsubscribeNode) {
          await onUnsubscribeNode(pending.item);
        } else {
          await onRemoveTags([pending.item]);
        }
      }
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : pending.kind === 'all'
            ? 'Falha ao limpar as tags monitoradas.'
            : 'Falha ao remover tag(s) da lista.',
      );
    } finally {
      setClearingAll(false);
      setRemoveConfirm(null);
    }
  };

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
    if (visibleTags.length === 0) return;
    if (allSelected) {
      const visibleKeySet = new Set(visibleTags.map((item) => item.key));
      setSelectedKeys((prev) => {
        const next = new Set<string>();
        for (const key of prev) {
          if (!visibleKeySet.has(key)) {
            next.add(key);
          }
        }
        return next;
      });
      lastSelectedKeyRef.current = null;
    } else {
      setSelectedKeys((prev) => {
        const next = new Set(prev);
        for (const item of visibleTags) {
          next.add(item.key);
        }
        return next;
      });
    }
  };

  const handleToggleRowCheckbox = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
    lastSelectedKeyRef.current = key;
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

    if (event.shiftKey && lastSelectedKeyRef.current !== null) {
      const anchorIndex = visibleTags.findIndex(
        (t) => t.key === lastSelectedKeyRef.current,
      );
      if (anchorIndex !== -1) {
        const start = Math.min(anchorIndex, index);
        const end = Math.max(anchorIndex, index);
        setSelectedKeys((prev) => {
          const next = new Set(event.ctrlKey || event.metaKey ? prev : []);
          for (let i = start; i <= end; i += 1) {
            const tag = visibleTags[i];
            if (tag) next.add(tag.key);
          }
          return next;
        });
        return;
      }

      setSelectedKeys((prev) => {
        const next = new Set(event.ctrlKey || event.metaKey ? prev : []);
        next.add(key);
        return next;
      });
      lastSelectedKeyRef.current = key;
      return;
    }

    if (event.ctrlKey || event.metaKey) {
      handleToggleRowCheckbox(key);
      return;
    }

    setSelectedKeys((prev) => {
      if (prev.size === 1 && prev.has(key)) {
        return new Set();
      }
      return new Set([key]);
    });
    lastSelectedKeyRef.current = key;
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
        disabled: busyTransition,
        onSelect: () => setRemoveConfirm({ kind: 'single', item }),
      },
    ];
  }, [
    rowMenu,
    selectedItems,
    busyTransition,
    copyPlainText,
    handleCopyExcel,
  ]);

  const headerMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!headerMenu) return [];
    const { col } = headerMenu;
    const isSortedByThisCol = sortState?.col === col;
    const items: ContextMenuItem[] = [
      {
        id: 'sort-asc',
        label: 'Ordenar crescente (A→Z)',
        icon: ArrowUp,
        onSelect: () => setSortState({ col, direction: 'asc' }),
      },
      {
        id: 'sort-desc',
        label: 'Ordenar decrescente (Z→A)',
        icon: ArrowDown,
        onSelect: () => setSortState({ col, direction: 'desc' }),
      },
    ];

    if (isSortedByThisCol) {
      items.push({
        id: 'clear-sort',
        label: 'Limpar ordenação',
        icon: RotateCcw,
        onSelect: () => setSortState(null),
      });
    }

    items.push({
      id: 'hide-col',
      label: 'Ocultar coluna',
      icon: EyeOff,
      dividerBefore: true,
      disabled: visibleColumns.length <= 1,
      onSelect: () => handleToggleColumnVisibility(col),
    });

    if (hiddenColumns.size > 0) {
      items.push({
        id: 'show-all-cols',
        label: 'Mostrar todas as colunas',
        icon: Eye,
        onSelect: handleShowAllColumns,
      });
    }

    items.push({
      id: 'reset-cols',
      label: 'Restaurar colunas padrão',
      icon: RotateCcw,
      dividerBefore: true,
      onSelect: handleResetAllColumns,
    });

    return items;
  }, [
    headerMenu,
    sortState,
    visibleColumns.length,
    hiddenColumns.size,
    handleToggleColumnVisibility,
    handleShowAllColumns,
    handleResetAllColumns,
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
            disabled={selectedItems.length === 0 && visibleTags.length === 0}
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
            onClick={handleRequestToolbarRemove}
            title={
              selectedItems.length > 0
                ? `Remover ${selectedItems.length} tag(s) selecionada(s)`
                : monitoredTags.length > 0
                  ? `Limpar todas as ${monitoredTags.length} tags`
                  : 'Nenhuma tag para limpar'
            }
          >
            {clearingAll ? (
              <Loader2 size={13} className="spin" aria-hidden="true" />
            ) : (
              <Trash2 size={13} aria-hidden="true" />
            )}
            <span>
              {selectedItems.length > 0
                ? `Remover (${selectedItems.length})`
                : 'Limpar'}
            </span>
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
        <div className="panel-header monitoring-panel-header">
          <h2 className="panel-title">
            <Activity size={15} aria-hidden="true" />
            <span>Tags Monitoradas</span>
          </h2>
          <div className="monitoring-panel-controls">
            <div className="tree-search-input-wrap monitoring-search-wrap">
              <Search
                size={14}
                className="tree-search-icon"
                aria-hidden="true"
              />
              <input
                type="search"
                className="input monitoring-search-input"
                aria-label="Pesquisar tags monitoradas"
                placeholder="Pesquisar tag, path, servidor, valor, qualidade ou tipo..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  className="input-clear-btn"
                  aria-label="Limpar pesquisa do monitoramento"
                  title="Limpar pesquisa"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="toolbar-inline">
              {selectedItems.length > 0 && (
                <span className="badge badge--accent">
                  {selectedItems.length} selecionada(s) · Ctrl+C
                </span>
              )}
              <span
                className="badge badge--neutral"
                data-testid="monitoring-count-badge"
              >
                {isFiltered
                  ? `Exibindo ${visibleTags.length} de ${monitoredTags.length} ${monitoredTags.length === 1 ? 'tag' : 'tags'}`
                  : `${monitoredTags.length} ${monitoredTags.length === 1 ? 'tag' : 'tags'}`}
              </span>

              <div className="columns-popover-anchor">
                <button
                  ref={columnsTriggerRef}
                  type="button"
                  className={`btn btn--sm ${hiddenColumns.size > 0 ? 'btn--accent-ghost' : ''}`}
                  aria-expanded={columnsPopoverOpen}
                  aria-haspopup="dialog"
                  onClick={() => setColumnsPopoverOpen((prev) => !prev)}
                  title="Mostrar ou ocultar colunas da tabela"
                >
                  <Columns3 size={14} aria-hidden="true" />
                  <span>
                    {hiddenColumns.size > 0
                      ? `Colunas (${visibleColumns.length}/${DEFAULT_COLUMN_ORDER.length})`
                      : 'Colunas'}
                  </span>
                </button>

                {columnsPopoverOpen && (
                  <div
                    ref={columnsPopoverRef}
                    className="columns-popover"
                    role="dialog"
                    aria-label="Configurar colunas visíveis"
                  >
                    <div className="columns-popover-title">Colunas visíveis</div>
                    {DEFAULT_COLUMN_ORDER.map((col) => {
                      const isVisible = !hiddenColumns.has(col);
                      const isOnlyVisible = isVisible && visibleColumns.length <= 1;
                      return (
                        <label
                          key={col}
                          className={`columns-popover-item ${
                            isOnlyVisible ? 'columns-popover-item--disabled' : ''
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isVisible}
                            disabled={isOnlyVisible}
                            onChange={() => handleToggleColumnVisibility(col)}
                          />
                          <span>{COLUMN_LABELS[col]}</span>
                        </label>
                      );
                    })}
                    <div className="columns-popover-footer">
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={handleResetAllColumns}
                      >
                        <RotateCcw size={13} aria-hidden="true" />
                        <span>Restaurar padrão</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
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
                {visibleColumns.map((col) => (
                  <col
                    key={col}
                    data-col-key={col}
                    style={{ width: `${colWidths[col]}px` }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="cell-checkbox">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      aria-label="Selecionar todas"
                      checked={allSelected}
                      disabled={visibleTags.length === 0}
                      onChange={handleToggleSelectAll}
                    />
                  </th>
                  {visibleColumns.map((col) => {
                    const baseLabel = COLUMN_LABELS[col];
                    const displayLabel =
                      col === 'timestamp'
                        ? `Timestamp (${timestampMode === 'utc' ? 'UTC' : 'Local'})`
                        : baseLabel;
                    const isSorted = sortState?.col === col;
                    const ariaSort: 'ascending' | 'descending' | 'none' = isSorted
                      ? sortState.direction === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : 'none';
                    const isDragging = draggedCol === col;
                    const isDragOver =
                      dragOverCol === col && draggedCol !== col;

                    return (
                      <th
                        key={col}
                        scope="col"
                        data-col-key={col}
                        aria-sort={ariaSort}
                        draggable={resizingCol === null}
                        className={`th-resizable th-sortable ${
                          isDragging ? 'th-dragging' : ''
                        } ${isDragOver ? 'th-drag-over' : ''}`}
                        onDragStart={(e) => handleHeaderDragStart(col, e)}
                        onDragOver={(e) => handleHeaderDragOver(col, e)}
                        onDragLeave={(e) => handleHeaderDragLeave(col, e)}
                        onDrop={(e) => handleHeaderDrop(col, e)}
                        onDragEnd={handleHeaderDragEnd}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setRowMenu(null);
                          setHeaderMenu({
                            x: e.clientX,
                            y: e.clientY,
                            col,
                          });
                        }}
                      >
                        <div className="th-header-inner">
                          <span
                            className="th-col-label"
                            onClick={() => handleToggleSort(col)}
                            title={`${displayLabel} · Clique para ordenar · Arraste para mover · Botão direito para opções`}
                          >
                            {displayLabel}
                          </span>
                          <button
                            type="button"
                            draggable={false}
                            className={`th-sort-btn ${
                              isSorted ? 'th-sort-btn--active' : ''
                            }`}
                            aria-label={`Ordenar por ${baseLabel}`}
                            title={
                              isSorted
                                ? sortState.direction === 'asc'
                                  ? 'Ordenado crescente (clique para decrescente)'
                                  : 'Ordenado decrescente (clique para restaurar)'
                                : `Ordenar por ${baseLabel}`
                            }
                            onDragStart={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleSort(col);
                            }}
                          >
                            {isSorted ? (
                              sortState.direction === 'asc' ? (
                                <ArrowUp size={13} aria-hidden="true" />
                              ) : (
                                <ArrowDown size={13} aria-hidden="true" />
                              )
                            ) : (
                              <ArrowUpDown size={13} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                        {renderResizeHandle(col, baseLabel)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {monitoredTags.length === 0 ? (
                  <tr>
                    <td
                      colSpan={visibleColumns.length + 1}
                      style={{ padding: 0, borderBottom: 0 }}
                    >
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
                ) : visibleTags.length === 0 ? (
                  <tr>
                    <td
                      colSpan={visibleColumns.length + 1}
                      style={{ padding: 0, borderBottom: 0 }}
                    >
                      <div className="empty-state">
                        <span className="empty-state-icon" aria-hidden="true">
                          <Search size={20} />
                        </span>
                        <h3 className="empty-state-title">
                          Nenhuma tag corresponde ao filtro
                        </h3>
                        <p className="empty-state-desc">
                          Nenhuma das {monitoredTags.length} tags monitoradas
                          corresponde a &ldquo;{searchQuery.trim()}&rdquo;.
                        </p>
                        <button
                          type="button"
                          className="btn btn--sm"
                          style={{ marginTop: 10 }}
                          onClick={() => setSearchQuery('')}
                        >
                          Limpar filtro
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  visibleTags.map((item, index) => {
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

                    const renderDataCell = (col: ResizableColumnKey) => {
                      switch (col) {
                        case 'session':
                          return (
                            <td
                              key={col}
                              data-col-key={col}
                              title={`${proto.label} · ${item.sessionDisplayName}`}
                            >
                              <span className="cell-inline-truncate">
                                <span className={proto.badgeClass}>
                                  {proto.shortLabel}
                                </span>
                                <span className="cell-truncate-text">
                                  {item.sessionDisplayName}
                                </span>
                              </span>
                            </td>
                          );
                        case 'nodeId':
                          return (
                            <td key={col} data-col-key={col} title={nodeTitle}>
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
                          );
                        case 'value':
                          return (
                            <td key={col} data-col-key={col} title={fullValue}>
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
                          );
                        case 'quality':
                          return (
                            <td
                              key={col}
                              data-col-key={col}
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
                                  <span
                                    className={qMeta.ledClass}
                                    aria-hidden="true"
                                  />
                                  <span>{qMeta.label}</span>
                                </span>
                              ) : isStoppedRow ? (
                                <span className="badge badge--warn">
                                  <span
                                    className="led led--warn"
                                    aria-hidden="true"
                                  />
                                  <span>Parado</span>
                                </span>
                              ) : (
                                <span className="badge badge--neutral">
                                  Aguardando
                                </span>
                              )}
                            </td>
                          );
                        case 'timestamp':
                          return (
                            <td
                              key={col}
                              data-col-key={col}
                              className="mono"
                              title={formatTimestampByMode(tsIso, timestampMode)}
                            >
                              {formatTimestampByMode(tsIso, timestampMode)}
                            </td>
                          );
                        case 'type':
                          return (
                            <td
                              key={col}
                              data-col-key={col}
                              className="mono"
                              title={tv?.rawType ?? '—'}
                            >
                              {tv?.rawType ?? '—'}
                            </td>
                          );
                      }
                    };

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
                          setHeaderMenu(null);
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
                            onChange={() => handleToggleRowCheckbox(item.key)}
                          />
                        </td>
                        {visibleColumns.map(renderDataCell)}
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

      <ContextMenu
        open={Boolean(headerMenu)}
        x={headerMenu?.x ?? 0}
        y={headerMenu?.y ?? 0}
        ariaLabel={
          headerMenu
            ? `Opções da coluna ${COLUMN_LABELS[headerMenu.col]}`
            : 'Opções da coluna'
        }
        items={headerMenuItems}
        onClose={handleCloseHeaderMenu}
      />

      {removeConfirm && (
        <div
          className="modal-backdrop"
          role="presentation"
          data-testid="monitoring-remove-backdrop"
          onClick={(event) => {
            event.stopPropagation();
          }}
          onMouseDown={(event) => {
            event.stopPropagation();
          }}
        >
          <div
            ref={confirmDialogRef}
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="monitoring-remove-dialog-title"
            aria-describedby="monitoring-remove-dialog-desc"
            tabIndex={-1}
          >
            <div className="modal-header modal-header--spread">
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
                <span
                  className="badge badge--danger"
                  style={{ padding: '8px', borderRadius: 'var(--radius-md)' }}
                  aria-hidden="true"
                >
                  <AlertTriangle size={18} />
                </span>
                <div>
                  <h2 id="monitoring-remove-dialog-title" className="modal-title">
                    {removeConfirm.kind === 'all'
                      ? 'Limpar monitoramento'
                      : removeConfirm.kind === 'selected'
                        ? 'Remover tags selecionadas'
                        : 'Remover tag do monitoramento'}
                  </h2>
                  <p
                    id="monitoring-remove-dialog-desc"
                    className="modal-body"
                    style={{ marginTop: 6 }}
                  >
                    {removeConfirm.kind === 'all'
                      ? `Limpar todas as ${removeConfirm.count} tags do monitoramento?`
                      : removeConfirm.kind === 'selected'
                        ? `Remover ${removeConfirm.items.length} tag(s) selecionada(s) do monitoramento?`
                        : `Remover a tag "${removeConfirm.item.nodeId}" do monitoramento?`}
                  </p>
                </div>
              </div>

              <button
                type="button"
                className="btn btn--icon btn--sm"
                onClick={handleCloseRemoveConfirm}
                disabled={clearingAll}
                aria-label="Fechar confirmação"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="modal-actions">
              <button
                ref={confirmCancelBtnRef}
                type="button"
                className="btn"
                onClick={handleCloseRemoveConfirm}
                disabled={clearingAll}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn--danger-solid"
                onClick={() => void handleConfirmRemove()}
                disabled={clearingAll}
              >
                {clearingAll ? (
                  <Loader2 size={15} className="spin" aria-hidden="true" />
                ) : (
                  <Trash2 size={15} aria-hidden="true" />
                )}
                <span>
                  {clearingAll
                    ? 'Removendo…'
                    : removeConfirm.kind === 'all'
                      ? 'Limpar tudo'
                      : removeConfirm.kind === 'selected'
                        ? 'Remover selecionadas'
                        : 'Remover tag'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
