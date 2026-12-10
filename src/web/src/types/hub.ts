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
