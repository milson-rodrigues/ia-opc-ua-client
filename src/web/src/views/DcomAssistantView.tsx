import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Download,
  FileCode2,
  Loader2,
  Network,
  Play,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { HubApiError, runDcomDiagnostics } from '../api/hubClient';
import type { DcomDiagnosticsResponse } from '../types/hub';
import { triggerTextDownload } from '../utils/exportData';
import { DEFAULT_OPC_UA_PORTS, parsePortList } from '../utils/formatters';

export function DcomAssistantView() {
  const [targetHost, setTargetHost] = useState('');
  const [uaPortsInput, setUaPortsInput] = useState(DEFAULT_OPC_UA_PORTS);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<DcomDiagnosticsResponse | null>(null);

  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedCmdId, setCopiedCmdId] = useState<string | null>(null);

  const executeDiagnostics = useCallback(
    async (host: string | null, ports: number[] | null) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await runDcomDiagnostics({
          targetHost: host,
          uaPorts: ports,
        });
        setResult(res);
      } catch (error) {
        setErrorMsg(
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao executar diagnóstico DCOM no Hub local.',
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void executeDiagnostics(null, null);
  }, [executeDiagnostics]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleanedHost = targetHost.trim() || null;
    const parsed = parsePortList(uaPortsInput);
    if (parsed.invalidTokens.length > 0) {
      setErrorMsg(
        `Portas inválidas: ${parsed.invalidTokens.join(', ')}. Use inteiros entre 1 e 65535.`,
      );
      return;
    }
    await executeDiagnostics(
      cleanedHost,
      parsed.ports.length > 0 ? parsed.ports : null,
    );
  };

  const handleCopyScript = async () => {
    if (!result?.generatedFirewallScript) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(result.generatedFirewallScript);
        setCopiedScript(true);
        window.setTimeout(() => setCopiedScript(false), 1800);
      }
    } catch {
      setCopiedScript(false);
    }
  };

  const handleDownloadScript = () => {
    if (!result?.generatedFirewallScript) return;
    triggerTextDownload(
      result.generatedFirewallScript,
      'ia-opc-dcom-firewall-assist.ps1',
      'text/plain;charset=utf-8',
    );
  };

  const handleCopyCommand = async (id: string, command: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
        setCopiedCmdId(id);
        window.setTimeout(() => setCopiedCmdId(null), 1800);
      }
    } catch {
      setCopiedCmdId(null);
    }
  };

  return (
    <section aria-labelledby="dcom-heading">
      <div className="view-header">
        <div>
          <h1 id="dcom-heading" className="view-title">
            Assistente DCOM (OPC DA / A&amp;E)
          </h1>
          <p className="view-subtitle">
            Diagnóstico local e remoto para OPC Classic: conectividade TCP (porta
            135 + OPC UA), DLLs Reg-Free COM, serviço OPCEnum, endurecimento
            KB5004442 e script PowerShell guiado.
          </p>
        </div>
      </div>

      <div className="notice-banner notice-banner--info" role="note">
        <ShieldAlert
          size={16}
          style={{ flexShrink: 0, marginTop: 1 }}
          aria-hidden="true"
        />
        <div>
          <strong>Operação 100% somente leitura:</strong> o IA OPC Client{' '}
          <strong>nunca altera o Windows, o registro COM/DCOM ou o firewall sozinho</strong>.
          Todos os comandos e o script PowerShell abaixo são apenas sugestões
          auditáveis para execução manual pelo administrador.
        </div>
      </div>

      {/* Diagnostic Trigger Form */}
      <form
        className="panel"
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        aria-label="Executar diagnóstico DCOM e conectividade TCP"
      >
        <div className="panel-header">
          <h2 className="panel-title">
            <Wrench size={15} aria-hidden="true" />
            <span>Parâmetros do Diagnóstico</span>
          </h2>
        </div>
        <div className="panel-body">
          <div className="form-grid">
            <div className="field col-6">
              <label htmlFor="dcom-target-host" className="field-label">
                <span>IP ou Hostname alvo (opcional)</span>
                <span className="field-hint">Deixe vazio para diagnóstico local</span>
              </label>
              <input
                id="dcom-target-host"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className="input input--mono"
                placeholder="Ex.: 192.168.10.50 ou scada-srv01"
                value={targetHost}
                onChange={(e) => setTargetHost(e.target.value)}
                disabled={loading}
              />
            </div>

            <div className="field col-6">
              <label htmlFor="dcom-ua-ports" className="field-label">
                <span>Portas OPC UA adicionais para teste TCP</span>
              </label>
              <div className="toolbar-inline">
                <input
                  id="dcom-ua-ports"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  className="input input--mono"
                  style={{ flex: 1 }}
                  value={uaPortsInput}
                  onChange={(e) => setUaPortsInput(e.target.value)}
                  disabled={loading}
                />
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={loading}
                >
                  {loading ? (
                    <Loader2 size={15} className="spin" aria-hidden="true" />
                  ) : (
                    <Play size={15} aria-hidden="true" />
                  )}
                  <span>{loading ? 'Diagnosticando…' : 'Executar diagnóstico'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </form>

      {errorMsg && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {result && (
        <>
          {/* Summary Metrics */}
          <div className="diag-summary-strip" aria-label="Resumo do diagnóstico DCOM">
            <div className="diag-metric">
              <span className="diag-metric-label">Plataforma &amp; DCOM</span>
              <span className="diag-metric-value">{result.os}</span>
              <span className="diag-metric-sub">
                {result.dcomSupported
                  ? 'Suporte DCOM nativo habilitado'
                  : 'DCOM indisponível fora do Windows'}
              </span>
            </div>

            <div className="diag-metric">
              <span className="diag-metric-label">Reg-Free COM</span>
              <span className="diag-metric-value">{result.regFreeComStatus}</span>
              <span className="diag-metric-sub">
                Proxy/Stub portáteis em <span className="mono">com/</span>
              </span>
            </div>

            <div className="diag-metric">
              <span className="diag-metric-label">Serviço OPCEnum</span>
              <span className="diag-metric-value">{result.opcEnumServiceStatus}</span>
              <span className="diag-metric-sub">
                Enumeração de servidores OPC DA / A&amp;E
              </span>
            </div>

            <div className="diag-metric">
              <span className="diag-metric-label">Política KB5004442</span>
              <span className="diag-metric-value">{result.kb5004442Level}</span>
              <span className="diag-metric-sub">
                DCOM Packet Integrity (Windows Update)
              </span>
            </div>
          </div>

          {/* TCP Checks + COM DLLs */}
          <div className="diag-two-col">
            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <Network size={15} aria-hidden="true" />
                  <span>
                    Testes de Conectividade TCP
                    {result.targetHost ? ` (${result.targetHost})` : ''}
                  </span>
                </h2>
                <span className="badge badge--neutral">
                  {result.tcpChecks.length} portas
                </span>
              </div>
              <div className="panel-body panel-body--flush">
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Porta</th>
                        <th scope="col">Serviço</th>
                        <th scope="col">Status</th>
                        <th scope="col">Latência</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.tcpChecks.length === 0 ? (
                        <tr>
                          <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-tertiary)' }}>
                            Informe um IP/hostname alvo acima para testar porta 135 (RPC/DCOM) e portas OPC UA.
                          </td>
                        </tr>
                      ) : (
                        result.tcpChecks.map((check) => (
                          <tr key={`${check.port}-${check.service}`}>
                            <td className="mono">:{check.port}</td>
                            <td>
                              <div>{check.service}</div>
                              {check.error && (
                                <div className="field-hint">{check.error}</div>
                              )}
                            </td>
                            <td>
                              <span
                                className={`badge ${
                                  check.reachable ? 'badge--ok' : 'badge--danger'
                                }`}
                              >
                                <span
                                  className={`led ${
                                    check.reachable ? 'led--ok' : 'led--danger'
                                  }`}
                                  aria-hidden="true"
                                />
                                <span>
                                  {check.reachable ? 'Acessível' : 'Inacessível'}
                                </span>
                              </span>
                            </td>
                            <td className="mono">
                              {check.latencyMs !== null ? `${check.latencyMs} ms` : '—'}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <h2 className="panel-title">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>DLLs Reg-Free COM (com/ vs Windows)</span>
                </h2>
                <span className="badge badge--neutral">
                  {result.comDlls.length} DLLs
                </span>
              </div>
              <div className="panel-body panel-body--flush">
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">DLL</th>
                        <th scope="col">com/ Portátil</th>
                        <th scope="col">Windows System</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.comDlls.length === 0 ? (
                        <tr>
                          <td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-tertiary)' }}>
                            Nenhuma DLL COM verificada nesta plataforma.
                          </td>
                        </tr>
                      ) : (
                        result.comDlls.map((dll) => {
                          const ok = dll.inPortableCom || dll.inSystem;
                          return (
                            <tr key={dll.name}>
                              <td className="mono">{dll.name}</td>
                              <td>
                                <span
                                  className={`badge ${
                                    dll.inPortableCom ? 'badge--ok' : 'badge--neutral'
                                  }`}
                                >
                                  {dll.inPortableCom ? 'Presente' : 'Ausente'}
                                </span>
                              </td>
                              <td>
                                <span
                                  className={`badge ${
                                    dll.inSystem ? 'badge--ok' : 'badge--neutral'
                                  }`}
                                >
                                  {dll.inSystem ? 'Registrada' : 'Ausente'}
                                </span>
                              </td>
                              <td>
                                <span
                                  className={`badge ${
                                    ok ? 'badge--ok' : 'badge--warn'
                                  }`}
                                >
                                  {dll.status}
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {(result.workerExecutablePath || result.portableComDirectory) && (
                  <div className="kv-list" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                    {result.workerExecutablePath && (
                      <div className="kv-row">
                        <span className="kv-key">Worker Classic</span>
                        <span className="kv-val mono">{result.workerExecutablePath}</span>
                      </div>
                    )}
                    {result.portableComDirectory && (
                      <div className="kv-row">
                        <span className="kv-key">Diretório com/</span>
                        <span className="kv-val mono">{result.portableComDirectory}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Step-by-step Guided Checklist */}
          <div className="panel">
            <div className="panel-header">
              <h2 className="panel-title">
                <ClipboardCheck size={15} aria-hidden="true" />
                <span>Checklist Guiado DCOM (Cliente &amp; Servidor Remoto)</span>
              </h2>
              <span className="badge badge--neutral">
                {result.checklist.length} passos
              </span>
            </div>
            <div className="panel-body">
              {result.checklist.length === 0 ? (
                <div className="empty-state">
                  <p className="empty-state-desc">
                    Nenhum item de checklist retornado para este ambiente.
                  </p>
                </div>
              ) : (
                <div className="checklist-list">
                  {result.checklist.map((item, index) => (
                    <article key={item.id} className="checklist-item">
                      <div className="checklist-item-head">
                        <h3 className="checklist-item-title">
                          <span className="mono" style={{ marginRight: 8, color: 'var(--accent-text)' }}>
                            {String(index + 1).padStart(2, '0')}.
                          </span>
                          {item.title}
                        </h3>
                        <span className="badge badge--accent">{item.scope}</span>
                      </div>
                      <p className="checklist-item-desc">{item.description}</p>
                      {item.command && (
                        <div className="path-box">
                          <span>{item.command}</span>
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => void handleCopyCommand(item.id, item.command!)}
                            aria-label={`Copiar comando do passo ${item.title}`}
                          >
                            {copiedCmdId === item.id ? (
                              <Check size={13} aria-hidden="true" />
                            ) : (
                              <Copy size={13} aria-hidden="true" />
                            )}
                            <span>{copiedCmdId === item.id ? 'Copiado' : 'Copiar'}</span>
                          </button>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Generated PowerShell Script */}
          <div className="panel">
            <div className="panel-header" style={{ flexWrap: 'wrap' }}>
              <h2 className="panel-title">
                <FileCode2 size={15} aria-hidden="true" />
                <span>Script PowerShell Sugerido (Firewall &amp; DCOM)</span>
              </h2>
              <div className="toolbar-inline">
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={!result.generatedFirewallScript}
                  onClick={() => void handleCopyScript()}
                >
                  {copiedScript ? (
                    <Check size={13} aria-hidden="true" />
                  ) : (
                    <Copy size={13} aria-hidden="true" />
                  )}
                  <span>{copiedScript ? 'Script copiado' : 'Copiar script'}</span>
                </button>
                <button
                  type="button"
                  className="btn btn--sm"
                  disabled={!result.generatedFirewallScript}
                  onClick={handleDownloadScript}
                >
                  <Download size={13} aria-hidden="true" />
                  <span>Baixar .ps1</span>
                </button>
              </div>
            </div>
            <pre className="script-viewer" data-testid="dcom-firewall-script">
              <code>
                {result.generatedFirewallScript ||
                  '# Nenhum script PowerShell gerado para esta plataforma.'}
              </code>
            </pre>
          </div>
        </>
      )}
    </section>
  );
}
