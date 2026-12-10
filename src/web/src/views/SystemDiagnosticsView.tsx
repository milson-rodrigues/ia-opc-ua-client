import { useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Cpu,
  FolderOpen,
  Loader2,
  RefreshCw,
  ServerCog,
  Shield,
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
  description: string;
} {
  switch (status) {
    case 'running':
      return {
        label: 'running · Em execução',
        className: 'badge badge--ok',
        description:
          'Processo isolado OpcClassicWorker em execução para descoberta OPCEnum e operações OPC DA / A&E via COM/DCOM Reg-Free.',
      };
    case 'stopped':
      return {
        label: 'stopped · Parado',
        className: 'badge badge--warn',
        description:
          'OpcClassicWorker disponível na plataforma, porém inativo no momento. Será iniciado sob demanda ou aguarda reativação.',
      };
    case 'unavailable':
      return {
        label: 'unavailable · Indisponível',
        className: 'badge badge--danger',
        description:
          'OpcClassicWorker indisponível neste ambiente Windows. Verifique se o executável do worker está presente na pasta portátil.',
      };
    case 'unsupported':
      return {
        label: 'unsupported · Não suportado',
        className: 'badge badge--neutral',
        description:
          'OpcClassicWorker é exclusivo para Windows (COM/DCOM). Neste sistema operacional apenas OPC UA nativo está ativo.',
      };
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
    stack: string;
    info: ProtocolSupport;
  }[] = [
    {
      key: 'opcUa',
      label: 'OPC UA',
      stack: 'Pilha nativa multiplataforma (.NET 10)',
      info: systemInfo.protocols.opcUa,
    },
    {
      key: 'opcDa',
      label: 'OPC DA',
      stack: 'Worker isolado COM/DCOM Reg-Free (Windows)',
      info: systemInfo.protocols.opcDa,
    },
    {
      key: 'opcAe',
      label: 'OPC A&E',
      stack: 'Worker isolado COM/DCOM Reg-Free (Windows)',
      info: systemInfo.protocols.opcAe,
    },
  ];

  const workerMeta = getWorkerBadge(systemInfo.workerClassic.status);

  return (
    <section aria-labelledby="system-heading">
      <div className="view-header">
        <div>
          <h1 id="system-heading" className="view-title">
            Sistema &amp; Diagnóstico
          </h1>
          <p className="view-subtitle">
            Telemetria em tempo real do Hub local, capacidades de protocolo por SO,
            diretório portátil e status do OpcClassicWorker.
          </p>
        </div>

        <div className="view-actions">
          {lastUpdatedUtc && (
            <span className="field-hint mono" aria-label="Última atualização">
              Atualizado: {formatLocalTimestamp(lastUpdatedUtc)}
            </span>
          )}
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void onRefresh()}
            disabled={refreshing}
          >
            {refreshing ? (
              <Loader2 size={15} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={15} aria-hidden="true" />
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

      {/* Summary Telemetry Strip */}
      <div className="diag-summary-strip" aria-label="Resumo do ambiente">
        <div className="diag-metric">
          <span className="diag-metric-label">Sistema Operacional</span>
          <span className="diag-metric-value">
            {systemInfo.os} ({systemInfo.architecture})
          </span>
          <span className="diag-metric-sub">{systemInfo.osDescription}</span>
        </div>

        <div className="diag-metric">
          <span className="diag-metric-label">Runtime Identifier (RID)</span>
          <span className="diag-metric-value">{systemInfo.runtimeIdentifier}</span>
          <span className="diag-metric-sub">
            {systemInfo.appName} v{systemInfo.version}
          </span>
        </div>

        <div className="diag-metric">
          <span className="diag-metric-label">Saúde do Hub (/api/health)</span>
          <span className="diag-metric-value">
            {hubHealthy === false ? 'Degradado' : 'Operacional (OK)'}
          </span>
          <span className="diag-metric-sub">Escuta restrita em 127.0.0.1</span>
        </div>

        <div className="diag-metric">
          <span className="diag-metric-label">Tempo de Atividade</span>
          <span className="diag-metric-value">
            {formatUptime(systemInfo.startedAtUtc)}
          </span>
          <span className="diag-metric-sub mono">
            {formatUtcTimestamp(systemInfo.startedAtUtc)}
          </span>
        </div>
      </div>

      {/* Protocol Availability Matrix */}
      <div className="diag-protocol-grid" aria-label="Status dos protocolos OPC">
        {protocolEntries.map((item) => (
          <article key={item.key} className="protocol-card">
            <div className="protocol-card-head">
              <h2 className="protocol-card-name">{item.label}</h2>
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

            <div className="field-hint">{item.stack}</div>

            <p className="protocol-card-reason">
              {item.info.reason
                ? item.info.reason
                : item.info.supported
                  ? `Protocolo ${item.label} pronto para uso neste ambiente.`
                  : `Protocolo ${item.label} indisponível neste sistema operacional.`}
            </p>
          </article>
        ))}
      </div>

      {/* Worker Classic & Portable Data Directory */}
      <div className="diag-two-col">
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
              <span className="kv-key">Estado reportado</span>
              <span className="kv-val mono">{systemInfo.workerClassic.status}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Diagnóstico</span>
              <span className="kv-val">{workerMeta.description}</span>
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
                <span className="kv-key">
                  <Shield size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} aria-hidden="true" />
                  Iniciado em (UTC)
                </span>
                <span className="kv-val mono">
                  {formatUtcTimestamp(systemInfo.startedAtUtc)}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Iniciado em (Local)</span>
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
