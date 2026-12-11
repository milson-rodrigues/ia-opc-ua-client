import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
import {
  connectSession,
  HubApiError,
  updateCertificateTrust,
} from '../api/hubClient';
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
import { formatSecurityMode, PROTOCOL_META } from '../utils/protocolMeta';

export interface ConnectServerModalProps {
  open: boolean;
  server: DiscoveredServer | null;
  systemInfo: SystemInfo;
  initialCredentials?: ConnectionCredentials | null;
  onClose: () => void;
  onConnected: (session: ServerSession) => void;
  onOpenCertificates?: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const DEFAULT_ENCRYPTED_POLICY = 'Basic256Sha256';

const SECURITY_POLICIES = [
  'None',
  'Basic256Sha256',
  'Aes128_Sha256_RsaOaep',
  'Aes256_Sha256_RsaPss',
];

function normalizePolicyKey(policy: string | null | undefined): string {
  const trimmed = (policy ?? '').trim();
  if (!trimmed) return 'none';
  const hashIdx = trimmed.lastIndexOf('#');
  return (hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : trimmed).toLowerCase();
}

function isNonePolicy(policy: string | null | undefined): boolean {
  return normalizePolicyKey(policy) === 'none';
}

function getEndpointPolicyName(ep: OpcUaEndpointInfo): string {
  return ep.securityPolicyName || ep.securityPolicyUri || 'None';
}

function normalizeSecurityPair(
  mode: OpcUaSecurityMode,
  policy: string | null | undefined,
): { mode: OpcUaSecurityMode; policy: string } {
  if (mode === 'none') {
    return { mode: 'none', policy: 'None' };
  }
  const trimmed = (policy ?? '').trim();
  return {
    mode,
    policy: isNonePolicy(trimmed) ? DEFAULT_ENCRYPTED_POLICY : trimmed,
  };
}

function findMatchingEndpointIndex(
  endpoints: OpcUaEndpointInfo[],
  mode: OpcUaSecurityMode,
  policy: string,
  preferredUrl?: string,
): number {
  const targetPolicyKey = normalizePolicyKey(policy);
  let fallbackIndex = -1;

  for (let i = 0; i < endpoints.length; i += 1) {
    const ep = endpoints[i];
    if (
      ep.securityMode === mode &&
      normalizePolicyKey(getEndpointPolicyName(ep)) === targetPolicyKey
    ) {
      if (preferredUrl && ep.endpointUrl === preferredUrl) {
        return i;
      }
      if (fallbackIndex === -1) {
        fallbackIndex = i;
      }
    }
  }

  return fallbackIndex;
}

const THUMBPRINT_RE =
  /thumbprint[\s:=#([{-]*([0-9a-fA-F]{2}(?:[:\s-]?[0-9a-fA-F]{2}){15,31})/i;

interface UntrustedCertificatePrompt {
  thumbprint: string | null;
}

function getSecurityModeRank(mode: OpcUaSecurityMode): number {
  switch (mode) {
    case 'signAndEncrypt':
      return 2;
    case 'sign':
      return 1;
    case 'none':
    default:
      return 0;
  }
}

export function selectBestEndpointIndex(endpoints: OpcUaEndpointInfo[]): number {
  if (endpoints.length === 0) return 0;
  let bestIndex = 0;
  for (let i = 1; i < endpoints.length; i += 1) {
    const candidate = endpoints[i];
    const current = endpoints[bestIndex];
    if (
      candidate.securityLevel > current.securityLevel ||
      (candidate.securityLevel === current.securityLevel &&
        getSecurityModeRank(candidate.securityMode) >
          getSecurityModeRank(current.securityMode))
    ) {
      bestIndex = i;
    }
  }
  return bestIndex;
}

export function formatDiscoveredEndpointOption(
  ep: OpcUaEndpointInfo,
  isRecommended: boolean,
): string {
  const modeLabel = formatSecurityMode(ep.securityMode);
  const policyLabel = ep.securityPolicyName || 'None';
  const tag =
    ep.securityMode === 'none'
      ? '(Sem criptografia)'
      : isRecommended
        ? '(Recomendado)'
        : `(Nível ${ep.securityLevel})`;
  return `${modeLabel} · ${policyLabel} ${tag} — ${ep.endpointUrl}`;
}

export function extractUntrustedCertificateError(
  message: string,
  errorCode?: string | null,
): UntrustedCertificatePrompt | null {
  const lowerMsg = message.toLowerCase();
  const match = THUMBPRINT_RE.exec(message);
  const thumbprint = match
    ? match[1].replace(/[:\s-]/g, '').toUpperCase()
    : null;

  const isCodeMatch =
    errorCode?.toLowerCase() === 'opcua_certificate_untrusted' ||
    lowerMsg.includes('opcua_certificate_untrusted');

  const isTextMatch =
    lowerMsg.includes('não está na lista de confiáveis') ||
    lowerMsg.includes('nao esta na lista de confiaveis') ||
    lowerMsg.includes('certificado não confiável') ||
    lowerMsg.includes('certificado nao confiavel') ||
    (thumbprint !== null &&
      (lowerMsg.includes('untrusted') || lowerMsg.includes('rejeitad')));

  if (!isCodeMatch && !isTextMatch) {
    return null;
  }

  return { thumbprint };
}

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
  onOpenCertificates,
}: ConnectServerModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const firstInputRef = useRef<HTMLInputElement | null>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const lastRequestRef = useRef<ServerConnectionRequest | null>(null);

  const [protocol, setProtocol] = useState<ProtocolKey>('opcUa');
  const [displayName, setDisplayName] = useState('');
  const [host, setHost] = useState('');
  const [endpointOrProgId, setEndpointOrProgId] = useState('');
  const [clsid, setClsid] = useState('');
  const [selectedEndpointIdx, setSelectedEndpointIdx] = useState<number>(0);
  const [securityMode, setSecurityMode] = useState<OpcUaSecurityMode>('none');
  const [securityPolicy, setSecurityPolicy] = useState<string>('None');
  const [securityFromEndpoint, setSecurityFromEndpoint] = useState(false);
  const [authMode, setAuthMode] = useState<OpcAuthMode>('anonymous');
  const [username, setUsername] = useState('');
  const [domain, setDomain] = useState('');
  const [password, setPassword] = useState('');
  const [revealPassword, setRevealPassword] = useState(false);
  const [autoAcceptUntrustedCertificate, setAutoAcceptUntrustedCertificate] =
    useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [trustingAndConnecting, setTrustingAndConnecting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [untrustedCert, setUntrustedCert] =
    useState<UntrustedCertificatePrompt | null>(null);

  const discoveredEndpoints = useMemo(
    () => (server?.protocol === 'opcUa' ? server.endpoints ?? [] : []),
    [server],
  );
  const recommendedEndpointIndex = useMemo(
    () => selectBestEndpointIndex(discoveredEndpoints),
    [discoveredEndpoints],
  );
  const availableSecurityPolicies = useMemo(() => {
    const policies = [...SECURITY_POLICIES];
    for (const ep of discoveredEndpoints) {
      const epPolicy = getEndpointPolicyName(ep);
      if (epPolicy && !policies.includes(epPolicy)) {
        policies.push(epPolicy);
      }
    }
    if (securityPolicy && !policies.includes(securityPolicy)) {
      policies.push(securityPolicy);
    }
    return policies;
  }, [discoveredEndpoints, securityPolicy]);

  useEffect(() => {
    if (!open) return;

    const hasInitialCreds = Boolean(
      initialCredentials?.username?.trim() || initialCredentials?.password,
    );

    if (server) {
      const endpoints = server.protocol === 'opcUa' ? server.endpoints ?? [] : [];
      const bestIndex = selectBestEndpointIndex(endpoints);
      const chosenEp = endpoints[bestIndex];
      setProtocol(server.protocol);
      setDisplayName(server.name || server.endpointOrProgId);
      setHost(server.host);
      setEndpointOrProgId(chosenEp?.endpointUrl ?? server.endpointOrProgId);
      setClsid(server.clsid ?? '');
      setSelectedEndpointIdx(bestIndex);
      const normalizedSecurity = normalizeSecurityPair(
        chosenEp?.securityMode ?? 'none',
        chosenEp ? getEndpointPolicyName(chosenEp) : 'None',
      );
      setSecurityMode(normalizedSecurity.mode);
      setSecurityPolicy(normalizedSecurity.policy);
      setSecurityFromEndpoint(Boolean(chosenEp));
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
      setSecurityFromEndpoint(false);
      setAuthMode(hasInitialCreds ? 'userName' : 'anonymous');
    }

    setUsername(initialCredentials?.username ?? '');
    setDomain(initialCredentials?.domain ?? '');
    setPassword(initialCredentials?.password ?? '');
    setRevealPassword(false);
    // Safe default: always false unless operator explicitly opts in
    setAutoAcceptUntrustedCertificate(false);
    setErrorMsg(null);
    setUntrustedCert(null);
    setSubmitting(false);
    setTrustingAndConnecting(false);
    lastRequestRef.current = null;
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

  // Keep Tab focus trap inside modal; intentionally do NOT close on Escape
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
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
  }, [open]);

  if (!open) {
    return null;
  }

  const busy = submitting || trustingAndConnecting;

  const handleProtocolChange = (nextProto: ProtocolKey) => {
    setProtocol(nextProto);
    setSecurityFromEndpoint(false);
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
    setUntrustedCert(null);
  };

  const handleEndpointSelect = (idx: number) => {
    setSelectedEndpointIdx(idx);
    const ep = discoveredEndpoints[idx];
    if (!ep) return;
    setEndpointOrProgId(ep.endpointUrl);
    const normalizedSecurity = normalizeSecurityPair(
      ep.securityMode,
      getEndpointPolicyName(ep),
    );
    setSecurityMode(normalizedSecurity.mode);
    setSecurityPolicy(normalizedSecurity.policy);
    setSecurityFromEndpoint(true);
    setErrorMsg(null);
    setUntrustedCert(null);
  };

  const applySecuritySelection = (
    nextMode: OpcUaSecurityMode,
    nextPolicy: string,
  ) => {
    const normalized = normalizeSecurityPair(nextMode, nextPolicy);
    setSecurityMode(normalized.mode);
    setSecurityPolicy(normalized.policy);

    const matchedIdx = findMatchingEndpointIndex(
      discoveredEndpoints,
      normalized.mode,
      normalized.policy,
      endpointOrProgId,
    );

    if (matchedIdx >= 0) {
      const matchedEp = discoveredEndpoints[matchedIdx];
      setSelectedEndpointIdx(matchedIdx);
      setEndpointOrProgId(matchedEp.endpointUrl);
      setSecurityFromEndpoint(true);
    } else {
      setSelectedEndpointIdx(-1);
      setSecurityFromEndpoint(false);
    }
  };

  const handleSecurityModeChange = (nextMode: OpcUaSecurityMode) => {
    let nextPolicy = securityPolicy;

    if (nextMode === 'none') {
      nextPolicy = 'None';
    } else if (isNonePolicy(securityPolicy)) {
      const modeMatch = discoveredEndpoints.find(
        (ep) =>
          ep.securityMode === nextMode &&
          !isNonePolicy(getEndpointPolicyName(ep)),
      );
      const anyEncrypted = discoveredEndpoints.find(
        (ep) =>
          ep.securityMode !== 'none' &&
          !isNonePolicy(getEndpointPolicyName(ep)),
      );
      nextPolicy = modeMatch
        ? getEndpointPolicyName(modeMatch)
        : anyEncrypted
          ? getEndpointPolicyName(anyEncrypted)
          : DEFAULT_ENCRYPTED_POLICY;
    }

    applySecuritySelection(nextMode, nextPolicy);
    setErrorMsg(null);
    setUntrustedCert(null);
  };

  const handleSecurityPolicyChange = (nextPolicy: string) => {
    let nextMode: OpcUaSecurityMode = securityMode;

    if (isNonePolicy(nextPolicy)) {
      nextMode = 'none';
    } else if (securityMode === 'none') {
      const targetPolicyKey = normalizePolicyKey(nextPolicy);
      const exactPolicyEndpoints = discoveredEndpoints.filter(
        (ep) =>
          ep.securityMode !== 'none' &&
          normalizePolicyKey(getEndpointPolicyName(ep)) === targetPolicyKey,
      );

      if (exactPolicyEndpoints.length > 0) {
        nextMode = exactPolicyEndpoints.some(
          (ep) => ep.securityMode === 'signAndEncrypt',
        )
          ? 'signAndEncrypt'
          : 'sign';
      } else {
        const encryptedEndpoints = discoveredEndpoints.filter(
          (ep) => ep.securityMode !== 'none',
        );
        if (
          encryptedEndpoints.length > 0 &&
          !encryptedEndpoints.some(
            (ep) => ep.securityMode === 'signAndEncrypt',
          ) &&
          encryptedEndpoints.some((ep) => ep.securityMode === 'sign')
        ) {
          nextMode = 'sign';
        } else {
          nextMode = 'signAndEncrypt';
        }
      }
    }

    applySecuritySelection(nextMode, nextPolicy);
    setErrorMsg(null);
    setUntrustedCert(null);
  };

  const needsCredentials =
    authMode === 'userName' || authMode === 'windowsCredentials';

  const buildConnectionRequest = (): ServerConnectionRequest | null => {
    const trimmedEndpoint = endpointOrProgId.trim();
    const trimmedHost = host.trim();

    if (!trimmedEndpoint) {
      setErrorMsg(
        protocol === 'opcUa'
          ? 'Informe a URL do Endpoint OPC UA (ex.: opc.tcp://192.168.10.50:4840).'
          : 'Informe o ProgID do servidor OPC Classic (ex.: Matrikon.OPC.Simulation.1).',
      );
      return null;
    }

    if (protocol !== 'opcUa' && !trimmedHost) {
      setErrorMsg('Informe o IP ou Hostname do servidor OPC Classic.');
      return null;
    }

    if (needsCredentials && !username.trim()) {
      setErrorMsg('Informe o usuário para o modo de autenticação selecionado.');
      return null;
    }

    let derivedHost = trimmedHost;
    if (!derivedHost && protocol === 'opcUa') {
      try {
        derivedHost = new URL(trimmedEndpoint).hostname;
      } catch {
        derivedHost = 'localhost';
      }
    }

    return {
      displayName: displayName.trim() || trimmedEndpoint,
      protocol,
      host: derivedHost,
      endpointOrProgId: trimmedEndpoint,
      clsid: clsid.trim() || undefined,
      authMode,
      ...(protocol === 'opcUa'
        ? (() => {
            const normalized = normalizeSecurityPair(
              securityMode,
              securityPolicy,
            );
            return {
              securityMode: normalized.mode,
              securityPolicy: normalized.policy,
              autoAcceptUntrustedCertificate,
            };
          })()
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
  };

  const executeConnect = async (request: ServerConnectionRequest) => {
    lastRequestRef.current = request;
    const session = await connectSession(request);
    if (session.state === 'faulted') {
      const hint = session.diagnosticHint ? ` — ${session.diagnosticHint}` : '';
      const fullError =
        (session.lastError ?? 'Falha ao conectar ao servidor OPC.') + hint;
      setErrorMsg(fullError);
      setUntrustedCert(extractUntrustedCertificateError(fullError, null));
      return;
    }
    setUntrustedCert(null);
    onConnected(session);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setErrorMsg(null);
    setUntrustedCert(null);

    const request = buildConnectionRequest();
    if (!request) {
      return;
    }

    setSubmitting(true);
    try {
      await executeConnect(request);
    } catch (error) {
      if (error instanceof HubApiError) {
        const msg = error.detail ?? error.message;
        setErrorMsg(msg);
        setUntrustedCert(extractUntrustedCertificateError(msg, error.code));
      } else {
        setErrorMsg('Erro inesperado ao solicitar conexão com o servidor OPC.');
        setUntrustedCert(null);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleTrustAndReconnect = async () => {
    const thumbprint = untrustedCert?.thumbprint;
    if (!thumbprint) return;

    const request = lastRequestRef.current ?? buildConnectionRequest();
    if (!request) return;

    setTrustingAndConnecting(true);
    setErrorMsg(null);
    try {
      await updateCertificateTrust({ thumbprint, action: 'trust' });
      await executeConnect(request);
    } catch (error) {
      if (error instanceof HubApiError) {
        const msg = error.detail ?? error.message;
        setErrorMsg(msg);
        setUntrustedCert(extractUntrustedCertificateError(msg, error.code));
      } else {
        setErrorMsg(
          'Falha ao aprovar certificado na PKI e reconectar ao servidor OPC.',
        );
      }
    } finally {
      setTrustingAndConnecting(false);
    }
  };

  const protoMeta = PROTOCOL_META[protocol];

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      data-testid="connect-modal-backdrop"
      onClick={(event) => {
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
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
            disabled={busy}
            aria-label="Fechar diálogo de conexão"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate className="modal-form">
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
                  disabled={busy}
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
                disabled={busy}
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
                disabled={busy}
              />
            </div>

            {protocol === 'opcUa' && discoveredEndpoints.length > 0 && (
              <div className="field col-12">
                <label htmlFor="conn-ua-endpoint-select" className="field-label">
                  <span>Endpoint &amp; Política descobertos pelo servidor</span>
                </label>
                <div
                  className="field-detected-hint"
                  data-testid="discovered-endpoints-summary"
                >
                  {discoveredEndpoints.length === 1
                    ? 'Descoberto 1 endpoint neste servidor — Modo e Política preenchidos automaticamente.'
                    : `Descobertos ${discoveredEndpoints.length} endpoints neste servidor — selecione um abaixo para preencher Modo e Política automaticamente.`}
                </div>
                <select
                  id="conn-ua-endpoint-select"
                  className="input input--mono"
                  value={selectedEndpointIdx}
                  onChange={(e) => handleEndpointSelect(Number(e.target.value))}
                  disabled={busy}
                >
                  {selectedEndpointIdx === -1 && (
                    <option value={-1} disabled>
                      Personalizado (manual)
                    </option>
                  )}
                  {discoveredEndpoints.map((ep, idx) => (
                    <option
                      key={`${ep.endpointUrl}-${ep.securityMode}-${ep.securityPolicyName}-${idx}`}
                      value={idx}
                    >
                      {formatDiscoveredEndpointOption(
                        ep,
                        idx === recommendedEndpointIndex,
                      )}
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
                disabled={busy}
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
                  disabled={busy}
                />
              </div>
            )}

            {protocol === 'opcUa' && (
              <>
                <div className="field col-6">
                  <label htmlFor="conn-security-mode" className="field-label">
                    <span>Modo de Segurança UA</span>
                    {securityFromEndpoint && discoveredEndpoints.length > 0 && (
                      <span className="field-hint">Do endpoint</span>
                    )}
                  </label>
                  <select
                    id="conn-security-mode"
                    className="input"
                    value={securityMode}
                    onChange={(e) =>
                      handleSecurityModeChange(
                        e.target.value as OpcUaSecurityMode,
                      )
                    }
                    disabled={busy}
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
                    <span>Política de Segurança UA</span>
                    {securityFromEndpoint && discoveredEndpoints.length > 0 && (
                      <span className="field-hint">Do endpoint</span>
                    )}
                  </label>
                  <select
                    id="conn-security-policy"
                    className="input input--mono"
                    value={securityPolicy}
                    onChange={(e) => handleSecurityPolicyChange(e.target.value)}
                    disabled={busy}
                  >
                    {availableSecurityPolicies.map((pol) => (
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
                disabled={busy}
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
                    disabled={busy}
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
                    disabled={busy}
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
                      disabled={busy}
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
                    disabled={busy}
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
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, flex: 1 }}>
                <span>{errorMsg}</span>
                {untrustedCert && (
                  <div className="toolbar-inline">
                    {untrustedCert.thumbprint && (
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={busy}
                        onClick={() => void handleTrustAndReconnect()}
                      >
                        {trustingAndConnecting ? (
                          <Loader2 size={14} className="spin" aria-hidden="true" />
                        ) : (
                          <ShieldCheck size={14} aria-hidden="true" />
                        )}
                        <span>
                          {trustingAndConnecting
                            ? 'Aprovando e conectando…'
                            : 'Confiar neste certificado (PKI) e conectar'}
                        </span>
                      </button>
                    )}
                    {onOpenCertificates && (
                      <button
                        type="button"
                        className="btn btn--sm"
                        disabled={busy}
                        onClick={onOpenCertificates}
                      >
                        <span>Abrir Certificados (PKI)</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="modal-actions">
            <button
              type="button"
              className="btn"
              onClick={onClose}
              disabled={busy}
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={busy}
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
