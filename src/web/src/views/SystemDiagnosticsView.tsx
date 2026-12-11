import { useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Cpu,
  FolderOpen,
  Layers,
  Loader2,
  RefreshCw,
  ServerCog,
} from 'lucide-react';
import type { ProtocolSupport, SystemInfo, WorkerClassicStatus } from '../types/hub';
import {
  formatLocalTimestamp,
  formatUptime,
  formatUtcTimestamp,
} from '../utils/formatters';

interface SystemDiagnosticsViewProps {
  systemInfo: SystemInfo;
  hubHealthy: boolean | null;
  refreshing: boolean;
  refreshError: string | null;
  lastUpdatedUtc: string | null;
  onRefresh: () => Promise<void>;
}

function getWorkerBadge(status: WorkerClassicStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'running':
      return { label: 'running · Em execução', className: 'badge badge--ok' };
    case 'stopped':
      return { label: 'stopped · Parado', className: 'badge badge--warn' };
    case 'unavailable':
      return { label: 'unavailable · Indisponível', className: 'badge badge--danger' };
    case 'unsupported':
      return { label: 'unsupported · Não suportado', className: 'badge badge--neutral' };
  }
}

export function SystemDiagnosticsView({
  systemInfo,
  hubHealthy,
  refreshing,
  refreshError,
  lastUpdatedUtc,
  onRefresh,
}: SystemDiagnosticsViewProps) {
  const [copiedPath, setCopiedPath] = useState(false);

  const handleCopyDirectory = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(systemInfo.dataDirectory);
        setCopiedPath(true);
        window.setTimeout(() => setCopiedPath(false), 1800);
      }
    } catch {
      setCopiedPath(false);
    }
  };

  const protocolEntries: {
    key: string;
    label: string;
    info: ProtocolSupport;
  }[] = [
    { key: 'opcUa', label: 'OPC UA', info: systemInfo.protocols.opcUa },
    { key: 'opcDa', label: 'OPC DA', info: systemInfo.protocols.opcDa },
    { key: 'opcAe', label: 'OPC A&E', info: systemInfo.protocols.opcAe },
  ];

  const workerMeta = getWorkerBadge(systemInfo.workerClassic.status);

  return (
    <section aria-labelledby="system-heading">
      <div className="view-header">
        <h1 id="system-heading" className="view-title">
          Sistema &amp; Diagnóstico
        </h1>

        <div className="view-actions">
          {lastUpdatedUtc && (
            <span className="field-hint mono" aria-label="Última atualização">
              {formatLocalTimestamp(lastUpdatedUtc)}
            </span>
          )}
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => void onRefresh()}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>{refreshing ? 'Atualizando…' : 'Atualizar status'}</span>
          </button>
        </div>
      </div>

      {refreshError && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>Falha ao atualizar status do Hub: {refreshError}</span>
        </div>
      )}

      {/* Compact Telemetry Strip */}
      <div className="diag-summary-strip" aria-label="Resumo do ambiente">
        <div className="diag-metric">
          <span className="diag-metric-label">Sistema Operacional</span>
          <span className="diag-metric-value">
            {systemInfo.os} ({systemInfo.architecture})
          </span>
          <span className="diag-metric-sub">{systemInfo.osDescription}</span>
        </div>

        <div className="diag-metric">
          <span className="diag-metric-label">Runtime (RID)</span>
          <span className="diag-metric-value">{systemInfo.runtimeIdentifier}</span>
          <span className="diag-metric-sub">v{systemInfo.version}</span>
        </div>

        <div className="diag-metric">
          <span className="diag-metric-label">Hub (/api/health)</span>
          <span className="diag-metric-value">
            {hubHealthy === false ? 'Degradado' : 'Operacional (OK)'}
          </span>
          <span className="diag-metric-sub mono">127.0.0.1</span>
        </div>

        <div className="diag-metric">
          <span className="diag-metric-label">Uptime</span>
          <span className="diag-metric-value">
            {formatUptime(systemInfo.startedAtUtc)}
          </span>
          <span className="diag-metric-sub mono">
            {formatUtcTimestamp(systemInfo.startedAtUtc)}
          </span>
        </div>
      </div>

      {/* Clean 2-column layout */}
      <div className="diag-two-col">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="panel" aria-label="Status dos protocolos OPC">
            <div className="panel-header">
              <h2 className="panel-title">
                <Layers size={15} aria-hidden="true" />
                <span>Protocolos OPC</span>
              </h2>
            </div>
            <div className="kv-list">
              {protocolEntries.map((item) => (
                <div key={item.key} className="kv-row">
                  <div>
                    <div className="mono" style={{ fontWeight: 600 }}>
                      {item.label}
                    </div>
                    {item.info.reason && (
                      <div className="field-hint" style={{ marginTop: 2 }}>
                        {item.info.reason}
                      </div>
                    )}
                  </div>
                  <span
                    className={`badge ${
                      item.info.supported ? 'badge--ok' : 'badge--warn'
                    }`}
                  >
                    <span
                      className={`led ${item.info.supported ? 'led--ok' : 'led--warn'}`}
                      aria-hidden="true"
                    />
                    <span>{item.info.supported ? 'Disponível' : 'Indisponível'}</span>
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <ServerCog size={15} aria-hidden="true" />
                <span>OpcClassicWorker</span>
              </h2>
              <span className={workerMeta.className}>{workerMeta.label}</span>
            </div>
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Disponível no pacote</span>
                <span className="kv-val mono">
                  {systemInfo.workerClassic.available ? 'Sim' : 'Não'}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Estado</span>
                <span className="kv-val mono">{systemInfo.workerClassic.status}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <FolderOpen size={15} aria-hidden="true" />
              <span>Diretório Portátil &amp; Runtime</span>
            </h2>
            <span className="badge badge--neutral">Self-Contained</span>
          </div>
          <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div>
              <div className="field-label" style={{ marginBottom: 6 }}>
                <span>Diretório de dados (data/)</span>
              </div>
              <div className="path-box">
                <span data-testid="data-directory-path">{systemInfo.dataDirectory}</span>
                <button
                  type="button"
                  className="btn btn--sm"
                  onClick={() => void handleCopyDirectory()}
                  aria-label="Copiar caminho do diretório de dados"
                >
                  {copiedPath ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  <span>{copiedPath ? 'Copiado' : 'Copiar'}</span>
                </button>
              </div>
            </div>

            <div className="kv-list" style={{ border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-md)' }}>
              <div className="kv-row">
                <span className="kv-key">
                  <Cpu size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} aria-hidden="true" />
                  Arquitetura
                </span>
                <span className="kv-val mono">{systemInfo.architecture}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Iniciado (UTC)</span>
                <span className="kv-val mono">
                  {formatUtcTimestamp(systemInfo.startedAtUtc)}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Iniciado (Local)</span>
                <span className="kv-val mono">
                  {formatLocalTimestamp(systemInfo.startedAtUtc)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
