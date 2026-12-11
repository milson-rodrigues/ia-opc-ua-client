export interface ProtocolSupport {
  supported: boolean;
  reason: string | null;
}

export type WorkerClassicStatus = 'running' | 'stopped' | 'unavailable' | 'unsupported';

export interface SystemInfo {
  appName: string;
  version: string;
  os: string;
  osDescription: string;
  architecture: string;
  runtimeIdentifier: string;
  protocols: {
    opcUa: ProtocolSupport;
    opcDa: ProtocolSupport;
    opcAe: ProtocolSupport;
  };
  workerClassic: {
    available: boolean;
    status: WorkerClassicStatus;
  };
  dataDirectory: string;
  startedAtUtc: string;
}

export interface HealthResponse {
  status: string;
}

export interface AuthSessionResponse {
  authenticated: boolean;
}

export interface ShutdownResponse {
  status: string;
}

export type NavSectionId =
  | 'scanner'
  | 'explorer'
  | 'monitoring'
  | 'alarms'
  | 'certificates'
  | 'dcom'
  | 'logs'
  | 'system';

export type ProtocolKey = 'opcUa' | 'opcDa' | 'opcAe';

export type ThemeMode = 'dark' | 'light';

export type SessionPhase =
  | 'bootstrapping'
  | 'authenticated'
  | 'unauthorized'
  | 'offline'
  | 'shutting_down'
  | 'shutdown';

export type RealtimeStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

// ============================================================
// Credentials & Discovery (POST /api/scan)
// ============================================================

export interface ConnectionCredentials {
  username?: string;
  password?: string;
  domain?: string;
}

export type OpcUaSecurityMode = 'none' | 'sign' | 'signAndEncrypt';

export type OpcUaUserTokenType = 'anonymous' | 'userName' | 'certificate';

export type ProtocolScanStatus = 'ok' | 'partial' | 'error' | 'unsupported';

export interface IpScanRequest {
  host: string;
  protocols: ProtocolKey[];
  uaPorts: number[];
  timeoutMs?: number;
  credentials?: ConnectionCredentials;
}

export interface OpcUaEndpointInfo {
  endpointUrl: string;
  securityMode: OpcUaSecurityMode;
  securityPolicyUri: string;
  securityPolicyName: string;
  userTokenTypes: OpcUaUserTokenType[];
  securityLevel: number;
}

export interface DiscoveredServer {
  id: string;
  protocol: ProtocolKey;
  name: string;
  host: string;
  endpointOrProgId: string;
  clsid: string | null;
  applicationUri: string | null;
  opcSpecifications: string[];
  endpoints: OpcUaEndpointInfo[];
  requiresCredentialsHint: boolean;
  description: string | null;
  reachable?: boolean;
  latencyMs?: number | null;
  diagnostic?: string | null;
}

export interface ProtocolScanResult {
  protocol: ProtocolKey;
  status: ProtocolScanStatus;
  durationMs: number;
  diagnosticMessage: string | null;
  errorCode: string | null;
}

export interface IpScanResponse {
  host: string;
  scannedAtUtc: string;
  durationMs: number;
  servers: DiscoveredServer[];
  protocolResults: ProtocolScanResult[];
}

// ============================================================
// Sessions (/api/sessions)
// ============================================================

export type OpcAuthMode =
  | 'anonymous'
  | 'userName'
  | 'certificate'
  | 'windowsDefault'
  | 'windowsCredentials';

export type ServerSessionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'faulted';

export interface ServerConnectionRequest {
  displayName?: string;
  protocol: ProtocolKey;
  host: string;
  endpointOrProgId: string;
  clsid?: string;
  securityMode?: OpcUaSecurityMode;
  securityPolicy?: string;
  authMode: OpcAuthMode;
  credentials?: ConnectionCredentials;
  autoAcceptUntrustedCertificate?: boolean;
  daUseAsync?: boolean;
}

export interface ServerSession {
  sessionId: string;
  displayName: string;
  protocol: ProtocolKey;
  host: string;
  endpointOrProgId: string;
  state: ServerSessionState;
  connectedAtUtc: string | null;
  lastError: string | null;
  diagnosticHint: string | null;
  securitySummary: string;
}

export interface DisconnectSessionResponse {
  disconnected: boolean;
  sessionId: string;
}

// ============================================================
// Browse (POST /api/browse)
// ============================================================

export type BrowseNodeClass =
  | 'object'
  | 'variable'
  | 'method'
  | 'folder'
  | 'branch'
  | 'leaf'
  | 'area'
  | 'source'
  | 'other';

export interface BrowseRequest {
  sessionId: string;
  nodeId?: string | null;
  maxResults?: number;
  continuationPoint?: string | null;
}

export interface BrowseNode {
  nodeId: string;
  displayName: string;
  browseName: string;
  nodeClass: BrowseNodeClass;
  dataType: string | null;
  accessLevel: string | null;
  hasChildren: boolean;
  description: string | null;
}

export interface BrowseResponse {
  sessionId: string;
  parentNodeId: string | null;
  nodes: BrowseNode[];
  continuationPoint: string | null;
  diagnosticMessage?: string | null;
}

// ============================================================
// Monitoring (/api/monitoring/*)
// ============================================================

export type OpcQualityCategory = 'good' | 'uncertain' | 'bad';

export interface TagValue {
  sessionId: string;
  nodeId: string;
  displayName: string;
  value: string | null;
  rawType: string | null;
  quality: OpcQualityCategory;
  statusCode: string;
  sourceTimestampUtc: string | null;
  serverTimestampUtc: string;
  protocol: ProtocolKey;
}

export interface ReadTagsRequest {
  sessionId: string;
  nodeIds: string[];
}

export interface SubscribeTagsRequest {
  sessionId: string;
  nodeIds: string[];
  samplingIntervalMs?: number;
}

export interface SubscribeTagsResponse {
  sessionId: string;
  subscribedNodeIds: string[];
}

export interface UnsubscribeTagsRequest {
  sessionId: string;
  nodeIds: string[];
}

export interface UnsubscribeTagsResponse {
  sessionId: string;
  unsubscribedNodeIds: string[];
}

export interface MonitoredTagItem {
  key: string;
  sessionId: string;
  sessionDisplayName: string;
  nodeId: string;
  displayName: string;
  tagPath?: string;
  protocol: ProtocolKey;
  samplingIntervalMs: number;
  paused?: boolean;
  latestValue: TagValue | null;
}

// ============================================================
// Alarms & Events (/api/alarms/*)
// ============================================================

export type OpcAlarmEventType = 'simple' | 'tracking' | 'condition';

export interface AlarmEvent {
  eventId: string;
  sessionId: string;
  source: string;
  area: string | null;
  message: string;
  severity: number;
  eventType: OpcAlarmEventType;
  eventCategory: string | null;
  conditionName: string | null;
  subConditionName: string | null;
  active: boolean | null;
  acknowledged: boolean | null;
  quality: OpcQualityCategory;
  occurredAtUtc: string;
  cookie: string | null;
}

export interface SubscribeAlarmsRequest {
  sessionId: string;
  areas?: string[];
  minSeverity?: number;
  maxBufferSize?: number;
}

export interface SubscribeAlarmsResponse {
  sessionId: string;
  subscribed: boolean;
}

export interface UnsubscribeAlarmsResponse {
  sessionId: string;
  unsubscribed: boolean;
}

// ============================================================
// Certificates PKI (/api/certificates/*)
// ============================================================

export type CertificateStoreKind = 'own' | 'trusted' | 'rejected';

export type CertificateTrustAction = 'trust' | 'reject' | 'delete';

export interface CertificateInfo {
  thumbprint: string;
  subject: string;
  issuer: string;
  notBeforeUtc: string;
  notAfterUtc: string;
  store: CertificateStoreKind;
  applicationUri: string | null;
}

export interface TrustCertificateRequest {
  thumbprint: string;
  action: CertificateTrustAction;
}

export interface TrustCertificateResponse {
  ok: boolean;
}

export interface ImportCertificateRequest {
  certificateBase64: string;
  fileName?: string;
  trust: boolean;
}

// ============================================================
// DCOM Diagnostics (POST /api/diagnostics/dcom)
// ============================================================

export interface ComDllDiagnostic {
  name: string;
  inPortableCom: boolean;
  inSystem: boolean;
  status: string;
}

export interface TcpPortDiagnostic {
  port: number;
  service: string;
  reachable: boolean;
  latencyMs: number | null;
  error: string | null;
}

export interface DcomChecklistItem {
  id: string;
  title: string;
  scope: string;
  description: string;
  command: string | null;
}

export interface DcomDiagnosticsRequest {
  targetHost?: string | null;
  uaPorts?: number[] | null;
}

export interface DcomDiagnosticsResponse {
  os: string;
  isWindows: boolean;
  dcomSupported: boolean;
  regFreeComStatus: string;
  comDlls: ComDllDiagnostic[];
  opcEnumServiceStatus: string;
  kb5004442Level: string;
  targetHost: string | null;
  tcpChecks: TcpPortDiagnostic[];
  workerExecutablePath: string | null;
  portableComDirectory: string | null;
  generatedFirewallScript: string;
  checklist: DcomChecklistItem[];
}

// ============================================================
// Application Logs (/api/logs/* & SignalR "LogEntry")
// ============================================================

export type AppLogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface AppLogEntry {
  id: number;
  timestampUtc: string;
  level: AppLogLevel;
  source: string;
  message: string;
}

export interface AppLogListResponse {
  entries: AppLogEntry[];
  logDirectory: string;
  currentLogFile: string;
  totalBuffered: number;
}

export interface ClearLogsResponse {
  cleared: boolean;
  totalBuffered: number;
  entry?: AppLogEntry;
}
