import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Plug,
  Plus,
  Radar,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { HubApiError, runIpScan } from '../api/hubClient';
import type {
  ConnectionCredentials,
  DiscoveredServer,
  IpScanResponse,
  ProtocolKey,
  ProtocolScanResult,
  SystemInfo,
} from '../types/hub';
import {
  DEFAULT_OPC_UA_PORTS,
  formatLocalTimestamp,
  isLikelyHostOrIp,
  parsePortList,
} from '../utils/formatters';
import { formatSecurityMode, PROTOCOL_META } from '../utils/protocolMeta';

interface ScannerViewProps {
  systemInfo: SystemInfo;
  onRequestConnect: (
    server: DiscoveredServer | null,
    credentials: ConnectionCredentials | null,
  ) => void;
}

type ProtocolFilter = 'all' | ProtocolKey;

function isAccessDeniedDiagnostic(result: ProtocolScanResult): boolean {
  const haystack = `${result.errorCode ?? ''} ${result.diagnosticMessage ?? ''}`.toLowerCase();
  return (
    haystack.includes('access') ||
    haystack.includes('acesso') ||
    haystack.includes('denied') ||
    haystack.includes('negado') ||
    haystack.includes('0x80070005') ||
    haystack.includes('credencia')
  );
}

export function ScannerView({
  systemInfo,
  onRequestConnect,
}: ScannerViewProps) {
  const [targetHost, setTargetHost] = useState('');
  const [selectedProtocols, setSelectedProtocols] = useState<
    Record<ProtocolKey, boolean>
  >({
    opcUa: systemInfo.protocols.opcUa.supported,
    opcDa: systemInfo.protocols.opcDa.supported,
    opcAe: systemInfo.protocols.opcAe.supported,
  });
  const [uaPortsInput, setUaPortsInput] = useState(DEFAULT_OPC_UA_PORTS);

  // Optional transient credentials (in-memory only, never logged or persisted)
  const [showCredentials, setShowCredentials] = useState(false);
  const [username, setUsername] = useState('');
  const [domain, setDomain] = useState('');
  const [password, setPassword] = useState('');
  const [revealPassword, setRevealPassword] = useState(false);

  const [hostError, setHostError] = useState<string | null>(null);
  const [protocolError, setProtocolError] = useState<string | null>(null);
  const [portsError, setPortsError] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<IpScanResponse | null>(null);
  const [protocolFilter, setProtocolFilter] = useState<ProtocolFilter>('all');

  // Keep selections aligned if systemInfo changes on refresh
  useEffect(() => {
    setSelectedProtocols((prev) => ({
      opcUa: systemInfo.protocols.opcUa.supported ? prev.opcUa : false,
      opcDa: systemInfo.protocols.opcDa.supported ? prev.opcDa : false,
      opcAe: systemInfo.protocols.opcAe.supported ? prev.opcAe : false,
    }));
  }, [
    systemInfo.protocols.opcUa.supported,
    systemInfo.protocols.opcDa.supported,
    systemInfo.protocols.opcAe.supported,
  ]);

  const parsedPorts = useMemo(() => parsePortList(uaPortsInput), [uaPortsInput]);

  const currentCredentials = useMemo<ConnectionCredentials | null>(() => {
    const trimmedUser = username.trim();
    const trimmedDomain = domain.trim();
    if (!trimmedUser && !password && !trimmedDomain) {
      return null;
    }
    return {
      username: trimmedUser || undefined,
      password: password || undefined,
      domain: trimmedDomain || undefined,
    };
  }, [username, domain, password]);

  const toggleProtocol = (key: ProtocolKey) => {
    if (!systemInfo.protocols[key].supported) return;
    setSelectedProtocols((prev) => ({ ...prev, [key]: !prev[key] }));
    setProtocolError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    let hasError = false;
    const trimmedTarget = targetHost.trim();
    if (!isLikelyHostOrIp(trimmedTarget)) {
      setHostError(
        'Informe um endereço IP ou hostname válido (ex.: 192.168.10.25 ou plc-linha01.local).',
      );
      hasError = true;
    } else {
      setHostError(null);
    }

    const activeProtocols = (['opcUa', 'opcDa', 'opcAe'] as ProtocolKey[]).filter(
      (key) => selectedProtocols[key] && systemInfo.protocols[key].supported,
    );

    if (activeProtocols.length === 0) {
      setProtocolError('Selecione ao menos um protocolo disponível para escanear.');
      hasError = true;
    } else {
      setProtocolError(null);
    }

    if (selectedProtocols.opcUa) {
      if (parsedPorts.invalidTokens.length > 0) {
        setPortsError(
          `Portas inválidas: ${parsedPorts.invalidTokens.join(', ')}. Use inteiros entre 1 e 65535.`,
        );
        hasError = true;
      } else if (parsedPorts.ports.length === 0) {
        setPortsError('Informe ao menos uma porta TCP para descoberta OPC UA.');
        hasError = true;
      } else {
        setPortsError(null);
      }
    } else {
      setPortsError(null);
    }

    if (hasError) {
      return;
    }

    setScanning(true);
    setScanError(null);
    setProtocolFilter('all');

    try {
      const response = await runIpScan({
        host: trimmedTarget,
        protocols: activeProtocols,
        uaPorts: selectedProtocols.opcUa ? parsedPorts.ports : [],
        timeoutMs: 5000,
        credentials: currentCredentials ?? undefined,
      });
      setScanResult(response);
    } catch (error) {
      if (error instanceof HubApiError) {
        setScanError(error.detail ?? error.message);
      } else {
        setScanError('Falha inesperada ao executar descoberta no Hub local.');
      }
    } finally {
      setScanning(false);
    }
  };

  const handleReset = () => {
    setTargetHost('');
    setSelectedProtocols({
      opcUa: systemInfo.protocols.opcUa.supported,
      opcDa: systemInfo.protocols.opcDa.supported,
      opcAe: systemInfo.protocols.opcAe.supported,
    });
    setUaPortsInput(DEFAULT_OPC_UA_PORTS);
    setUsername('');
    setDomain('');
    setPassword('');
    setHostError(null);
    setProtocolError(null);
    setPortsError(null);
    setScanError(null);
    setScanResult(null);
    setProtocolFilter('all');
  };

  const servers = scanResult?.servers ?? [];

  const countsByProtocol = useMemo(() => {
    const counts: Record<ProtocolKey, number> = { opcUa: 0, opcDa: 0, opcAe: 0 };
    for (const srv of servers) {
      counts[srv.protocol] = (counts[srv.protocol] ?? 0) + 1;
    }
    return counts;
  }, [servers]);

  const filteredServers = useMemo(() => {
    if (protocolFilter === 'all') return servers;
    return servers.filter((srv) => srv.protocol === protocolFilter);
  }, [servers, protocolFilter]);

  const protocolCards: {
    key: ProtocolKey;
    label: string;
    transport: string;
  }[] = [
    {
      key: 'opcUa',
      label: 'OPC UA',
      transport: PROTOCOL_META.opcUa.shortLegend,
    },
    {
      key: 'opcDa',
      label: 'OPC DA',
      transport: PROTOCOL_META.opcDa.shortLegend,
    },
    {
      key: 'opcAe',
      label: 'OPC A&E',
      transport: PROTOCOL_META.opcAe.shortLegend,
    },
  ];

  const getStatusBadgeClass = (status: ProtocolScanResult['status']) => {
    switch (status) {
      case 'ok':
        return 'badge badge--ok';
      case 'partial':
        return 'badge badge--warn';
      case 'error':
        return 'badge badge--danger';
      case 'unsupported':
      default:
        return 'badge badge--neutral';
    }
  };

  const getStatusLabel = (status: ProtocolScanResult['status']) => {
    switch (status) {
      case 'ok':
        return 'OK';
      case 'partial':
        return 'Parcial';
      case 'error':
        return 'Erro';
      case 'unsupported':
        return 'Não suportado';
    }
  };

  return (
    <section aria-labelledby="scanner-heading">
      <div className="view-header">
        <div>
          <h1 id="scanner-heading" className="view-title">
            Scanner Unificado por IP
          </h1>
          <p className="view-subtitle">
            Descubra servidores OPC UA, OPC DA e OPC A&amp;E em um host ou IP alvo
            a partir de uma única consulta consolidada e conecte-se diretamente.
          </p>
        </div>
        <div className="view-actions">
          <button
            type="button"
            className="btn"
            onClick={() => onRequestConnect(null, currentCredentials)}
          >
            <Plus size={15} aria-hidden="true" />
            <span>Conexão manual</span>
          </button>
        </div>
      </div>

      <form
        className="panel"
        onSubmit={(e) => void handleSubmit(e)}
        noValidate
        aria-label="Configuração do Scanner de IP"
      >
        <div className="panel-header">
          <h2 className="panel-title">
            <Radar size={15} aria-hidden="true" />
            <span>Parâmetros de Descoberta</span>
          </h2>
          <button
            type="button"
            className="btn btn--sm"
            onClick={handleReset}
            disabled={scanning}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Limpar</span>
          </button>
        </div>

        <div className="panel-body">
          <div className="form-grid">
            <div className="field col-6">
              <label htmlFor="scan-target-host" className="field-label">
                <span>IP ou Hostname alvo</span>
                <span className="field-hint">IPv4, IPv6 ou FQDN</span>
              </label>
              <input
                id="scan-target-host"
                name="targetHost"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className={`input input--mono ${hostError ? 'input--error' : ''}`}
                placeholder="Ex.: 192.168.10.50 ou scada-srv01.planta.local"
                value={targetHost}
                onChange={(event) => {
                  setTargetHost(event.target.value);
                  if (hostError) setHostError(null);
                }}
                disabled={scanning}
                aria-invalid={Boolean(hostError)}
                aria-describedby={hostError ? 'scan-target-error' : undefined}
              />
              {hostError && (
                <div id="scan-target-error" className="field-error" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{hostError}</span>
                </div>
              )}
            </div>

            <div className="field col-6">
              <div className="field-label">
                <label htmlFor="scan-ua-ports">Portas OPC UA</label>
                <button
                  type="button"
                  className="btn btn--sm"
                  style={{ minHeight: 24, padding: '0 8px', fontSize: 11 }}
                  onClick={() => {
                    setUaPortsInput(DEFAULT_OPC_UA_PORTS);
                    setPortsError(null);
                  }}
                  disabled={scanning}
                >
                  Restaurar padrão
                </button>
              </div>
              <input
                id="scan-ua-ports"
                name="uaPorts"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className={`input input--mono ${portsError ? 'input--error' : ''}`}
                value={uaPortsInput}
                onChange={(event) => {
                  setUaPortsInput(event.target.value);
                  if (portsError) setPortsError(null);
                }}
                disabled={!selectedProtocols.opcUa || scanning}
                aria-invalid={Boolean(portsError)}
                aria-describedby={portsError ? 'scan-ports-error' : 'scan-ports-hint'}
              />
              <div id="scan-ports-hint" className="port-chip-list" aria-label="Portas configuradas">
                {parsedPorts.ports.map((port) => (
                  <span key={port} className="port-chip">
                    :{port}
                  </span>
                ))}
              </div>
              {portsError && (
                <div id="scan-ports-error" className="field-error" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{portsError}</span>
                </div>
              )}
            </div>

            <div className="field col-12">
              <span className="field-label">Protocolos a consultar</span>
              <div className="protocol-toggle-grid" role="group" aria-label="Seleção de protocolos">
                {protocolCards.map(({ key, label, transport }) => {
                  const support = systemInfo.protocols[key];
                  const isDisabled = !support.supported || scanning;
                  const isChecked = selectedProtocols[key] && support.supported;
                  const reasonId = `scanner-proto-reason-${key}`;

                  return (
                    <label
                      key={key}
                      htmlFor={`scanner-proto-${key}`}
                      className={`protocol-check-card ${
                        !support.supported
                          ? 'protocol-check-card--disabled'
                          : isChecked
                            ? 'protocol-check-card--selected'
                            : ''
                      }`}
                      title={
                        !support.supported
                          ? support.reason ?? `${label} indisponível neste sistema operacional.`
                          : transport
                      }
                    >
                      <input
                        id={`scanner-proto-${key}`}
                        type="checkbox"
                        checked={isChecked}
                        disabled={isDisabled}
                        onChange={() => toggleProtocol(key)}
                        aria-describedby={reasonId}
                      />
                      <div>
                        <div className="protocol-check-title">
                          <span
                            className={`led ${support.supported ? 'led--ok' : 'led--muted'}`}
                            aria-hidden="true"
                          />
                          <span>{label}</span>
                        </div>
                        <div id={reasonId} className="protocol-check-meta">
                          {!support.supported
                            ? support.reason ?? 'Indisponível nesta plataforma.'
                            : transport}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
              {protocolError && (
                <div className="field-error" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{protocolError}</span>
                </div>
              )}
            </div>

            <div className="col-12">
              <div className="credentials-box">
                <button
                  type="button"
                  className="credentials-toggle"
                  onClick={() => setShowCredentials((prev) => !prev)}
                  aria-expanded={showCredentials}
                  aria-controls="scanner-credentials-panel"
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <Lock size={15} aria-hidden="true" />
                    <span>
                      Credenciais opcionais para este scan / conexão (sem reiniciar o programa)
                    </span>
                  </span>
                  {showCredentials ? (
                    <ChevronUp size={16} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={16} aria-hidden="true" />
                  )}
                </button>

                {showCredentials && (
                  <div id="scanner-credentials-panel" className="credentials-content">
                    <div className="notice-banner notice-banner--info">
                      <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                      <span>
                        As credenciais informadas aqui são usadas apenas em memória
                        para autenticar o tráfego remoto (OPC UA ou DCOM via{' '}
                        <span className="mono">LOGON_NETCREDENTIALS_ONLY</span>) sem
                        trocar o usuário do sistema operacional.{' '}
                        <strong>Nunca são gravadas em logs ou em disco.</strong>
                      </span>
                    </div>

                    <div className="form-grid">
                      <div className="field col-4">
                        <label htmlFor="cred-username" className="field-label">
                          Usuário
                        </label>
                        <input
                          id="cred-username"
                          name="username"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          className="input"
                          placeholder="Ex.: opc_operator"
                          value={username}
                          onChange={(event) => setUsername(event.target.value)}
                          disabled={scanning}
                        />
                      </div>

                      <div className="field col-4">
                        <label htmlFor="cred-domain" className="field-label">
                          Domínio / Workgroup (opcional)
                        </label>
                        <input
                          id="cred-domain"
                          name="domain"
                          type="text"
                          autoComplete="off"
                          spellCheck={false}
                          className="input input--mono"
                          placeholder="Ex.: PLANTA01 ou ."
                          value={domain}
                          onChange={(event) => setDomain(event.target.value)}
                          disabled={scanning}
                        />
                      </div>

                      <div className="field col-4">
                        <label htmlFor="cred-password" className="field-label">
                          Senha
                        </label>
                        <div className="input-with-action">
                          <input
                            id="cred-password"
                            name="password"
                            type={revealPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            className="input"
                            placeholder="Senha da conta remota"
                            value={password}
                            onChange={(event) => setPassword(event.target.value)}
                            disabled={scanning}
                          />
                          <button
                            type="button"
                            className="input-action-btn"
                            onClick={() => setRevealPassword((prev) => !prev)}
                            aria-label={revealPassword ? 'Ocultar senha' : 'Mostrar senha'}
                          >
                            {revealPassword ? (
                              <EyeOff size={15} aria-hidden="true" />
                            ) : (
                              <Eye size={15} aria-hidden="true" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="col-12" style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="submit"
                className="btn btn--primary"
                disabled={scanning}
              >
                {scanning ? (
                  <Loader2 size={15} className="spin" aria-hidden="true" />
                ) : (
                  <Radar size={15} aria-hidden="true" />
                )}
                <span>{scanning ? 'Escaneando host…' : 'Iniciar Scan'}</span>
              </button>
            </div>
          </div>
        </div>
      </form>

      {scanError && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <div>
            <strong>Falha no scan:</strong> {scanError}
          </div>
        </div>
      )}

      {scanResult && scanResult.protocolResults.length > 0 && (
        <div className="scan-summary-strip" aria-label="Resumo por protocolo">
          {scanResult.protocolResults.map((res) => {
            const meta = PROTOCOL_META[res.protocol];
            const count = countsByProtocol[res.protocol] ?? 0;
            const accessDenied = isAccessDeniedDiagnostic(res);

            return (
              <div key={res.protocol} className="scan-summary-card">
                <div className="scan-summary-head">
                  <span className={meta.badgeClass}>{meta.label}</span>
                  <span className={getStatusBadgeClass(res.status)}>
                    {getStatusLabel(res.status)} · {res.durationMs} ms
                  </span>
                </div>
                <div className="scan-summary-count">
                  {count} {count === 1 ? 'servidor' : 'servidores'}
                </div>
                <div className="scan-summary-diag">
                  {res.diagnosticMessage
                    ? res.diagnosticMessage
                    : res.status === 'ok'
                      ? `${meta.shortLegend}.`
                      : `Sem servidores ${meta.label} detectados neste host.`}
                </div>
                {accessDenied && (
                  <div>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => setShowCredentials(true)}
                    >
                      <KeyRound size={13} aria-hidden="true" />
                      <span>Informar usuário e senha</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="panel" aria-live="polite">
        <div className="panel-header" style={{ flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 className="panel-title">Resultados Consolidados do Scan</h2>
            {scanResult && (
              <span className="field-hint mono">
                {scanResult.host} · {scanResult.durationMs} ms ·{' '}
                {formatLocalTimestamp(scanResult.scannedAtUtc)}
              </span>
            )}
          </div>

          <div className="filter-pills" role="group" aria-label="Filtrar resultados por protocolo">
            {(
              [
                { id: 'all', label: `Todos (${servers.length})` },
                { id: 'opcUa', label: `OPC UA (${countsByProtocol.opcUa})` },
                { id: 'opcDa', label: `OPC DA (${countsByProtocol.opcDa})` },
                { id: 'opcAe', label: `OPC A&E (${countsByProtocol.opcAe})` },
              ] as { id: ProtocolFilter; label: string }[]
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                className={`filter-pill ${
                  protocolFilter === f.id ? 'filter-pill--active' : ''
                }`}
                aria-pressed={protocolFilter === f.id}
                onClick={() => setProtocolFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="panel-body panel-body--flush">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Protocolo &amp; Função</th>
                  <th scope="col">Servidor &amp; Descrição</th>
                  <th scope="col">Endpoint / ProgID</th>
                  <th scope="col">Segurança / Especificações</th>
                  <th scope="col">Ação</th>
                </tr>
              </thead>
              <tbody>
                {filteredServers.length === 0 ? (
                  <tr>
                    <td colSpan={5} style={{ padding: 0, borderBottom: 0 }}>
                      <div className="empty-state">
                        <span className="empty-state-icon" aria-hidden="true">
                          <Radar size={20} />
                        </span>
                        <h3 className="empty-state-title">
                          {scanResult
                            ? 'Nenhum servidor encontrado para o filtro selecionado'
                            : 'Nenhum servidor descoberto ainda'}
                        </h3>
                        <p className="empty-state-desc">
                          {scanResult
                            ? 'Verifique os diagnósticos por protocolo acima, informe credenciais DCOM se o OPCEnum recusar acesso ou tente Conexão manual.'
                            : 'Informe o IP ou hostname acima e selecione os protocolos para mapear endpoints OPC UA e servidores Classic registrados no host.'}
                        </p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredServers.map((srv) => {
                    const meta = PROTOCOL_META[srv.protocol];
                    const uniqueModes = Array.from(
                      new Set(
                        (srv.endpoints ?? []).map(
                          (ep) =>
                            `${formatSecurityMode(ep.securityMode)}/${ep.securityPolicyName || 'None'}`,
                        ),
                      ),
                    );

                    return (
                      <tr key={srv.id}>
                        <td>
                          <div>
                            <span className={meta.badgeClass}>{meta.label}</span>
                          </div>
                          <div className="server-cell-legend">{meta.shortLegend}</div>
                        </td>
                        <td>
                          <div className="server-cell-title">
                            {srv.name || srv.endpointOrProgId}
                          </div>
                          {srv.description && (
                            <div className="server-cell-desc">{srv.description}</div>
                          )}
                          {srv.applicationUri && (
                            <div className="field-hint mono" style={{ marginTop: 2 }}>
                              {srv.applicationUri}
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                            {srv.endpointOrProgId}
                          </div>
                          {srv.clsid && (
                            <div className="field-hint mono" style={{ marginTop: 2 }}>
                              CLSID: {srv.clsid}
                            </div>
                          )}
                        </td>
                        <td>
                          {srv.protocol === 'opcUa' ? (
                            <div className="spec-chip-row">
                              {uniqueModes.length > 0 ? (
                                uniqueModes.slice(0, 3).map((modeStr) => (
                                  <span key={modeStr} className="spec-chip">
                                    {modeStr}
                                  </span>
                                ))
                              ) : (
                                <span className="spec-chip">Endpoint TCP</span>
                              )}
                              {uniqueModes.length > 3 && (
                                <span className="spec-chip">
                                  +{uniqueModes.length - 3} políticas
                                </span>
                              )}
                            </div>
                          ) : (
                            <div className="spec-chip-row">
                              {(srv.opcSpecifications ?? []).map((spec) => (
                                <span key={spec} className="spec-chip">
                                  {spec}
                                </span>
                              ))}
                              {srv.requiresCredentialsHint && (
                                <span className="badge badge--warn">
                                  Requer credenciais
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            onClick={() =>
                              onRequestConnect(srv, currentCredentials)
                            }
                          >
                            <Plug size={13} aria-hidden="true" />
                            <span>Conectar</span>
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
