import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BellOff,
  BellRing,
  Clock,
  Download,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { HubApiError } from '../api/hubClient';
import type {
  AlarmEvent,
  ServerSession,
  SystemInfo,
} from '../types/hub';
import {
  buildAlarmsExport,
  triggerTextDownload,
} from '../utils/exportData';
import { formatTimestampByMode } from '../utils/formatters';

interface AlarmsViewProps {
  systemInfo: SystemInfo;
  sessions: ServerSession[];
  alarms: AlarmEvent[];
  subscribedSessionIds: Record<string, boolean>;
  onSubscribeAlarms: (
    sessionId: string,
    areas: string[],
    minSeverity: number,
    maxBufferSize: number,
  ) => Promise<void>;
  onUnsubscribeAlarms: (sessionId: string) => Promise<void>;
  onReloadAlarms: (sessionId: string) => Promise<void>;
}

function getSeverityBadge(severity: number): {
  label: string;
  className: string;
} {
  if (severity >= 700) {
    return { label: `${severity} · Crítico`, className: 'badge badge--danger' };
  }
  if (severity >= 400) {
    return { label: `${severity} · Alerta`, className: 'badge badge--warn' };
  }
  return { label: `${severity} · Info`, className: 'badge badge--accent' };
}

export function AlarmsView({
  systemInfo,
  sessions,
  alarms,
  subscribedSessionIds,
  onSubscribeAlarms,
  onUnsubscribeAlarms,
  onReloadAlarms,
}: AlarmsViewProps) {
  const aeSupported = systemInfo.protocols.opcAe.supported;
  const aeReason =
    systemInfo.protocols.opcAe.reason ??
    'OPC A&E depende da pilha COM/DCOM do Windows e está indisponível neste sistema operacional.';

  const aeSessions = useMemo(
    () => sessions.filter((s) => s.protocol === 'opcAe'),
    [sessions],
  );

  const [selectedSessionId, setSelectedSessionId] = useState<string>('');
  const [areasInput, setAreasInput] = useState('');
  const [subMinSeverity, setSubMinSeverity] = useState('1');
  const [maxBufferSize, setMaxBufferSize] = useState('1000');

  const [filterMinSeverity, setFilterMinSeverity] = useState('0');
  const [searchQuery, setSearchQuery] = useState('');
  const [timestampMode, setTimestampMode] = useState<'utc' | 'local'>('utc');

  const [busyAction, setBusyAction] = useState<'sub' | 'unsub' | 'reload' | null>(
    null,
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveSessionId =
    selectedSessionId && aeSessions.some((s) => s.sessionId === selectedSessionId)
      ? selectedSessionId
      : aeSessions[0]?.sessionId ?? '';

  const isSubscribed = Boolean(
    effectiveSessionId && subscribedSessionIds[effectiveSessionId],
  );

  const handleSubscribeSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!effectiveSessionId) return;
    setBusyAction('sub');
    setErrorMsg(null);
    try {
      const areas = areasInput
        .split(/[,;]+/)
        .map((a) => a.trim())
        .filter((a) => a.length > 0);
      const sev = Math.min(
        1000,
        Math.max(1, Number.parseInt(subMinSeverity, 10) || 1),
      );
      const buf = Math.min(
        10000,
        Math.max(1, Number.parseInt(maxBufferSize, 10) || 1000),
      );
      await onSubscribeAlarms(effectiveSessionId, areas, sev, buf);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao assinar feed OPC A&E.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnsubscribe = async () => {
    if (!effectiveSessionId) return;
    setBusyAction('unsub');
    setErrorMsg(null);
    try {
      await onUnsubscribeAlarms(effectiveSessionId);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao cancelar assinatura A&E.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleReload = async () => {
    if (!effectiveSessionId) return;
    setBusyAction('reload');
    setErrorMsg(null);
    try {
      await onReloadAlarms(effectiveSessionId);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao carregar histórico de alarmes.',
      );
    } finally {
      setBusyAction(null);
    }
  };

  const filteredAlarms = useMemo(() => {
    const minSev = Number.parseInt(filterMinSeverity, 10) || 0;
    const q = searchQuery.trim().toLowerCase();

    return alarms.filter((ev) => {
      if (effectiveSessionId && ev.sessionId !== effectiveSessionId) {
        return false;
      }
      if (ev.severity < minSev) {
        return false;
      }
      if (!q) return true;
      const hay = `${ev.source} ${ev.area ?? ''} ${ev.message} ${ev.conditionName ?? ''} ${ev.subConditionName ?? ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [alarms, effectiveSessionId, filterMinSeverity, searchQuery]);

  const handleExportCsv = () => {
    if (filteredAlarms.length === 0) return;
    const csv = buildAlarmsExport(filteredAlarms, timestampMode);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    triggerTextDownload(
      csv,
      `ia-opc-alarms-${stamp}.csv`,
      'text/csv;charset=utf-8',
    );
  };

  return (
    <section aria-labelledby="alarms-heading">
      <div className="view-header">
        <div>
          <h1 id="alarms-heading" className="view-title">
            Alarmes &amp; Eventos (OPC A&amp;E)
          </h1>
          <p className="view-subtitle">
            Stream ao vivo via SignalR e buffer histórico de condições, alarmes e
            eventos recebidos de servidores OPC A&amp;E.
          </p>
        </div>

        <div className="view-actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() =>
              setTimestampMode((prev) => (prev === 'utc' ? 'local' : 'utc'))
            }
            aria-label="Alternar fuso horário dos alarmes"
          >
            <Clock size={14} aria-hidden="true" />
            <span className="mono">
              Timestamp: {timestampMode === 'utc' ? 'UTC' : 'Local'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled={filteredAlarms.length === 0}
            onClick={handleExportCsv}
          >
            <Download size={14} aria-hidden="true" />
            <span>Exportar CSV</span>
          </button>
        </div>
      </div>

      {!aeSupported && (
        <div className="notice-banner notice-banner--warn" role="status">
          <AlertTriangle
            size={16}
            style={{ flexShrink: 0, marginTop: 1 }}
            aria-hidden="true"
          />
          <div>
            <strong>OPC A&amp;E desabilitado nesta plataforma:</strong> {aeReason}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {aeSupported && aeSessions.length > 0 && (
        <form
          className="panel"
          onSubmit={(e) => void handleSubscribeSubmit(e)}
          noValidate
          aria-label="Controle de assinatura OPC A&E"
        >
          <div className="panel-header">
            <h2 className="panel-title">
              <BellRing size={15} aria-hidden="true" />
              <span>Assinatura de Sessão OPC A&amp;E</span>
            </h2>
            <span className={`badge ${isSubscribed ? 'badge--ok' : 'badge--neutral'}`}>
              {isSubscribed ? 'Assinatura ativa' : 'Não assinada'}
            </span>
          </div>
          <div className="panel-body">
            <div className="form-grid">
              <div className="field col-4">
                <label htmlFor="ae-session-select" className="field-label">
                  Sessão OPC A&amp;E
                </label>
                <select
                  id="ae-session-select"
                  className="input"
                  value={effectiveSessionId}
                  onChange={(e) => setSelectedSessionId(e.target.value)}
                  disabled={busyAction !== null}
                >
                  {aeSessions.map((s) => (
                    <option key={s.sessionId} value={s.sessionId}>
                      {s.displayName || s.endpointOrProgId} ({s.host})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field col-4">
                <label htmlFor="ae-areas-input" className="field-label">
                  Áreas (opcional, separadas por vírgula)
                </label>
                <input
                  id="ae-areas-input"
                  type="text"
                  className="input input--mono"
                  placeholder="Ex.: Linha01, Caldeira"
                  value={areasInput}
                  onChange={(e) => setAreasInput(e.target.value)}
                  disabled={busyAction !== null}
                />
              </div>

              <div className="field col-4">
                <div className="form-grid" style={{ gap: 8 }}>
                  <div className="field col-6">
                    <label htmlFor="ae-sub-severity" className="field-label">
                      Sev. mín. (1–1000)
                    </label>
                    <input
                      id="ae-sub-severity"
                      type="number"
                      min={1}
                      max={1000}
                      className="input input--mono"
                      value={subMinSeverity}
                      onChange={(e) => setSubMinSeverity(e.target.value)}
                      disabled={busyAction !== null}
                    />
                  </div>
                  <div className="field col-6">
                    <label htmlFor="ae-max-buffer" className="field-label">
                      Buffer máx.
                    </label>
                    <input
                      id="ae-max-buffer"
                      type="number"
                      min={1}
                      max={10000}
                      className="input input--mono"
                      value={maxBufferSize}
                      onChange={(e) => setMaxBufferSize(e.target.value)}
                      disabled={busyAction !== null}
                    />
                  </div>
                </div>
              </div>

              <div className="col-12" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleReload()}
                >
                  {busyAction === 'reload' ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={14} aria-hidden="true" />
                  )}
                  <span>Recarregar histórico</span>
                </button>

                {isSubscribed && (
                  <button
                    type="button"
                    className="btn btn--danger-ghost btn--sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleUnsubscribe()}
                  >
                    {busyAction === 'unsub' ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <BellOff size={14} aria-hidden="true" />
                    )}
                    <span>Cancelar assinatura</span>
                  </button>
                )}

                <button
                  type="submit"
                  className="btn btn--primary btn--sm"
                  disabled={busyAction !== null}
                >
                  {busyAction === 'sub' ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <BellRing size={14} aria-hidden="true" />
                  )}
                  <span>{isSubscribed ? 'Atualizar assinatura' : 'Assinar alarmes'}</span>
                </button>
              </div>
            </div>
          </div>
        </form>
      )}

      <div className="panel">
        <div className="panel-header" style={{ flexWrap: 'wrap' }}>
          <h2 className="panel-title">
            <BellRing size={15} aria-hidden="true" />
            <span>Feed de Alarmes &amp; Eventos</span>
          </h2>

          <div className="toolbar-inline">
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <label htmlFor="ae-filter-severity" className="field-hint">
                Sev. ≥
              </label>
              <select
                id="ae-filter-severity"
                className="input"
                style={{ minHeight: 32, width: 120, fontSize: 12, padding: '4px 8px' }}
                value={filterMinSeverity}
                onChange={(e) => setFilterMinSeverity(e.target.value)}
              >
                <option value="0">Todas (0+)</option>
                <option value="250">250+</option>
                <option value="400">400+ Alerta</option>
                <option value="700">700+ Crítico</option>
              </select>
            </div>

            <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
              <Search
                size={13}
                style={{ position: 'absolute', left: 10, color: 'var(--text-muted)' }}
                aria-hidden="true"
              />
              <label htmlFor="ae-search-input" className="sr-only">
                Buscar alarmes por origem, área ou mensagem
              </label>
              <input
                id="ae-search-input"
                type="text"
                className="input"
                style={{ minHeight: 32, paddingLeft: 30, fontSize: 12, width: 220 }}
                placeholder="Buscar origem, área ou mensagem…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <span className="badge badge--neutral">
              {filteredAlarms.length}{' '}
              {filteredAlarms.length === 1 ? 'evento' : 'eventos'}
            </span>
          </div>
        </div>

        <div className="panel-body panel-body--flush">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Severidade</th>
                  <th scope="col">Área</th>
                  <th scope="col">Origem</th>
                  <th scope="col">Mensagem / Condição</th>
                  <th scope="col">Estado</th>
                  <th scope="col">
                    Timestamp ({timestampMode === 'utc' ? 'UTC' : 'Local'})
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredAlarms.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ padding: 0, borderBottom: 0 }}>
                      <div className="empty-state">
                        <span className="empty-state-icon" aria-hidden="true">
                          <BellRing size={20} />
                        </span>
                        <h3 className="empty-state-title">
                          {aeSupported
                            ? aeSessions.length === 0
                              ? 'Nenhuma sessão OPC A&E conectada'
                              : 'Aguardando eventos OPC A&E'
                            : 'Feed OPC A&E indisponível fora do Windows'}
                        </h3>
                        <p className="empty-state-desc">
                          {aeSupported
                            ? aeSessions.length === 0
                              ? 'Conecte-se a um servidor OPC A&E no Scanner de IP para assinar o stream de alarmes e eventos.'
                              : 'Clique em "Assinar alarmes" acima ou ajuste os filtros para visualizar condições e eventos recebidos.'
                            : 'Execute o pacote portátil em Windows (win-x64 ou win-x86) para monitorar alarmes e eventos OPC A&E via COM/DCOM.'}
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredAlarms.map((ev) => {
                    const sev = getSeverityBadge(ev.severity);
                    return (
                      <tr key={ev.eventId}>
                        <td>
                          <span className={sev.className}>{sev.label}</span>
                          <div className="field-hint mono" style={{ marginTop: 2 }}>
                            {ev.eventType}
                          </div>
                        </td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {ev.area ?? '—'}
                        </td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {ev.source}
                        </td>
                        <td>
                          <div>{ev.message}</div>
                          {ev.conditionName && (
                            <div className="field-hint mono" style={{ marginTop: 2 }}>
                              {ev.conditionName}
                              {ev.subConditionName ? ` · ${ev.subConditionName}` : ''}
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="spec-chip-row">
                            {ev.active !== null && (
                              <span
                                className={`badge ${
                                  ev.active ? 'badge--danger' : 'badge--neutral'
                                }`}
                              >
                                {ev.active ? 'Ativo' : 'Inativo'}
                              </span>
                            )}
                            {ev.acknowledged !== null && (
                              <span
                                className={`badge ${
                                  ev.acknowledged ? 'badge--ok' : 'badge--warn'
                                }`}
                              >
                                {ev.acknowledged ? 'Reconhecido' : 'Não reconhecido'}
                              </span>
                            )}
                            {ev.active === null && ev.acknowledged === null && (
                              <span className="badge badge--neutral">Evento</span>
                            )}
                          </div>
                        </td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {formatTimestampByMode(ev.occurredAtUtc, timestampMode)}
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
