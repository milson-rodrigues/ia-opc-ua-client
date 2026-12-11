import type { AlarmEvent, MonitoredTagItem, ProtocolKey } from '../types/hub';
import { formatLocalIsoOffset } from './formatters';
import type { ExportedTreeNode } from './treeTraversal';

const UTF8_BOM = '\uFEFF';
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const PURE_SIGNED_NUMBER_RE = /^[+-]\d+(\.\d+)?([eE][+-]?\d+)?$/;

/**
 * Escapes a single cell according to RFC-4180 for CSV or TSV,
 * neutralizing spreadsheet formula injection while preserving pure signed numbers.
 */
export function escapeDelimitedField(
  raw: string | number | boolean | null | undefined,
  delimiter: ',' | '\t',
): string {
  let value = raw === null || raw === undefined ? '' : String(raw);
  if (FORMULA_PREFIX_RE.test(value) && !PURE_SIGNED_NUMBER_RE.test(value)) {
    value = `'${value}`;
  }
  const mustQuote =
    value.includes(delimiter) ||
    value.includes('"') ||
    value.includes('\r') ||
    value.includes('\n');

  if (!mustQuote) {
    return value;
  }

  return `"${value.replace(/"/g, '""')}"`;
}

export function buildDelimitedDocument(
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][],
  delimiter: ',' | '\t',
): string {
  const lines: string[] = [
    headers.map((h) => escapeDelimitedField(h, delimiter)).join(delimiter),
    ...rows.map((row) =>
      row.map((cell) => escapeDelimitedField(cell, delimiter)).join(delimiter),
    ),
  ];
  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`;
}

function formatExportTimestamp(
  isoUtc: string | null | undefined,
  timestampMode: 'utc' | 'local',
): string {
  if (!isoUtc) return '';
  const parsed = new Date(isoUtc);
  if (Number.isNaN(parsed.getTime())) {
    return isoUtc;
  }
  return timestampMode === 'utc'
    ? parsed.toISOString()
    : formatLocalIsoOffset(parsed);
}

export function buildMonitoringExport(
  items: MonitoredTagItem[],
  delimiter: ',' | '\t',
  timestampMode: 'utc' | 'local',
): string {
  const headers = [
    'Session',
    'Protocol',
    'Path',
    'NodeId',
    'DisplayName',
    'Value',
    'Quality',
    'StatusCode',
    'RawType',
    timestampMode === 'utc' ? 'SourceTimestampUtc' : 'SourceTimestampLocal',
    timestampMode === 'utc' ? 'ServerTimestampUtc' : 'ServerTimestampLocal',
  ];

  const rows = items.map((item) => {
    const tv = item.latestValue;
    const resolvedPath =
      item.tagPath && item.tagPath.trim().length > 0
        ? item.tagPath
        : item.displayName || item.nodeId;
    return [
      item.sessionDisplayName,
      item.protocol.toUpperCase(),
      resolvedPath,
      item.nodeId,
      tv?.displayName ?? item.displayName,
      tv?.value ?? '',
      tv?.quality ?? '',
      tv?.statusCode ?? '',
      tv?.rawType ?? '',
      formatExportTimestamp(tv?.sourceTimestampUtc, timestampMode),
      formatExportTimestamp(tv?.serverTimestampUtc, timestampMode),
    ];
  });

  return buildDelimitedDocument(headers, rows, delimiter);
}

/**
 * Builds a sanitized TSV string (no BOM) ready to paste directly into Excel or Notepad.
 * Columns: Protocolo\tServidor\tPath\tNodeId\tValor\tQualidade\tTimestamp\tTipo
 */
export function buildMonitoringClipboardTsv(
  items: MonitoredTagItem[],
  timestampMode: 'utc' | 'local',
): string {
  const headers = [
    'Protocolo',
    'Servidor',
    'Path',
    'NodeId',
    'Valor',
    'Qualidade',
    'Timestamp',
    'Tipo',
  ];

  const formatProto = (proto: ProtocolKey) => {
    switch (proto) {
      case 'opcUa':
        return 'OPC UA';
      case 'opcDa':
        return 'OPC DA';
      case 'opcAe':
        return 'OPC A&E';
    }
  };

  const rows = items.map((item) => {
    const tv = item.latestValue;
    const tsIso = tv?.sourceTimestampUtc ?? tv?.serverTimestampUtc ?? null;
    const resolvedPath =
      item.tagPath && item.tagPath.trim().length > 0
        ? item.tagPath
        : item.displayName || item.nodeId;
    return [
      formatProto(item.protocol),
      item.sessionDisplayName,
      resolvedPath,
      item.nodeId,
      tv?.value ?? '',
      tv?.quality ?? (item.paused ? 'Parado' : ''),
      formatExportTimestamp(tsIso, timestampMode),
      tv?.rawType ?? '',
    ];
  });

  const lines: string[] = [
    headers.map((h) => escapeDelimitedField(h, '\t')).join('\t'),
    ...rows.map((row) =>
      row.map((cell) => escapeDelimitedField(cell, '\t')).join('\t'),
    ),
  ];
  return lines.join('\r\n');
}

export function buildAlarmsExport(
  events: AlarmEvent[],
  timestampMode: 'utc' | 'local',
): string {
  const headers = [
    'EventId',
    'SessionId',
    'Severity',
    'EventType',
    'Area',
    'Source',
    'Condition',
    'SubCondition',
    'Active',
    'Acknowledged',
    'Quality',
    'Message',
    timestampMode === 'utc' ? 'OccurredAtUtc' : 'OccurredAtLocal',
  ];

  const rows = events.map((ev) => [
    ev.eventId,
    ev.sessionId,
    ev.severity,
    ev.eventType,
    ev.area ?? '',
    ev.source,
    ev.conditionName ?? '',
    ev.subConditionName ?? '',
    ev.active === null ? '' : ev.active ? 'true' : 'false',
    ev.acknowledged === null ? '' : ev.acknowledged ? 'true' : 'false',
    ev.quality,
    ev.message,
    formatExportTimestamp(ev.occurredAtUtc, timestampMode),
  ]);

  return buildDelimitedDocument(headers, rows, ',');
}

export function buildTreeCsvExport(
  protocol: ProtocolKey,
  serverName: string,
  nodes: ExportedTreeNode[],
): string {
  const headers = [
    'Protocol',
    'Server',
    'Path',
    'ParentPath',
    'NodeId',
    'DisplayName',
    'BrowseName',
    'NodeClass',
    'DataType',
    'AccessLevel',
    'Description',
  ];

  const protoLabel = protocol.toUpperCase();
  const rows = nodes.map((node) => {
    const fallbackLabel = node.displayName || node.browseName || node.nodeId;
    const resolvedPath =
      node.path && node.path.trim().length > 0
        ? node.path
        : node.parentPath
          ? `${node.parentPath} / ${fallbackLabel}`
          : fallbackLabel;
    return [
      protoLabel,
      serverName,
      resolvedPath,
      node.parentPath,
      node.nodeId,
      node.displayName,
      node.browseName,
      node.nodeClass,
      node.dataType ?? '',
      node.accessLevel ?? '',
      node.description ?? '',
    ];
  });

  return buildDelimitedDocument(headers, rows, ',');
}

export interface TreeJsonExportPayload {
  exportedAt: string;
  protocol: ProtocolKey;
  serverName: string;
  rootNodeId: string | null;
  truncated: boolean;
  totalNodes: number;
  nodes: ExportedTreeNode[];
}

export function buildTreeJsonExport(params: {
  protocol: ProtocolKey;
  serverName: string;
  rootNodeId: string | null;
  truncated: boolean;
  nodes: ExportedTreeNode[];
  exportedAt?: string;
}): string {
  const payload: TreeJsonExportPayload = {
    exportedAt: params.exportedAt ?? new Date().toISOString(),
    protocol: params.protocol,
    serverName: params.serverName,
    rootNodeId: params.rootNodeId,
    truncated: params.truncated,
    totalNodes: params.nodes.length,
    nodes: params.nodes,
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function triggerTextDownload(
  content: string,
  fileName: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  triggerBlobDownload(blob, fileName);
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(arrayBufferToBase64(reader.result));
      } else {
        reject(new Error('Falha ao ler conteúdo binário do arquivo.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Não foi possível ler o arquivo selecionado.'));
    };
    reader.readAsArrayBuffer(file);
  });
}
