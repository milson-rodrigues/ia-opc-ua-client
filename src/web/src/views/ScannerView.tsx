import {
  useMemo,
  useState,
  type Dispatch,
  type FormEvent,
  type SetStateAction,
} from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plug,
  Plus,
  Radar,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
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
  parsePortList,
} from '../utils/formatters';
import { formatSecurityMode, PROTOCOL_META } from '../utils/protocolMeta';
import { mergeUaPorts, parseScanTarget } from '../utils/scanTarget';

export type ScannerProtocolFilter = 'all' | ProtocolKey;

export interface ScannerPersistedState {
  targetHost: string;
  selectedProtocols: Record<ProtocolKey, boolean>;
  uaPortsInput: string;
  scanResult: IpScanResponse | null;
  scanError: string | null;
  protocolFilter: ScannerProtocolFilter;
}

interface ScannerViewProps {
  systemInfo: SystemInfo;
  state: ScannerPersistedState;
  onStateChange: Dispatch<SetStateAction<ScannerPersistedState>>;
  onRequestConnect: (
    server: DiscoveredServer | null,
    credentials: ConnectionCredentials | null,
  ) => void;
  onScanCompleted?: (protocols: ProtocolKey[]) => void;
}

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
  state,
  onStateChange,
  onRequestConnect,
  onScanCompleted,
}: ScannerViewProps) {
  const {
    targetHost,
    selectedProtocols,
    uaPortsInput,
    scanResult,
    scanError,
    protocolFilter,
  } = state;

  // Collapsible advanced options (Ports & transient in-memory credentials) — closed by default
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [username, setUsername] = useState('');
  const [domain, setDomain] = useState('');
  const [password, setPassword] = useState('');
  const [revealPassword, setRevealPassword] = useState(false);

  const [hostError, setHostError] = useState<string | null>(null);
  const [protocolError, setProtocolError] = useState<string | null>(null);
  const [portsError, setPortsError] = useState<string | null>(null);

  const [scanning, setScanning] = useState(false);

  const setTargetHost = (value: string) =>
    onStateChange((prev) => ({ ...prev, targetHost: value }));

  const setUaPortsInput = (value: string) =>
    onStateChange((prev) => ({ ...prev, uaPortsInput: value }));

  const setProtocolFilter = (value: ScannerProtocolFilter) =>
    onStateChange((prev) => ({ ...prev, protocolFilter: value }));

  const parsedTarget = useMemo(() => parseScanTarget(targetHost), [targetHost]);
  const parsedPorts = useMemo(() => parsePortList(uaPortsInput), [uaPortsInput]);

  const effectiveUaPorts = useMemo(
    () =>
      mergeUaPorts(
        parsedTarget.valid ? parsedTarget.port : null,
        parsedPorts.ports,
      ),
    [parsedTarget, parsedPorts.ports],
  );

  const liveUnsupportedSchemeError =
    targetHost.trim().length > 0 &&
    !parsedTarget.valid &&
    parsedTarget.isUnsupportedScheme
      ? parsedTarget.error
      : null;

  const displayedHostError = hostError ?? liveUnsupportedSchemeError;

  const targetDetectionHint = useMemo(() => {
    if (!parsedTarget.valid) return null;
    if (parsedTarget.port !== null && parsedTarget.path) {
      return `Detectado host ${parsedTarget.host} · porta OPC UA ${parsedTarget.port} incluída no scan · path ${parsedTarget.path}`;
    }
    if (parsedTarget.port !== null) {
      return `Detectado host ${parsedTarget.host} · porta OPC UA ${parsedTarget.port} incluída no scan`;
    }
    if (parsedTarget.hasOpcTcpScheme && parsedTarget.path) {
      return `Detectado host ${parsedTarget.host} · path ${parsedTarget.path} incluído no scan`;
    }
    if (parsedTarget.hasOpcTcpScheme) {
      return `Detectado host ${parsedTarget.host} via opc.tcp://`;
    }
    return null;
  }, [parsedTarget]);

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
    onStateChange((prev) => ({
      ...prev,
      selectedProtocols: {
        ...prev.selectedProtocols,
        [key]: !prev.selectedProtocols[key],
      },
    }));
    setProtocolError(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    let hasError = false;
    if (!parsedTarget.valid) {
      setHostError(
        parsedTarget.error ??
          'Informe um endereço IP ou hostname válido (ex.: 192.168.10.25, host:48450 ou opc.tcp://plc-host-01:48450).',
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
        setShowAdvanced(true);
        hasError = true;
      } else if (effectiveUaPorts.length === 0) {
        setPortsError('Informe ao menos uma porta TCP para descoberta OPC UA.');
        setShowAdvanced(true);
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
    onStateChange((prev) => ({
      ...prev,
      scanError: null,
      protocolFilter: 'all',
    }));

    try {
      const response = await runIpScan({
        host: parsedTarget.requestHost,
        protocols: activeProtocols,
        uaPorts: selectedProtocols.opcUa ? effectiveUaPorts : [],
        timeoutMs: 5000,
        credentials: currentCredentials ?? undefined,
      });
      onStateChange((prev) => ({
        ...prev,
        scanResult: response,
        scanError: null,
      }));
      onScanCompleted?.(activeProtocols);
    } catch (error) {
      const errMsg =
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha inesperada ao executar descoberta no Hub local.';
      onStateChange((prev) => ({
        ...prev,
        scanError: errMsg,
      }));
      onScanCompleted?.(activeProtocols);
    } finally {
      setScanning(false);
    }
  };

  const handleReset = () => {
    onStateChange({
      targetHost: '',
      selectedProtocols: {
        opcUa: systemInfo.protocols.opcUa.supported,
        opcDa: systemInfo.protocols.opcDa.supported,
        opcAe: systemInfo.protocols.opcAe.supported,
      },
      uaPortsInput: DEFAULT_OPC_UA_PORTS,
      scanResult: null,
      scanError: null,
      protocolFilter: 'all',
    });
    setUsername('');
    setDomain('');
    setPassword('');
    setHostError(null);
    setProtocolError(null);
    setPortsError(null);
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

  const protocolItems: { key: ProtocolKey; label: string }[] = [
    { key: 'opcUa', label: 'OPC UA' },
    { key: 'opcDa', label: 'OPC DA' },
    { key: 'opcAe', label: 'OPC A&E' },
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
        <h1 id="scanner-heading" className="view-title">
          Scanner de IP
        </h1>
        <div className="view-actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={handleReset}
            disabled={scanning}
          >
            <RotateCcw size={13} aria-hidden="true" />
            <span>Limpar</span>
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => onRequestConnect(null, currentCredentials)}
          >
            <Plus size={14} aria-hidden="true" />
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
        <div className="panel-body">
          <div className="scanner-top-row">
            <div className="scanner-input-wrap">
              <label htmlFor="scan-target-host" className="sr-only">
                IP ou Hostname alvo
              </label>
              <input
                id="scan-target-host"
                name="targetHost"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className={`input input--mono ${displayedHostError ? 'input--error' : ''}`}
                placeholder="IP, Host, host:porta ou opc.tcp://plc-host-01:48450"
                value={targetHost}
                onChange={(event) => {
                  setTargetHost(event.target.value);
                  if (hostError) setHostError(null);
                }}
                disabled={scanning}
                aria-invalid={Boolean(displayedHostError)}
                aria-describedby={
                  displayedHostError
                    ? 'scan-target-error'
                    : targetDetectionHint
                      ? 'scan-target-detected'
                      : undefined
                }
              />
              {targetDetectionHint && !displayedHostError && (
                <div
                  id="scan-target-detected"
                  className="field-detected-hint mono"
                  role="status"
                >
                  {targetDetectionHint}
                </div>
              )}
              {displayedHostError && (
                <div id="scan-target-error" className="field-error" role="alert">
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{displayedHostError}</span>
                </div>
              )}
            </div>

            <button
              type="submit"
              className="btn btn--primary"
              style={{ minHeight: 40 }}
              disabled={scanning}
            >
              {scanning ? (
                <Loader2 size={15} className="spin" aria-hidden="true" />
              ) : (
                <Radar size={15} aria-hidden="true" />
              )}
              <span>{scanning ? 'Escaneando…' : 'Iniciar Scan'}</span>
            </button>
          </div>

          <div className="scanner-protocol-strip">
            <div
              className="protocol-inline-group"
              role="group"
              aria-label="Seleção de protocolos"
            >
              {protocolItems.map(({ key, label }) => {
                const support = systemInfo.protocols[key];
                const isDisabled = !support.supported || scanning;
                const isChecked = selectedProtocols[key] && support.supported;

                return (
                  <label
                    key={key}
                    htmlFor={`scanner-proto-${key}`}
                    className={`protocol-inline-pill ${
                      !support.supported
                        ? 'protocol-inline-pill--disabled'
                        : isChecked
                          ? 'protocol-inline-pill--selected'
                          : ''
                    }`}
                    title={
                      !support.supported
                        ? support.reason ?? `${label} indisponível neste SO.`
                        : PROTOCOL_META[key].shortLegend
                    }
                  >
                    <input
                      id={`scanner-proto-${key}`}
                      type="checkbox"
                      checked={isChecked}
                      disabled={isDisabled}
                      onChange={() => toggleProtocol(key)}
                    />
                    <span
                      className={`led ${support.supported ? 'led--ok' : 'led--muted'}`}
                      aria-hidden="true"
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
            </div>

            <button
              type="button"
              className={`btn btn--sm ${showAdvanced ? 'btn--accent-ghost' : ''}`}
              onClick={() => setShowAdvanced((prev) => !prev)}
              aria-expanded={showAdvanced}
              aria-controls="scanner-advanced-panel"
            >
              <SlidersHorizontal size={13} aria-hidden="true" />
              <span>Opções avançadas (Portas / Credenciais)</span>
              {showAdvanced ? (
                <ChevronUp size={14} aria-hidden="true" />
              ) : (
                <ChevronDown size={14} aria-hidden="true" />
              )}
            </button>
          </div>

          {protocolError && (
            <div className="field-error" style={{ marginTop: 8 }} role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              <span>{protocolError}</span>
            </div>
          )}

          {showAdvanced && (
            <div id="scanner-advanced-panel" className="advanced-drawer">
              <div className="form-grid">
                <div className="field col-12">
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
                    aria-describedby={portsError ? 'scan-ports-error' : undefined}
                  />
                  {portsError && (
                    <div id="scan-ports-error" className="field-error" role="alert">
                      <AlertCircle size={14} aria-hidden="true" />
                      <span>{portsError}</span>
                    </div>
                  )}
                </div>

                <div className="field col-4">
                  <label htmlFor="cred-username" className="field-label">
                    Usuário (opcional)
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
                    Domínio / Workgroup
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

              <div className="notice-banner notice-banner--info">
                <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                <span>
                  Credenciais usadas apenas em memória (OPC UA ou DCOM via{' '}
                  <span className="mono">LOGON_NETCREDENTIALS_ONLY</span>).{' '}
                  <strong>Nunca são gravadas em logs ou em disco.</strong>
                </span>
              </div>
            </div>
          )}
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
                      onClick={() => setShowAdvanced(true)}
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
            <h2 className="panel-title">Resultados do Scan</h2>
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
              ] as { id: ScannerProtocolFilter; label: string }[]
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
                  <th scope="col">Protocolo</th>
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
                            ? 'Verifique os diagnósticos acima ou use Conexão manual.'
                            : 'Informe o IP, hostname ou URL opc.tcp:// acima e clique em Iniciar Scan.'}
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
