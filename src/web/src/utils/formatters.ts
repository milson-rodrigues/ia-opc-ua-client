export const DEFAULT_OPC_UA_PORTS = '4840, 4841, 4843, 49320, 53530';

export interface ParsedPortsResult {
  ports: number[];
  invalidTokens: string[];
}

export function parsePortList(input: string): ParsedPortsResult {
  const tokens = input
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  const uniquePorts = new Set<number>();
  const invalidTokens: string[] = [];

  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      invalidTokens.push(token);
      continue;
    }
    const parsed = Number.parseInt(token, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      invalidTokens.push(token);
      continue;
    }
    uniquePorts.add(parsed);
  }

  return {
    ports: Array.from(uniquePorts),
    invalidTokens,
  };
}

export function formatUtcTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

export function formatLocalTimestamp(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  const pad = (value: number) => String(value).padStart(2, '0');
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

export function formatLocalIsoOffset(date: Date): string {
  const pad = (value: number, width = 2) => String(value).padStart(width, '0');
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const offHours = pad(Math.floor(absMinutes / 60));
  const offMins = pad(absMinutes % 60);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${offHours}:${offMins}`;
}

export function formatTimestampByMode(
  isoString: string | null | undefined,
  mode: 'utc' | 'local',
): string {
  if (!isoString) return '—';
  return mode === 'utc'
    ? formatUtcTimestamp(isoString)
    : formatLocalTimestamp(isoString);
}

export function formatUptime(startedAtUtc: string, nowMs: number = Date.now()): string {
  const startedMs = new Date(startedAtUtc).getTime();
  if (Number.isNaN(startedMs)) {
    return '—';
  }
  const diffSeconds = Math.max(0, Math.floor((nowMs - startedMs) / 1000));
  const days = Math.floor(diffSeconds / 86400);
  const hours = Math.floor((diffSeconds % 86400) / 3600);
  const minutes = Math.floor((diffSeconds % 3600) / 60);
  const seconds = diffSeconds % 60;

  if (days > 0) {
    return `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}

export function isLikelyHostOrIp(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 253) {
    return false;
  }
  // Reject whitespace or protocol schemes accidentally pasted
  if (/\s/.test(trimmed) || trimmed.includes('://')) {
    return false;
  }
  // IPv4, IPv6 bracketless, or valid RFC-style hostname / FQDN / CIDR
  return /^[a-zA-Z0-9._:/-]+$/.test(trimmed);
}
