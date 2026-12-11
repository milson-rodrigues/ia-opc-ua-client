import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Clock,
  Copy,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearLogs,
  downloadLogs,
  getLogs,
  HubApiError,
} from '../api/hubClient';
import type {
  AppLogEntry,
  AppLogLevel,
  RealtimeStatus,
} from '../types/hub';
import { triggerBlobDownload } from '../utils/exportData';
import { formatTimestampByMode } from '../utils/formatters';

export interface LogsViewProps {
  logs: AppLogEntry[];
  logFilePath: string;
  realtimeStatus: RealtimeStatus;
  onReplaceLogs: (entries: AppLogEntry[], currentLogFile: string) => void;
  onClearLocalLogs: (entry?: AppLogEntry) => void;
}

const LOG_SOURCES = [
  'Hub',
  'OpcUa',
  'OpcDa',
  'OpcAe',
  'Scanner',
  'Pki',
  'Dcom',
  'WorkerClassic',
] as const;

type LevelFilter = 'all' | 'info' | 'warn' | 'error';

function getLevelBadge(level: AppLogLevel): {
  label: string;
  className: string;
} {
  switch (level) {
    case 'error':
      return { label: 'ERRO', className: 'badge badge--danger' };
    case 'warn':
      return { label: 'AVISO', className: 'badge badge--warn' };
    case 'debug':
      return { label: 'DEBUG', className: 'badge badge--neutral' };
    case 'info':
    default:
      return { label: 'INFO', className: 'badge badge--accent' };
  }
}

export function LogsView({
  logs,
  logFilePath,
  realtimeStatus,
  onReplaceLogs,
  onClearLocalLogs,
}: LogsViewProps) {
  const [levelFilter, setLevelFilter] = useState<LevelFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [timestampMode, setTimestampMode] = useState<'utc' | 'local'>('local');

  const [loading, setLoading] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const tableScrollRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMsg(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const loadInitialLogs = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await getLogs({ limit: 500 }, signal);
        if (!signal?.aborted) {
          onReplaceLogs(res.entries, res.currentLogFile);
        }
      } catch (error) {
        if (signal?.aborted) return;
        setErrorMsg(
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao carregar logs do Hub.',
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [onReplaceLogs],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadInitialLogs(controller.signal);
    return () => controller.abort();
  }, [loadInitialLogs]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter !== 'all' && entry.level !== levelFilter) {
        return false;
      }
      if (
        sourceFilter !== 'all' &&
        entry.source.toLowerCase() !== sourceFilter.toLowerCase()
      ) {
        return false;
      }
      if (!q) return true;
      const hay = `${entry.source} ${entry.level} ${entry.message}`.toLowerCase();
      return hay.includes(q);
    });
  }, [logs, levelFilter, sourceFilter, searchQuery]);

  // Auto-scroll to bottom when new entries arrive and autoScroll is enabled
  useEffect(() => {
    if (!autoScroll) return;
    const container = tableScrollRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [filteredLogs.length, autoScroll]);

  const handleCopyVisible = async () => {
    if (filteredLogs.length === 0) return;
    const lines = filteredLogs.map(
      (entry) =>
        `[${formatTimestampByMode(entry.timestampUtc, timestampMode)}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`,
    );
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(lines.join('\n'));
        showToast(
          `${filteredLogs.length} ${filteredLogs.length === 1 ? 'linha copiada' : 'linhas copiadas'}.`,
        );
      } else {
        setErrorMsg('Área de transferência indisponível neste navegador.');
      }
    } catch {
      setErrorMsg('Não foi possível copiar os logs para a área de transferência.');
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    setErrorMsg(null);
    try {
      const { blob, fileName } = await downloadLogs({
        level: levelFilter !== 'all' ? levelFilter : undefined,
        source: sourceFilter !== 'all' ? sourceFilter : undefined,
        search: searchQuery.trim() || undefined,
      });
      triggerBlobDownload(blob, fileName);
      showToast(`Arquivo ${fileName} baixado.`);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao baixar arquivo .log.',
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    setErrorMsg(null);
    try {
      const res = await clearLogs();
      onClearLocalLogs(res.entry);
      showToast('Buffer de logs limpo.');
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao limpar logs do Hub.',
      );
    } finally {
      setClearing(false);
    }
  };

  const realtimeBadge = (() => {
    switch (realtimeStatus) {
      case 'connected':
        return { label: 'Ao vivo', className: 'badge badge--ok', led: 'led led--ok led--pulse' };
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
      aria-labelledby="logs-heading"
    >
      <div className="view-header">
        <div className="view-title-row">
          <h1 id="logs-heading" className="view-title">
            Logs da Aplicação
          </h1>
          <span
            className={realtimeBadge.className}
            title="Stream de logs em tempo real via SignalR"
          >
            <span className={realtimeBadge.led} aria-hidden="true" />
            <span>{realtimeBadge.label}</span>
          </span>
        </div>

        <div className="view-actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void loadInitialLogs()}
            disabled={loading}
          >
            {loading ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>Atualizar</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            onClick={() =>
              setTimestampMode((prev) => (prev === 'utc' ? 'local' : 'utc'))
            }
            aria-label="Alternar fuso horário dos logs"
          >
            <Clock size={14} aria-hidden="true" />
            <span className="mono">{timestampMode === 'utc' ? 'UTC' : 'Local'}</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={filteredLogs.length === 0}
            onClick={() => void handleCopyVisible()}
          >
            <Copy size={14} aria-hidden="true" />
            <span>Copiar</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={downloading}
            onClick={() => void handleDownload()}
          >
            {downloading ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <Download size={14} aria-hidden="true" />
            )}
            <span>Baixar .log</span>
          </button>

          <button
            type="button"
            className="btn btn--danger-ghost btn--sm"
            disabled={clearing}
            onClick={() => void handleClear()}
          >
            {clearing ? (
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
          data-testid="logs-toast"
        >
          <Check size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{toastMsg}</span>
        </div>
      )}

      <div className="panel panel--sticky-table">
        <div className="panel-header logs-filter-bar">
          <div className="toolbar-inline" style={{ flex: 1 }}>
            <div className="filter-pills" role="group" aria-label="Filtrar por nível de log">
              {(
                [
                  { id: 'all', label: 'Todos' },
                  { id: 'info', label: 'Info' },
                  { id: 'warn', label: 'Aviso' },
                  { id: 'error', label: 'Erro' },
                ] as { id: LevelFilter; label: string }[]
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`filter-pill ${
                    levelFilter === item.id ? 'filter-pill--active' : ''
                  }`}
                  aria-pressed={levelFilter === item.id}
                  onClick={() => setLevelFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <label htmlFor="logs-source-select" className="sr-only">
              Filtrar por origem
            </label>
            <select
              id="logs-source-select"
              className="input"
              style={{ minHeight: 32, width: 'auto', minWidth: 140, fontSize: 12, padding: '4px 8px' }}
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
            >
              <option value="all">Origem: Todas</option>
              {LOG_SOURCES.map((src) => (
                <option key={src} value={src}>
                  {src}
                </option>
              ))}
            </select>

            <div className="logs-search-wrap">
              <Search
                size={13}
                className="logs-search-icon"
                aria-hidden="true"
              />
              <label htmlFor="logs-search-input" className="sr-only">
                Buscar nos logs
              </label>
              <input
                id="logs-search-input"
                type="text"
                className="input"
                style={{ minHeight: 32, paddingLeft: 28, paddingRight: searchQuery ? 28 : 10, fontSize: 12 }}
                placeholder="Buscar mensagem ou origem…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="input-clear-btn"
                  aria-label="Limpar busca de logs"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="toolbar-inline">
            <label className="logs-autoscroll-toggle">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
              />
              <span>Auto-rolar</span>
            </label>

            <span className="badge badge--neutral" data-testid="logs-count-badge">
              {filteredLogs.length} / {logs.length}
            </span>
          </div>
        </div>

        <div className="panel-body panel-body--flush panel-body--fill">
          <div
            ref={tableScrollRef}
            className="table-scroll table-scroll--fill"
            data-testid="logs-table-scroll"
          >
            <table className="data-table data-table--sticky" data-testid="logs-table">
              <thead>
                <tr>
                  <th scope="col" style={{ width: '175px' }}>
                    Horário ({timestampMode === 'utc' ? 'UTC' : 'Local'})
                  </th>
                  <th scope="col" style={{ width: '88px' }}>
                    Nível
                  </th>
                  <th scope="col" style={{ width: '132px' }}>
                    Origem
                  </th>
                  <th scope="col">Mensagem</th>
                </tr>
              </thead>
              <tbody>
                {loading && logs.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ padding: 0, borderBottom: 0 }}>
                      <div className="empty-state" aria-busy="true">
                        <Loader2 size={20} className="spin" aria-hidden="true" />
                        <h3 className="empty-state-title">Carregando logs…</h3>
                      </div>
                    </td>
                  </tr>
                ) : filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={4} style={{ padding: 0, borderBottom: 0 }}>
                      <div className="empty-state">
                        <span className="empty-state-icon" aria-hidden="true">
                          <ScrollText size={20} />
                        </span>
                        <h3 className="empty-state-title">
                          Nenhum log encontrado
                        </h3>
                        <p className="empty-state-desc">
                          {logs.length === 0
                            ? 'Os eventos operacionais do Hub e do Worker Classic aparecerão aqui em tempo real.'
                            : 'Ajuste os filtros de nível, origem ou busca para visualizar outras entradas.'}
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((entry) => {
                    const badge = getLevelBadge(entry.level);
                    return (
                      <tr
                        key={entry.id}
                        className={
                          entry.level === 'error'
                            ? 'log-row--error'
                            : entry.level === 'warn'
                              ? 'log-row--warn'
                              : undefined
                        }
                      >
                        <td className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                          {formatTimestampByMode(entry.timestampUtc, timestampMode)}
                        </td>
                        <td>
                          <span className={badge.className}>{badge.label}</span>
                        </td>
                        <td className="mono" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                          {entry.source}
                        </td>
                        <td className="log-message-cell">{entry.message}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {logFilePath && (
          <div className="logs-file-footer" data-testid="logs-file-path">
            <FileText size={12} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span className="field-hint">Arquivo portátil:</span>
            <span className="mono logs-file-path-text" title={logFilePath}>
              {logFilePath}
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
