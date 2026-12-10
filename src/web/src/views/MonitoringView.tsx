import { useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertCircle,
  Clock,
  Download,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { HubApiError } from '../api/hubClient';
import type {
  MonitoredTagItem,
  RealtimeStatus,
  ServerSession,
} from '../types/hub';
import {
  buildMonitoringExport,
  triggerTextDownload,
} from '../utils/exportData';
import { formatTimestampByMode } from '../utils/formatters';
import { getQualityMeta, PROTOCOL_META } from '../utils/protocolMeta';

interface MonitoringViewProps {
  sessions: ServerSession[];
  monitoredTags: MonitoredTagItem[];
  realtimeStatus: RealtimeStatus;
  onReadBatch: () => Promise<void>;
  onSubscribeManualNode: (
    session: ServerSession,
    nodeId: string,
    samplingIntervalMs: number,
  ) => Promise<void>;
  onUnsubscribeNode: (item: MonitoredTagItem) => Promise<void>;
  onUnsubscribeAll: () => Promise<void>;
}

export function MonitoringView({
  sessions,
  monitoredTags,
  realtimeStatus,
  onReadBatch,
  onSubscribeManualNode,
  onUnsubscribeNode,
  onUnsubscribeAll,
}: MonitoringViewProps) {
  const [timestampMode, setTimestampMode] = useState<'utc' | 'local'>('utc');
  const [readingBatch, setReadingBatch] = useState(false);
  const [removingKey, setRemovingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const tagSessions = useMemo(
    () => sessions.filter((s) => s.protocol !== 'opcAe'),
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

  const handleReadBatchClick = async () => {
    setReadingBatch(true);
    setErrorMsg(null);
    try {
      await onReadBatch();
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

  const handleRemoveItem = async (item: MonitoredTagItem) => {
    setRemovingKey(item.key);
    setErrorMsg(null);
    try {
      await onUnsubscribeNode(item);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao cancelar assinatura da tag.',
      );
    } finally {
      setRemovingKey(null);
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
      await onSubscribeManualNode(targetSession, cleanedNodeId, interval);
      setManualNodeId('');
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao assinar tag manualmente.',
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

  const realtimeBadge = (() => {
    switch (realtimeStatus) {
      case 'connected':
        return { label: 'SignalR: Ao vivo', className: 'badge badge--ok', led: 'led led--ok' };
      case 'connecting':
      case 'reconnecting':
        return {
          label: 'SignalR: Reconectando',
          className: 'badge badge--warn',
          led: 'led led--warn',
        };
      default:
        return {
          label: 'SignalR: Fallback manual',
          className: 'badge badge--neutral',
          led: 'led led--muted',
        };
    }
  })();

  return (
    <section aria-labelledby="monitoring-heading">
      <div className="view-header">
        <div>
          <h1 id="monitoring-heading" className="view-title">
            Monitoramento (UA / DA)
          </h1>
          <p className="view-subtitle">
            Leitura contínua via SignalR e leitura sob demanda de tags OPC UA e
            OPC DA com precisão tabular, preservação de valores Uncertain e
            exportação direta CSV/TSV.
          </p>
        </div>

        <div className="view-actions">
          <span className={realtimeBadge.className}>
            <span className={realtimeBadge.led} aria-hidden="true" />
            <span>{realtimeBadge.label}</span>
          </span>

          <button
            type="button"
            className="btn btn--sm"
            onClick={() =>
              setTimestampMode((prev) => (prev === 'utc' ? 'local' : 'utc'))
            }
            aria-label="Alternar fuso horário dos timestamps"
          >
            <Clock size={14} aria-hidden="true" />
            <span className="mono">
              Timestamp: {timestampMode === 'utc' ? 'UTC' : 'Local'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={monitoredTags.length === 0 || readingBatch}
            onClick={() => void handleReadBatchClick()}
          >
            {readingBatch ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>{readingBatch ? 'Lendo…' : 'Ler lote agora'}</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={monitoredTags.length === 0}
            onClick={() => handleExport('csv')}
          >
            <Download size={14} aria-hidden="true" />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={monitoredTags.length === 0}
            onClick={() => handleExport('tsv')}
          >
            <Download size={14} aria-hidden="true" />
            <span>Exportar TSV</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {tagSessions.length > 0 && (
        <form
          className="panel"
          onSubmit={(e) => void handleAddManualSubmit(e)}
          noValidate
          aria-label="Assinar tag manualmente"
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

              <div className="field col-4">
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

              <div className="field col-4">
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
                    <span>Assinar</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </form>
      )}

      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <Activity size={15} aria-hidden="true" />
            <span>Tabela de Tags em Tempo Real</span>
          </h2>
          <div className="toolbar-inline">
            <span className="badge badge--neutral">
              {monitoredTags.length}{' '}
              {monitoredTags.length === 1 ? 'tag assinada' : 'tags assinadas'}
            </span>
            {monitoredTags.length > 0 && (
              <button
                type="button"
                className="btn btn--danger-ghost btn--sm"
                onClick={() => void onUnsubscribeAll()}
              >
                <Trash2 size={13} aria-hidden="true" />
                <span>Remover todas</span>
              </button>
            )}
          </div>
        </div>

        <div className="panel-body panel-body--flush">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Sessão / Protocolo</th>
                  <th scope="col">NodeId / ItemId</th>
                  <th scope="col">Valor</th>
                  <th scope="col">Qualidade</th>
                  <th scope="col">
                    Timestamp ({timestampMode === 'utc' ? 'UTC' : 'Local'})
                  </th>
                  <th scope="col">Tipo</th>
                  <th scope="col">Ação</th>
                </tr>
              </thead>
              <tbody>
                {monitoredTags.length === 0 ? (
                  <tr>
                    <td colSpan={7} style={{ padding: 0, borderBottom: 0 }}>
                      <div className="empty-state">
                        <span className="empty-state-icon" aria-hidden="true">
                          <Activity size={20} />
                        </span>
                        <h3 className="empty-state-title">
                          Nenhuma tag em monitoramento
                        </h3>
                        <p className="empty-state-desc">
                          Adicione variáveis a partir de Servidores &amp; Explorer ou
                          assine manualmente acima para acompanhar valores, qualidade
                          (Good / Uncertain / Bad), timestamps e exportar CSV ou TSV.
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  monitoredTags.map((item) => {
                    const proto = PROTOCOL_META[item.protocol];
                    const tv = item.latestValue;
                    const qMeta = tv ? getQualityMeta(tv.quality) : null;
                    const tsIso =
                      tv?.sourceTimestampUtc ?? tv?.serverTimestampUtc ?? null;

                    return (
                      <tr key={item.key}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span className={proto.badgeClass}>{proto.shortLabel}</span>
                            <span style={{ fontWeight: 500 }}>
                              {item.sessionDisplayName}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div className="mono" style={{ fontSize: 12 }}>
                            {item.nodeId}
                          </div>
                          {item.displayName && item.displayName !== item.nodeId && (
                            <div className="field-hint">{item.displayName}</div>
                          )}
                        </td>
                        <td>
                          <span className="value-cell-strong">
                            {tv ? (tv.value ?? '(null)') : '—'}
                          </span>
                        </td>
                        <td>
                          {qMeta && tv ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span className={qMeta.badgeClass}>
                                <span className={qMeta.ledClass} aria-hidden="true" />
                                <span>{qMeta.label}</span>
                              </span>
                              {tv.statusCode && (
                                <span className="field-hint mono">{tv.statusCode}</span>
                              )}
                            </div>
                          ) : (
                            <span className="badge badge--neutral">Aguardando</span>
                          )}
                        </td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {formatTimestampByMode(tsIso, timestampMode)}
                        </td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {tv?.rawType ?? '—'}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn--danger-ghost btn--sm"
                            disabled={removingKey === item.key}
                            onClick={() => void handleRemoveItem(item)}
                            aria-label={`Remover tag ${item.nodeId}`}
                          >
                            {removingKey === item.key ? (
                              <Loader2 size={13} className="spin" aria-hidden="true" />
                            ) : (
                              <Trash2 size={13} aria-hidden="true" />
                            )}
                            <span>Remover</span>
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
    </section>
  );
}
