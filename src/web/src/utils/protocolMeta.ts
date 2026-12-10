import type {
  OpcAuthMode,
  OpcQualityCategory,
  OpcUaSecurityMode,
  ProtocolKey,
  ServerSessionState,
} from '../types/hub';

export interface ProtocolMetadata {
  key: ProtocolKey;
  label: string;
  shortLabel: string;
  badgeClass: string;
  shortLegend: string;
  transportSummary: string;
}

export const PROTOCOL_META: Record<ProtocolKey, ProtocolMetadata> = {
  opcUa: {
    key: 'opcUa',
    label: 'OPC UA',
    shortLabel: 'UA',
    badgeClass: 'badge badge--proto-ua',
    shortLegend: 'Leitura moderna TCP (multiplataforma)',
    transportSummary: 'FindServers / GetEndpoints via TCP',
  },
  opcDa: {
    key: 'opcDa',
    label: 'OPC DA',
    shortLabel: 'DA',
    badgeClass: 'badge badge--proto-da',
    shortLegend: 'Tags/valores clássico COM/DCOM',
    transportSummary: 'OPCEnum / COM-DCOM (Windows)',
  },
  opcAe: {
    key: 'opcAe',
    label: 'OPC A&E',
    shortLabel: 'A&E',
    badgeClass: 'badge badge--proto-ae',
    shortLegend: 'Alarmes/eventos clássico COM/DCOM',
    transportSummary: 'OPCEnum / Eventos COM-DCOM (Windows)',
  },
};

export function getSessionStateBadge(state: ServerSessionState): {
  label: string;
  badgeClass: string;
  ledClass: string;
} {
  switch (state) {
    case 'connected':
      return {
        label: 'Conectado',
        badgeClass: 'badge badge--ok',
        ledClass: 'led led--ok',
      };
    case 'connecting':
      return {
        label: 'Conectando',
        badgeClass: 'badge badge--accent',
        ledClass: 'led led--warn',
      };
    case 'reconnecting':
      return {
        label: 'Reconectando',
        badgeClass: 'badge badge--warn',
        ledClass: 'led led--warn',
      };
    case 'faulted':
      return {
        label: 'Falha',
        badgeClass: 'badge badge--danger',
        ledClass: 'led led--danger',
      };
    case 'disconnected':
    default:
      return {
        label: 'Desconectado',
        badgeClass: 'badge badge--neutral',
        ledClass: 'led led--muted',
      };
  }
}

export function getQualityMeta(quality: OpcQualityCategory): {
  label: string;
  badgeClass: string;
  ledClass: string;
} {
  switch (quality) {
    case 'good':
      return {
        label: 'Good',
        badgeClass: 'badge badge--ok',
        ledClass: 'led led--ok',
      };
    case 'uncertain':
      return {
        label: 'Uncertain',
        badgeClass: 'badge badge--warn',
        ledClass: 'led led--warn',
      };
    case 'bad':
    default:
      return {
        label: 'Bad',
        badgeClass: 'badge badge--danger',
        ledClass: 'led led--danger',
      };
  }
}

export function formatSecurityMode(mode: OpcUaSecurityMode): string {
  switch (mode) {
    case 'none':
      return 'None';
    case 'sign':
      return 'Sign';
    case 'signAndEncrypt':
      return 'SignAndEncrypt';
  }
}

export function formatAuthMode(mode: OpcAuthMode): string {
  switch (mode) {
    case 'anonymous':
      return 'Anônimo';
    case 'userName':
      return 'Usuário e Senha';
    case 'certificate':
      return 'Certificado X.509';
    case 'windowsDefault':
      return 'Credencial padrão do Windows';
    case 'windowsCredentials':
      return 'Credenciais Windows (na UI)';
  }
}
