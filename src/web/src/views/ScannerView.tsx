import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Lock,
  Radar,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import type { ProtocolKey, SystemInfo } from '../types/hub';
import {
  DEFAULT_OPC_UA_PORTS,
  isLikelyHostOrIp,
  parsePortList,
} from '../utils/formatters';

interface ScannerViewProps {
  systemInfo: SystemInfo;
}

interface PendingScanSummary {
  target: string;
  protocols: ProtocolKey[];
  uaPorts: number[];
  hasCredentials: boolean;
  submittedAtUtc: string;
}

export function ScannerView({ systemInfo }: ScannerViewProps) {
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
  const [lastAttempt, setLastAttempt] = useState<PendingScanSummary | null>(null);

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

  const toggleProtocol = (key: ProtocolKey) => {
    if (!systemInfo.protocols[key].supported) return;
    setSelectedProtocols((prev) => ({ ...prev, [key]: !prev[key] }));
    setProtocolError(null);
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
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

    setLastAttempt({
      target: trimmedTarget,
      protocols: activeProtocols,
      uaPorts: selectedProtocols.opcUa ? parsedPorts.ports : [],
      hasCredentials: Boolean(username.trim() || domain.trim() || password),
      submittedAtUtc: new Date().toISOString(),
    });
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
    setLastAttempt(null);
  };

  const protocolCards: {
    key: ProtocolKey;
    label: string;
    transport: string;
  }[] = [
    {
      key: 'opcUa',
      label: 'OPC UA',
      transport: 'FindServers / GetEndpoints via TCP',
    },
    {
      key: 'opcDa',
      label: 'OPC DA',
      transport: 'OPCEnum / COM-DCOM (Windows)',
    },
    {
      key: 'opcAe',
      label: 'OPC A&E',
      transport: 'OPCEnum / Eventos COM-DCOM (Windows)',
    },
  ];

  return (
    <section aria-labelledby="scanner-heading">
      <div className="view-header">
        <div>
          <h1 id="scanner-heading" className="view-title">
            Scanner Unificado por IP
          </h1>
          <p className="view-subtitle">
            Descubra servidores OPC UA, OPC DA e OPC A&amp;E em um host ou IP alvo
            a partir de uma única consulta consolidada.
          </p>
        </div>
        <div className="view-actions">
          <span className="badge badge--accent">UI Pronta · Motor Entregas 2/3</span>
        </div>
      </div>

      <form
        className="panel"
        onSubmit={handleSubmit}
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
                disabled={!selectedProtocols.opcUa}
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
                  const isDisabled = !support.supported;
                  const isChecked = selectedProtocols[key] && support.supported;
                  const reasonId = `scanner-proto-reason-${key}`;

                  return (
                    <label
                      key={key}
                      htmlFor={`scanner-proto-${key}`}
                      className={`protocol-check-card ${
                        isDisabled
                          ? 'protocol-check-card--disabled'
                          : isChecked
                            ? 'protocol-check-card--selected'
                            : ''
                      }`}
                      title={
                        isDisabled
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
                          {isDisabled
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
              <button type="submit" className="btn btn--primary">
                <Radar size={15} aria-hidden="true" />
                <span>Iniciar Scan</span>
              </button>
            </div>
          </div>
        </div>
      </form>

      <div className="panel" aria-live="polite">
        <div className="panel-header">
          <h2 className="panel-title">Resultados Consolidados do Scan</h2>
          <span className="badge badge--neutral">0 endpoints</span>
        </div>

        <div className="panel-body panel-body--flush">
          {lastAttempt && (
            <div style={{ padding: 'var(--space-4) var(--space-4) 0' }}>
              <div className="notice-banner notice-banner--warn" role="status">
                <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                <div>
                  <strong>Consulta preparada para </strong>
                  <span className="mono">{lastAttempt.target}</span>{' '}
                  (protocolos:{' '}
                  <span className="mono">
                    {lastAttempt.protocols.map((p) => p.toUpperCase()).join(', ')}
                  </span>
                  {lastAttempt.uaPorts.length > 0
                    ? ` · portas UA: ${lastAttempt.uaPorts.join(', ')}`
                    : ''}
                  {lastAttempt.hasCredentials ? ' · com credenciais em memória' : ''}
                  ). A execução de rede do motor de scan será conectada nas Entregas 2
                  (OPC UA) e 3 (OPCEnum / OPC DA / A&amp;E).
                </div>
              </div>
            </div>
          )}

          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Protocolo</th>
                  <th scope="col">Endpoint / ProgID</th>
                  <th scope="col">Segurança / Autenticação</th>
                  <th scope="col">Latência</th>
                  <th scope="col">Status</th>
                  <th scope="col">Ação</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={6} style={{ padding: 0, borderBottom: 0 }}>
                    <div className="empty-state">
                      <span className="empty-state-icon" aria-hidden="true">
                        <Radar size={20} />
                      </span>
                      <h3 className="empty-state-title">Nenhum servidor descoberto ainda</h3>
                      <p className="empty-state-desc">
                        Informe o IP ou hostname acima e selecione os protocolos para
                        mapear endpoints OPC UA e servidores Classic registrados no host.
                      </p>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
