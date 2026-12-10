import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Plug,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { connectSession, HubApiError } from '../api/hubClient';
import type {
  ConnectionCredentials,
  DiscoveredServer,
  OpcAuthMode,
  OpcUaEndpointInfo,
  OpcUaSecurityMode,
  ProtocolKey,
  ServerConnectionRequest,
  ServerSession,
  SystemInfo,
} from '../types/hub';
import {
  formatSecurityMode,
  PROTOCOL_META,
} from '../utils/protocolMeta';

export interface ConnectServerModalProps {
  open: boolean;
  server: DiscoveredServer | null;
  systemInfo: SystemInfo;
  initialCredentials?: ConnectionCredentials | null;
  onClose: () => void;
  onConnected: (session: ServerSession) => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SECURITY_POLICIES = [
  'None',
  'Basic256Sha256',
  'Aes128_Sha256_RsaOaep',
  'Aes256_Sha256_RsaPss',
];

function getDefaultAuthMode(
  protocol: ProtocolKey,
  endpoint?: OpcUaEndpointInfo,
  hasCreds?: boolean,
): OpcAuthMode {
  if (protocol === 'opcUa') {
    if (hasCreds && (!endpoint || endpoint.userTokenTypes.includes('userName'))) {
      return 'userName';
    }
    if (endpoint && endpoint.userTokenTypes.length > 0) {
      if (endpoint.userTokenTypes.includes('anonymous')) return 'anonymous';
      if (endpoint.userTokenTypes.includes('userName')) return 'userName';
      if (endpoint.userTokenTypes.includes('certificate')) return 'certificate';
    }
    return 'anonymous';
  }
  return hasCreds ? 'windowsCredentials' : 'windowsDefault';
}

export function ConnectServerModal({
  open,
  server,
  systemInfo,
  initialCredentials,
  onClose,
  onConnected,
}: ConnectServerModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const firstInputRef = useRef<HTMLInputElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);

  const [protocol, setProtocol] = useState<ProtocolKey>('opcUa');
  const [displayName, setDisplayName] = useState('');
  const [host, setHost] = useState('');
  const [endpointOrProgId, setEndpointOrProgId] = useState('');
  const [clsid, setClsid] = useState('');
  const [selectedEndpointIdx, setSelectedEndpointIdx] = useState<number>(0);
  const [securityMode, setSecurityMode] = useState<OpcUaSecurityMode>('none');
  const [securityPolicy, setSecurityPolicy] = useState<string>('None');
  const [authMode, setAuthMode] = useState<OpcAuthMode>('anonymous');
  const [username, setUsername] = useState('');
  const [domain, setDomain] = useState('');
  const [password, setPassword] = useState('');
  const [revealPassword, setRevealPassword] = useState(false);
  const [autoAcceptUntrustedCertificate, setAutoAcceptUntrustedCertificate] =
    useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;

    const hasInitialCreds = Boolean(
      initialCredentials?.username?.trim() || initialCredentials?.password,
    );

    if (server) {
      const endpoints = server.endpoints ?? [];
      // Prefer highest securityLevel endpoint if available
      let bestIndex = 0;
      if (endpoints.length > 0) {
        let maxLevel = -1;
        endpoints.forEach((ep, idx) => {
          if (ep.securityLevel > maxLevel) {
            maxLevel = ep.securityLevel;
            bestIndex = idx;
          }
        });
      }
      const chosenEp = endpoints[bestIndex];
      setProtocol(server.protocol);
      setDisplayName(server.name || server.endpointOrProgId);
      setHost(server.host);
      setEndpointOrProgId(chosenEp?.endpointUrl ?? server.endpointOrProgId);
      setClsid(server.clsid ?? '');
      setSelectedEndpointIdx(bestIndex);
      setSecurityMode(chosenEp?.securityMode ?? 'none');
      setSecurityPolicy(
        chosenEp?.securityPolicyName || chosenEp?.securityPolicyUri || 'None',
      );
      setAuthMode(
        getDefaultAuthMode(
          server.protocol,
          chosenEp,
          hasInitialCreds || server.requiresCredentialsHint,
        ),
      );
    } else {
      setProtocol('opcUa');
      setDisplayName('');
      setHost('');
      setEndpointOrProgId('');
      setClsid('');
      setSelectedEndpointIdx(0);
      setSecurityMode('none');
      setSecurityPolicy('None');
      setAuthMode(hasInitialCreds ? 'userName' : 'anonymous');
    }

    setUsername(initialCredentials?.username ?? '');
    setDomain(initialCredentials?.domain ?? '');
    setPassword(initialCredentials?.password ?? '');
    setRevealPassword(false);
    // Safe default: always false unless operator explicitly opts in
    setAutoAcceptUntrustedCertificate(false);
    setErrorMsg(null);
    setSubmitting(false);
  }, [open, server, initialCredentials]);

  useEffect(() => {
    if (!open) return;

    previousActiveRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    window.setTimeout(() => {
      firstInputRef.current?.focus();
    }, 0);

    return () => {
      const prev = previousActiveRef.current;
      previousActiveRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onClose();
        return;
      }

      if (event.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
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
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onClose]);

  if (!open) {
    return null;
  }

  const discoveredEndpoints = server?.protocol === 'opcUa' ? server.endpoints : [];

  const handleProtocolChange = (nextProto: ProtocolKey) => {
    setProtocol(nextProto);
    setAuthMode(
      nextProto === 'opcUa'
        ? username.trim()
          ? 'userName'
          : 'anonymous'
        : username.trim()
          ? 'windowsCredentials'
          : 'windowsDefault',
    );
    setErrorMsg(null);
  };

  const handleEndpointSelect = (idx: number) => {
    setSelectedEndpointIdx(idx);
    const ep = discoveredEndpoints[idx];
    if (!ep) return;
    setEndpointOrProgId(ep.endpointUrl);
    setSecurityMode(ep.securityMode);
    setSecurityPolicy(ep.securityPolicyName || ep.securityPolicyUri || 'None');
  };

  const needsCredentials =
    authMode === 'userName' || authMode === 'windowsCredentials';

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);

    const trimmedEndpoint = endpointOrProgId.trim();
    const trimmedHost = host.trim();

    if (!trimmedEndpoint) {
      setErrorMsg(
        protocol === 'opcUa'
          ? 'Informe a URL do Endpoint OPC UA (ex.: opc.tcp://192.168.10.50:4840).'
          : 'Informe o ProgID do servidor OPC Classic (ex.: Matrikon.OPC.Simulation.1).',
      );
      return;
    }

    if (protocol !== 'opcUa' && !trimmedHost) {
      setErrorMsg('Informe o IP ou Hostname do servidor OPC Classic.');
      return;
    }

    if (needsCredentials && !username.trim()) {
      setErrorMsg('Informe o usuário para o modo de autenticação selecionado.');
      return;
    }

    let derivedHost = trimmedHost;
    if (!derivedHost && protocol === 'opcUa') {
      try {
        derivedHost = new URL(trimmedEndpoint).hostname;
      } catch {
        derivedHost = 'localhost';
      }
    }

    const request: ServerConnectionRequest = {
      displayName: displayName.trim() || trimmedEndpoint,
      protocol,
      host: derivedHost,
      endpointOrProgId: trimmedEndpoint,
      clsid: clsid.trim() || undefined,
      authMode,
      ...(protocol === 'opcUa'
        ? {
            securityMode,
            securityPolicy,
            autoAcceptUntrustedCertificate,
          }
        : {}),
      ...(protocol === 'opcDa' ? { daUseAsync: false } : {}),
      ...(needsCredentials
        ? {
            credentials: {
              username: username.trim(),
              password,
              domain: domain.trim() || undefined,
            },
          }
        : {}),
    };

    setSubmitting(true);
    try {
      const session = await connectSession(request);
      if (session.state === 'faulted') {
        const hint = session.diagnosticHint ? ` — ${session.diagnosticHint}` : '';
        setErrorMsg(
          (session.lastError ?? 'Falha ao conectar ao servidor OPC.') + hint,
        );
        return;
      }
      onConnected(session);
    } catch (error) {
      if (error instanceof HubApiError) {
        setErrorMsg(error.detail ?? error.message);
      } else {
        setErrorMsg('Erro inesperado ao solicitar conexão com o servidor OPC.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const protoMeta = PROTOCOL_META[protocol];

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-dialog modal-dialog--lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-modal-title"
        aria-describedby="connect-modal-desc"
        tabIndex={-1}
      >
        <div className="modal-header modal-header--spread">
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
            <span className="brand-mark" aria-hidden="true">
              <Plug size={16} />
            </span>
            <div>
              <h2 id="connect-modal-title" className="modal-title">
                {server
                  ? `Conectar a ${server.name || server.endpointOrProgId}`
                  : 'Nova Conexão Manual OPC'}
              </h2>
              <p id="connect-modal-desc" className="modal-body" style={{ marginTop: 4 }}>
                <span className={protoMeta.badgeClass} style={{ marginRight: 8 }}>
                  {protoMeta.label}
                </span>
                <span>{protoMeta.shortLegend}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            className="btn btn--icon btn--sm"
            onClick={onClose}
            disabled={submitting}
            aria-label="Fechar diálogo de conexão"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="modal-form">
          <div className="form-grid">
            {!server && (
              <div className="field col-4">
                <label htmlFor="conn-protocol" className="field-label">
                  Protocolo
                </label>
                <select
                  id="conn-protocol"
                  className="input"
                  value={protocol}
                  onChange={(e) => handleProtocolChange(e.target.value as ProtocolKey)}
                  disabled={submitting}
                >
                  <option value="opcUa" disabled={!systemInfo.protocols.opcUa.supported}>
                    OPC UA (TCP)
                  </option>
                  <option value="opcDa" disabled={!systemInfo.protocols.opcDa.supported}>
                    OPC DA (COM/DCOM)
                  </option>
                  <option value="opcAe" disabled={!systemInfo.protocols.opcAe.supported}>
                    OPC A&amp;E (COM/DCOM)
                  </option>
                </select>
              </div>
            )}

            <div className={`field ${server ? 'col-6' : 'col-4'}`}>
              <label htmlFor="conn-display-name" className="field-label">
                Nome da Sessão
              </label>
              <input
                ref={firstInputRef}
                id="conn-display-name"
                type="text"
                className="input"
                placeholder="Ex.: PLC Linha 01"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                disabled={submitting}
              />
            </div>

            <div className={`field ${server ? 'col-6' : 'col-4'}`}>
              <label htmlFor="conn-host" className="field-label">
                IP ou Hostname
              </label>
              <input
                id="conn-host"
                type="text"
                className="input input--mono"
                placeholder="Ex.: 192.168.10.50"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                disabled={submitting}
              />
            </div>

            {protocol === 'opcUa' && discoveredEndpoints.length > 0 && (
              <div className="field col-12">
                <label htmlFor="conn-ua-endpoint-select" className="field-label">
                  Endpoint &amp; Política de Segurança descobertos
                </label>
                <select
                  id="conn-ua-endpoint-select"
                  className="input input--mono"
                  value={selectedEndpointIdx}
                  onChange={(e) => handleEndpointSelect(Number(e.target.value))}
                  disabled={submitting}
                >
                  {discoveredEndpoints.map((ep, idx) => (
                    <option key={`${ep.endpointUrl}-${ep.securityMode}-${ep.securityPolicyName}-${idx}`} value={idx}>
                      {ep.endpointUrl} · {formatSecurityMode(ep.securityMode)} / {ep.securityPolicyName || 'None'} (Nível {ep.securityLevel})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className={`field ${protocol === 'opcUa' ? 'col-12' : 'col-8'}`}>
              <label htmlFor="conn-endpoint" className="field-label">
                {protocol === 'opcUa' ? 'Endpoint URL (opc.tcp://)' : 'ProgID do Servidor'}
              </label>
              <input
                id="conn-endpoint"
                type="text"
                className="input input--mono"
                placeholder={
                  protocol === 'opcUa'
                    ? 'opc.tcp://192.168.10.50:4840'
                    : 'Matrikon.OPC.Simulation.1'
                }
                value={endpointOrProgId}
                onChange={(e) => setEndpointOrProgId(e.target.value)}
                disabled={submitting}
              />
            </div>

            {protocol !== 'opcUa' && (
              <div className="field col-4">
                <label htmlFor="conn-clsid" className="field-label">
                  CLSID (opcional)
                </label>
                <input
                  id="conn-clsid"
                  type="text"
                  className="input input--mono"
                  placeholder="{F8582CF2-88FB-11D0-...}"
                  value={clsid}
                  onChange={(e) => setClsid(e.target.value)}
                  disabled={submitting}
                />
              </div>
            )}

            {protocol === 'opcUa' && (
              <>
                <div className="field col-6">
                  <label htmlFor="conn-security-mode" className="field-label">
                    Modo de Segurança UA
                  </label>
                  <select
                    id="conn-security-mode"
                    className="input"
                    value={securityMode}
                    onChange={(e) =>
                      setSecurityMode(e.target.value as OpcUaSecurityMode)
                    }
                    disabled={submitting}
                  >
                    <option value="none">None (Sem criptografia)</option>
                    <option value="sign">Sign (Assinado)</option>
                    <option value="signAndEncrypt">
                      SignAndEncrypt (Assinado e Criptografado)
                    </option>
                  </select>
                </div>

                <div className="field col-6">
                  <label htmlFor="conn-security-policy" className="field-label">
                    Política de Segurança UA
                  </label>
                  <select
                    id="conn-security-policy"
                    className="input input--mono"
                    value={securityPolicy}
                    onChange={(e) => setSecurityPolicy(e.target.value)}
                    disabled={submitting}
                  >
                    {!SECURITY_POLICIES.includes(securityPolicy) && (
                      <option value={securityPolicy}>{securityPolicy}</option>
                    )}
                    {SECURITY_POLICIES.map((pol) => (
                      <option key={pol} value={pol}>
                        {pol}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            )}

            <div className="field col-12">
              <label htmlFor="conn-auth-mode" className="field-label">
                Modo de Autenticação
              </label>
              <select
                id="conn-auth-mode"
                className="input"
                value={authMode}
                onChange={(e) => setAuthMode(e.target.value as OpcAuthMode)}
                disabled={submitting}
              >
                {protocol === 'opcUa' ? (
                  <>
                    <option value="anonymous">Anônimo</option>
                    <option value="userName">Usuário e Senha (OPC UA)</option>
                    <option value="certificate">Certificado X.509 (PKI Próprio)</option>
                  </>
                ) : (
                  <>
                    <option value="windowsDefault">
                      Credencial padrão da sessão Windows atual
                    </option>
                    <option value="windowsCredentials">
                      Credenciais Windows na UI (sem trocar usuário do SO)
                    </option>
                  </>
                )}
              </select>
            </div>

            {needsCredentials && (
              <>
                <div className="col-12">
                  <div className="notice-banner notice-banner--info">
                    <ShieldCheck
                      size={16}
                      style={{ flexShrink: 0, marginTop: 1 }}
                      aria-hidden="true"
                    />
                    <span>
                      Credenciais trafegam apenas em memória para esta sessão (sem
                      trocar o usuário logado no SO e sem gravar em disco ou logs).
                    </span>
                  </div>
                </div>

                <div className="field col-4">
                  <label htmlFor="conn-username" className="field-label">
                    Usuário
                  </label>
                  <input
                    id="conn-username"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    className="input"
                    placeholder="Ex.: opc_operator"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    disabled={submitting}
                  />
                </div>

                <div className="field col-4">
                  <label htmlFor="conn-domain" className="field-label">
                    Domínio (opcional)
                  </label>
                  <input
                    id="conn-domain"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    className="input input--mono"
                    placeholder="Ex.: PLANTA01 ou ."
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    disabled={submitting}
                  />
                </div>

                <div className="field col-4">
                  <label htmlFor="conn-password" className="field-label">
                    Senha
                  </label>
                  <div className="input-with-action">
                    <input
                      id="conn-password"
                      type={revealPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      className="input"
                      placeholder="Senha"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={submitting}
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
              </>
            )}

            {protocol === 'opcUa' && (
              <div className="col-12">
                <label className="checkbox-row" htmlFor="conn-auto-accept-cert">
                  <input
                    id="conn-auto-accept-cert"
                    type="checkbox"
                    checked={autoAcceptUntrustedCertificate}
                    onChange={(e) =>
                      setAutoAcceptUntrustedCertificate(e.target.checked)
                    }
                    disabled={submitting}
                  />
                  <div>
                    <div className="checkbox-row-title">
                      Aceitar automaticamente certificado não confiável deste servidor
                    </div>
                    <div className="field-hint">
                      Padrão seguro: <strong>desmarcado</strong>. Quando desmarcado,
                      servidores desconhecidos são enviados para Rejeitados em{' '}
                      <strong>Certificados (PKI)</strong> para aprovação explícita.
                    </div>
                  </div>
                </label>
                {autoAcceptUntrustedCertificate && (
                  <div
                    className="notice-banner notice-banner--warn"
                    style={{ marginTop: 8 }}
                  >
                    <ShieldAlert
                      size={16}
                      style={{ flexShrink: 0, marginTop: 1 }}
                      aria-hidden="true"
                    />
                    <span>
                      Atenção: aceitar certificados automaticamente reduz a proteção
                      contra servidores falsificados. Prefira aprovar manualmente em
                      Certificados (PKI).
                    </span>
                  </div>
                )}
              </div>
            )}

            {protocol === 'opcDa' && (
              <div className="col-12">
                <div className="notice-banner notice-banner--info" role="note">
                  <Info
                    size={16}
                    style={{ flexShrink: 0, marginTop: 1 }}
                    aria-hidden="true"
                  />
                  <span>
                    Modo padrão OPC DA: <strong>Leitura Síncrona em Lote</strong>{' '}
                    (estável entre Workgroups e firewalls sem exigir callback reverso
                    DCOM).
                  </span>
                </div>
              </div>
            )}
          </div>

          {errorMsg && (
            <div className="notice-banner notice-banner--danger" role="alert">
              <AlertCircle
                size={16}
                style={{ flexShrink: 0, marginTop: 1 }}
                aria-hidden="true"
              />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="modal-actions">
            <button
              type="button"
              className="btn"
              onClick={onClose}
              disabled={submitting}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={submitting}
            >
              {submitting ? (
                <Loader2 size={15} className="spin" aria-hidden="true" />
              ) : (
                <Plug size={15} aria-hidden="true" />
              )}
              <span>{submitting ? 'Conectando…' : 'Conectar servidor'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
