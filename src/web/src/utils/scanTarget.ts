export interface ParsedScanTarget {
  valid: boolean;
  /** Cleaned host/IP without scheme, brackets, port, or path */
  host: string;
  /** Value compatible with POST /api/scan (keeps opc.tcp://... when explicit path exists) */
  requestHost: string;
  /** Extracted TCP port (1..65535), if present */
  port: number | null;
  /** Explicit non-root URL path (e.g. /UA/Server), if present */
  path: string | null;
  /** Whether the input used the opc.tcp:// scheme */
  hasOpcTcpScheme: boolean;
  /** Whether the input used a non-OPC scheme (e.g. http://, https://) */
  isUnsupportedScheme: boolean;
  /** Validation error in Portuguese when valid is false */
  error: string | null;
}

const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//;
const HOSTNAME_OR_IPV4_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;
const IPV6_BODY_RE = /^[0-9a-fA-F:]+(?:\.[0-9]{1,3}(?:\.[0-9]{1,3}){2})?(?:%[a-zA-Z0-9._-]+)?$/;

const GENERIC_INVALID_ERROR =
  'Informe um endereço IP ou hostname válido (ex.: 192.168.10.25, host:48450 ou opc.tcp://plc-host-01:48450).';

function parseStrictPort(portText: string): number | null {
  if (!/^\d+$/.test(portText)) {
    return null;
  }
  const value = Number.parseInt(portText, 10);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    return null;
  }
  return value;
}

function isValidIpv6(value: string): boolean {
  if (!value.includes(':') || value.length > 64) {
    return false;
  }
  if ((value.match(/::/g) ?? []).length > 1) {
    return false;
  }
  return IPV6_BODY_RE.test(value);
}

function isValidPlainHost(value: string): boolean {
  if (value.length === 0 || value.length > 253) {
    return false;
  }
  if (value.includes('..')) {
    return false;
  }
  if (value.length === 1) {
    return /^[a-zA-Z0-9]$/.test(value);
  }
  return HOSTNAME_OR_IPV4_RE.test(value);
}

function invalidResult(
  error: string,
  extra: Partial<Pick<ParsedScanTarget, 'hasOpcTcpScheme' | 'isUnsupportedScheme'>> = {},
): ParsedScanTarget {
  return {
    valid: false,
    host: '',
    requestHost: '',
    port: null,
    path: null,
    hasOpcTcpScheme: extra.hasOpcTcpScheme ?? false,
    isUnsupportedScheme: extra.isUnsupportedScheme ?? false,
    error,
  };
}

function parseAuthority(
  authority: string,
  hasOpcTcpScheme: boolean,
): { host: string; port: number | null; isIpv6: boolean; error: string | null } {
  if (!authority) {
    return {
      host: '',
      port: null,
      isIpv6: false,
      error: GENERIC_INVALID_ERROR,
    };
  }

  if (authority.includes('@')) {
    return {
      host: '',
      port: null,
      isIpv6: false,
      error: 'Não inclua credenciais na URL. Use a seção "Credenciais opcionais" abaixo.',
    };
  }

  // Bracketed IPv6: [::1] or [::1]:48450
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx === -1) {
      return {
        host: '',
        port: null,
        isIpv6: true,
        error: 'Endereço IPv6 incompleto: falta fechar colchetes "]".',
      };
    }

    const ipv6Host = authority.slice(1, closeIdx);
    if (!isValidIpv6(ipv6Host)) {
      return {
        host: '',
        port: null,
        isIpv6: true,
        error: `Endereço IPv6 inválido: "${ipv6Host}".`,
      };
    }

    const remainder = authority.slice(closeIdx + 1);
    if (remainder.length === 0) {
      return { host: ipv6Host, port: null, isIpv6: true, error: null };
    }

    if (!remainder.startsWith(':')) {
      return {
        host: '',
        port: null,
        isIpv6: true,
        error: GENERIC_INVALID_ERROR,
      };
    }

    const portText = remainder.slice(1);
    const port = parseStrictPort(portText);
    if (port === null) {
      return {
        host: '',
        port: null,
        isIpv6: true,
        error: `Porta inválida "${portText}". Use um número entre 1 e 65535.`,
      };
    }

    return { host: ipv6Host, port, isIpv6: true, error: null };
  }

  const colonCount = (authority.match(/:/g) ?? []).length;

  // Bracketless IPv6 (e.g. ::1 or fe80::1)
  if (colonCount >= 2) {
    if (hasOpcTcpScheme) {
      return {
        host: '',
        port: null,
        isIpv6: true,
        error: 'Em URLs opc.tcp:// com IPv6, use colchetes (ex.: opc.tcp://[::1]:48450).',
      };
    }
    if (!isValidIpv6(authority)) {
      return {
        host: '',
        port: null,
        isIpv6: true,
        error: `Endereço IPv6 inválido: "${authority}".`,
      };
    }
    return { host: authority, port: null, isIpv6: true, error: null };
  }

  // host:port
  if (colonCount === 1) {
    const [hostPart, portPart] = authority.split(':');
    if (!isValidPlainHost(hostPart)) {
      return {
        host: '',
        port: null,
        isIpv6: false,
        error: GENERIC_INVALID_ERROR,
      };
    }
    const port = parseStrictPort(portPart);
    if (port === null) {
      return {
        host: '',
        port: null,
        isIpv6: false,
        error: `Porta inválida "${portPart}". Use um número entre 1 e 65535.`,
      };
    }
    return { host: hostPart, port, isIpv6: false, error: null };
  }

  // Plain IPv4 or hostname
  if (!isValidPlainHost(authority)) {
    return {
      host: '',
      port: null,
      isIpv6: false,
      error: GENERIC_INVALID_ERROR,
    };
  }

  return { host: authority, port: null, isIpv6: false, error: null };
}

/**
 * Parses a scanner target input accepting:
 * - Plain IPv4 / IPv6 / hostname / FQDN (e.g. 192.168.10.50, ::1, plc-host-01)
 * - host:port and [ipv6]:port (e.g. plc-host-01:48450, [::1]:48450)
 * - opc.tcp://host[:port][/path] (e.g. opc.tcp://plc-host-01:48450/UA/Server)
 */
export function parseScanTarget(rawInput: string): ParsedScanTarget {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return invalidResult(GENERIC_INVALID_ERROR);
  }

  if (/\s/.test(trimmed)) {
    return invalidResult('O endereço alvo não pode conter espaços em branco.');
  }

  const schemeMatch = SCHEME_RE.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'opc.tcp') {
      return invalidResult(
        `Esquema "${scheme}://" não é suportado no scanner. Use "opc.tcp://host:porta", "host:porta" ou apenas IP/hostname.`,
        { isUnsupportedScheme: true },
      );
    }

    const afterScheme = trimmed.slice(schemeMatch[0].length);
    if (afterScheme.includes('?') || afterScheme.includes('#')) {
      return invalidResult(
        'Remova parâmetros de query ou fragmentos (? / #) do endpoint opc.tcp://.',
        { hasOpcTcpScheme: true },
      );
    }

    const slashIdx = afterScheme.indexOf('/');
    const authority = slashIdx === -1 ? afterScheme : afterScheme.slice(0, slashIdx);
    const rawPath = slashIdx === -1 ? '' : afterScheme.slice(slashIdx);

    const parsedAuth = parseAuthority(authority, true);
    if (parsedAuth.error) {
      return invalidResult(parsedAuth.error, { hasOpcTcpScheme: true });
    }

    const normalizedPath =
      rawPath.length > 1 ? rawPath.replace(/\/+$/, '') || null : null;

    const hostForUrl = parsedAuth.isIpv6 ? `[${parsedAuth.host}]` : parsedAuth.host;
    const portSuffix = parsedAuth.port !== null ? `:${parsedAuth.port}` : '';
    const requestHost = normalizedPath
      ? `opc.tcp://${hostForUrl}${portSuffix}${normalizedPath}`
      : parsedAuth.host;

    return {
      valid: true,
      host: parsedAuth.host,
      requestHost,
      port: parsedAuth.port,
      path: normalizedPath,
      hasOpcTcpScheme: true,
      isUnsupportedScheme: false,
      error: null,
    };
  }

  // Reject malformed scheme-like strings (e.g. "://foo") or stray slashes
  if (trimmed.includes('://') || trimmed.includes('/')) {
    return invalidResult(GENERIC_INVALID_ERROR);
  }

  const parsedAuth = parseAuthority(trimmed, false);
  if (parsedAuth.error) {
    return invalidResult(parsedAuth.error);
  }

  return {
    valid: true,
    host: parsedAuth.host,
    requestHost: parsedAuth.host,
    port: parsedAuth.port,
    path: null,
    hasOpcTcpScheme: false,
    isUnsupportedScheme: false,
    error: null,
  };
}

/**
 * Merges an extracted target port at the front of the OPC UA ports list, deduplicated.
 */
export function mergeUaPorts(
  extractedPort: number | null,
  configuredPorts: number[],
): number[] {
  if (extractedPort === null) {
    return [...configuredPorts];
  }
  return [extractedPort, ...configuredPorts.filter((p) => p !== extractedPort)];
}
