import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BellRing,
  Box,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  FileJson,
  Folder,
  FolderPlus,
  FolderTree,
  Info,
  Layers,
  ListPlus,
  Loader2,
  MoreVertical,
  Plus,
  RefreshCw,
  Search,
  Server,
  Tag,
  Unplug,
  X,
} from 'lucide-react';
import {
  browseNodes,
  HubApiError,
  readTags,
} from '../api/hubClient';
import { ContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import type {
  BrowseNode,
  BrowseNodeClass,
  ServerSession,
  TagValue,
} from '../types/hub';
import {
  buildTreeCsvExport,
  buildTreeJsonExport,
  triggerTextDownload,
} from '../utils/exportData';
import { formatUtcTimestamp } from '../utils/formatters';
import {
  getQualityMeta,
  getSessionStateBadge,
  PROTOCOL_META,
} from '../utils/protocolMeta';
import {
  browseAllDirectChildren,
  collectRecursiveMonitorableTags,
  collectRecursiveTreeNodes,
  isContainerNode,
  isMonitorableTagNode,
  MAX_DEEP_SEARCH_DEPTH,
  MAX_DEEP_SEARCH_FOLDERS,
  MAX_EXPORT_DEPTH,
  MAX_EXPORT_NODES,
  MAX_RECURSIVE_MONITOR_DEPTH,
  MAX_RECURSIVE_MONITOR_TAGS,
} from '../utils/treeTraversal';

interface ExplorerViewProps {
  sessions: ServerSession[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string | null) => void;
  onRefreshSessions: () => Promise<void>;
  onDisconnectSession: (sessionId: string) => Promise<void>;
  onOpenConnectModal: () => void;
  onMonitorNode: (
    session: ServerSession,
    node: BrowseNode,
    tagPath?: string,
  ) => Promise<{ addedCount: number; totalCount: number; isRunning: boolean }>;
  onMonitorNodesBatch: (
    session: ServerSession,
    nodes: (BrowseNode & { tagPath?: string })[],
  ) => Promise<{ addedCount: number; totalCount: number; isRunning: boolean }>;
  onSubscribeAlarmArea: (session: ServerSession, area: string) => Promise<void>;
  onRecordTagValues: (values: TagValue[]) => void;
  onNavigateToMonitoring: () => void;
  onNavigateToAlarms: () => void;
}

interface TreeBranchState {
  nodes: BrowseNode[];
  continuationPoint: string | null;
  loading: boolean;
  error: string | null;
  diagnosticMessage: string | null;
}

interface ActionFeedback {
  type: 'ok' | 'warn' | 'danger';
  message: string;
  showMonitoringLink?: boolean;
}

type ActiveContextMenu =
  | {
      kind: 'node';
      x: number;
      y: number;
      session: ServerSession;
      node: BrowseNode;
    }
  | {
      kind: 'server';
      x: number;
      y: number;
      session: ServerSession;
    };

const ROOT_KEY = '__ROOT__';

function getNodeIcon(nodeClass: BrowseNodeClass) {
  switch (nodeClass) {
    case 'folder':
    case 'branch':
    case 'area':
      return Folder;
    case 'variable':
    case 'leaf':
      return Tag;
    case 'source':
      return BellRing;
    default:
      return Box;
  }
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.slice(0, 48) || 'opc-tree';
}

export function ExplorerView({
  sessions,
  selectedSessionId,
  onSelectSession,
  onRefreshSessions,
  onDisconnectSession,
  onOpenConnectModal,
  onMonitorNode,
  onMonitorNodesBatch,
  onSubscribeAlarmArea,
  onRecordTagValues,
  onNavigateToMonitoring,
  onNavigateToAlarms,
}: ExplorerViewProps) {
  const [refreshingSessions, setRefreshingSessions] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [branches, setBranches] = useState<Record<string, TreeBranchState>>({});
  const branchesRef = useRef<Record<string, TreeBranchState>>(branches);
  branchesRef.current = branches;
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [selectedNode, setSelectedNode] = useState<BrowseNode | null>(null);
  const [filterText, setFilterText] = useState('');

  const [deepSearchRunning, setDeepSearchRunning] = useState(false);
  const [deepSearchProgress, setDeepSearchProgress] = useState<string | null>(null);
  const deepSearchAbortRef = useRef<AbortController | null>(null);

  const [readingNode, setReadingNode] = useState(false);
  const [subscribingNode, setSubscribingNode] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<string | null>(null);
  const [lastReadValue, setLastReadValue] = useState<TagValue | null>(null);
  const [actionFeedback, setActionFeedback] = useState<ActionFeedback | null>(
    null,
  );
  const [globalFeedback, setGlobalFeedback] = useState<ActionFeedback | null>(
    null,
  );
  const [contextMenu, setContextMenu] = useState<ActiveContextMenu | null>(null);
  const handleCloseContextMenu = useCallback(() => setContextMenu(null), []);

  const selectedSession = useMemo(
    () => sessions.find((s) => s.sessionId === selectedSessionId) ?? null,
    [sessions, selectedSessionId],
  );

  // Auto-select first session if current selection is absent
  useEffect(() => {
    if (!selectedSessionId && sessions.length > 0) {
      onSelectSession(sessions[0].sessionId);
    } else if (
      selectedSessionId &&
      sessions.length > 0 &&
      !sessions.some((s) => s.sessionId === selectedSessionId)
    ) {
      onSelectSession(sessions[0].sessionId);
    }
  }, [sessions, selectedSessionId, onSelectSession]);

  const loadBranch = useCallback(
    async (
      sessionId: string,
      parentNodeId: string | null,
      continuationPoint: string | null = null,
      append = false,
    ) => {
      const key = parentNodeId ?? ROOT_KEY;
      setBranches((prev) => ({
        ...prev,
        [key]: {
          nodes: append ? prev[key]?.nodes ?? [] : [],
          continuationPoint: prev[key]?.continuationPoint ?? null,
          loading: true,
          error: null,
          diagnosticMessage: prev[key]?.diagnosticMessage ?? null,
        },
      }));

      try {
        const res = await browseNodes({
          sessionId,
          nodeId: parentNodeId,
          maxResults: 200,
          continuationPoint,
        });
        setBranches((prev) => ({
          ...prev,
          [key]: {
            nodes: append
              ? [...(prev[key]?.nodes ?? []), ...res.nodes]
              : res.nodes,
            continuationPoint: res.continuationPoint ?? null,
            loading: false,
            error: null,
            diagnosticMessage: res.diagnosticMessage ?? null,
          },
        }));
      } catch (error) {
        const msg =
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao navegar nós no servidor OPC.';
        setBranches((prev) => ({
          ...prev,
          [key]: {
            nodes: prev[key]?.nodes ?? [],
            continuationPoint: prev[key]?.continuationPoint ?? null,
            loading: false,
            error: msg,
            diagnosticMessage: prev[key]?.diagnosticMessage ?? null,
          },
        }));
      }
    },
    [],
  );

  // Reset tree and load root when selectedSessionId changes
  useEffect(() => {
    deepSearchAbortRef.current?.abort();
    deepSearchAbortRef.current = null;
    setDeepSearchRunning(false);
    setDeepSearchProgress(null);

    setBranches({});
    setExpandedKeys({});
    setSelectedNode(null);
    setLastReadValue(null);
    setActionFeedback(null);
    setFilterText('');
    setContextMenu(null);

    if (selectedSessionId) {
      void loadBranch(selectedSessionId, null);
    }
  }, [selectedSessionId, loadBranch]);

  useEffect(() => {
    return () => {
      deepSearchAbortRef.current?.abort();
    };
  }, []);

  // Build hierarchical path maps for all loaded nodes (for Path column in Monitoring & Export)
  const { nodePathById, nodeParentPathById } = useMemo(() => {
    const pathMap = new Map<string, string>();
    const parentMap = new Map<string, string>();
    const visited = new Set<string>();

    const walk = (parentKey: string, ancestorSegments: string[]) => {
      const branch = branches[parentKey];
      if (!branch) return;
      for (const node of branch.nodes) {
        if (visited.has(node.nodeId)) continue;
        visited.add(node.nodeId);
        const label = node.displayName || node.browseName || node.nodeId;
        const fullSegments = [...ancestorSegments, label];
        pathMap.set(node.nodeId, fullSegments.join(' / '));
        parentMap.set(node.nodeId, ancestorSegments.join('/'));
        if (branches[node.nodeId]) {
          walk(node.nodeId, fullSegments);
        }
      }
    };

    walk(ROOT_KEY, []);
    return { nodePathById: pathMap, nodeParentPathById: parentMap };
  }, [branches]);

  const handleToggleExpand = (node: BrowseNode) => {
    if (!selectedSessionId || !node.hasChildren) return;
    const isExpanded = Boolean(expandedKeys[node.nodeId]);
    if (isExpanded) {
      setExpandedKeys((prev) => ({ ...prev, [node.nodeId]: false }));
      return;
    }
    setExpandedKeys((prev) => ({ ...prev, [node.nodeId]: true }));
    if (!branches[node.nodeId]) {
      void loadBranch(selectedSessionId, node.nodeId);
    }
  };

  const handleRefreshSessionsClick = async () => {
    setRefreshingSessions(true);
    setSessionError(null);
    try {
      await onRefreshSessions();
    } catch (error) {
      setSessionError(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Erro ao atualizar lista de sessões.',
      );
    } finally {
      setRefreshingSessions(false);
    }
  };

  const handleDisconnectClick = async (sessionId: string) => {
    setDisconnectingId(sessionId);
    setSessionError(null);
    try {
      await onDisconnectSession(sessionId);
    } catch (error) {
      setSessionError(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao desconectar sessão.',
      );
    } finally {
      setDisconnectingId(null);
    }
  };

  const handleReloadServerTree = (session: ServerSession) => {
    setGlobalFeedback(null);
    if (session.sessionId !== selectedSessionId) {
      onSelectSession(session.sessionId);
      return;
    }
    deepSearchAbortRef.current?.abort();
    deepSearchAbortRef.current = null;
    setDeepSearchRunning(false);
    setDeepSearchProgress(null);

    setBranches({});
    setExpandedKeys({});
    setSelectedNode(null);
    setLastReadValue(null);
    setActionFeedback(null);
    void loadBranch(session.sessionId, null);
  };

  const handleReadNodeNow = async (session: ServerSession, node: BrowseNode) => {
    setSelectedNode(node);
    setReadingNode(true);
    setActionFeedback(null);
    try {
      const values = await readTags({
        sessionId: session.sessionId,
        nodeIds: [node.nodeId],
      });
      if (values.length > 0) {
        setLastReadValue(values[0]);
        onRecordTagValues(values);
        setActionFeedback({
          type: 'ok',
          message: `Leitura concluída (${values[0].quality.toUpperCase()}).`,
        });
      } else {
        setActionFeedback({
          type: 'danger',
          message: 'O servidor não retornou valor para este nó.',
        });
      }
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao ler valor do nó.',
      });
    } finally {
      setReadingNode(false);
    }
  };

  const handleMonitorSingleNode = async (
    session: ServerSession,
    node: BrowseNode,
  ) => {
    setSelectedNode(node);
    if (!isMonitorableTagNode(node)) {
      setActionFeedback({
        type: 'warn',
        message: isContainerNode(node)
          ? 'Pastas não podem ser adicionadas como tag individual. Use "Monitorar filhos diretos" ou "Monitorar pasta recursivamente".'
          : `Nós do tipo "${node.nodeClass}" sem valor de leitura não podem ser monitorados como tag.`,
      });
      return;
    }
    setSubscribingNode(true);
    setActionFeedback(null);
    try {
      const tagPath =
        nodePathById.get(node.nodeId) ||
        node.displayName ||
        node.browseName ||
        node.nodeId;
      const { isRunning } = await onMonitorNode(session, node, tagPath);
      setActionFeedback({
        type: 'ok',
        message: isRunning
          ? `Tag "${node.displayName || node.nodeId}" adicionada ao Monitoramento (Lendo em tempo real).`
          : `Tag "${node.displayName || node.nodeId}" adicionada ao Monitoramento (Parado — clique em Iniciar para ler).`,
        showMonitoringLink: true,
      });
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao adicionar tag ao monitoramento.',
      });
    } finally {
      setSubscribingNode(false);
    }
  };

  const getOrLoadDirectChildren = async (
    session: ServerSession,
    node: BrowseNode,
  ): Promise<BrowseNode[]> => {
    const cached = branches[node.nodeId];
    if (
      session.sessionId === selectedSessionId &&
      cached &&
      !cached.loading &&
      !cached.error &&
      cached.continuationPoint === null
    ) {
      return cached.nodes;
    }

    const children = await browseAllDirectChildren(
      browseNodes,
      session.sessionId,
      node.nodeId,
    );

    if (session.sessionId === selectedSessionId) {
      setBranches((prev) => ({
        ...prev,
        [node.nodeId]: {
          nodes: children,
          continuationPoint: null,
          loading: false,
          error: null,
          diagnosticMessage: null,
        },
      }));
    }

    return children;
  };

  const handleMonitorDirectChildren = async (
    session: ServerSession,
    node: BrowseNode,
  ) => {
    setSelectedNode(node);
    setSubscribingNode(true);
    setBulkProgress(`Buscando filhos diretos de "${node.displayName || node.nodeId}"…`);
    setActionFeedback(null);
    try {
      const children = await getOrLoadDirectChildren(session, node);
      const tagChildren = children.filter(isMonitorableTagNode);

      if (tagChildren.length === 0) {
        setActionFeedback({
          type: 'warn',
          message: `Nenhuma tag direta encontrada em "${node.displayName || node.nodeId}". Use "Monitorar pasta recursivamente" se as tags estiverem em subpastas.`,
        });
        return;
      }

      const parentPath =
        nodePathById.get(node.nodeId) ||
        node.displayName ||
        node.browseName ||
        node.nodeId;
      const taggedChildren = tagChildren.map((child) => ({
        ...child,
        tagPath: `${parentPath} / ${child.displayName || child.browseName || child.nodeId}`,
      }));

      const { addedCount, totalCount, isRunning } = await onMonitorNodesBatch(
        session,
        taggedChildren,
      );
      const suffix =
        addedCount < totalCount
          ? ` (${totalCount - addedCount} já na lista)`
          : '';
      const modeHint = isRunning
        ? 'Lendo em tempo real'
        : 'Parado — clique em Iniciar para ler';
      setActionFeedback({
        type: 'ok',
        message: `${addedCount} tag(s) direta(s) adicionada(s) ao Monitoramento (${modeHint})${suffix}.`,
        showMonitoringLink: true,
      });
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao monitorar filhos diretos da pasta.',
      });
    } finally {
      setSubscribingNode(false);
      setBulkProgress(null);
    }
  };

  const handleMonitorRecursive = async (
    session: ServerSession,
    node: BrowseNode,
  ) => {
    setSelectedNode(node);
    setSubscribingNode(true);
    setBulkProgress(`Percorrendo subpastas de "${node.displayName || node.nodeId}"…`);
    setActionFeedback(null);
    try {
      const rootPath =
        nodePathById.get(node.nodeId) ||
        node.displayName ||
        node.browseName ||
        node.nodeId;
      const result = await collectRecursiveMonitorableTags({
        fetcher: browseNodes,
        sessionId: session.sessionId,
        rootNode: node,
        rootPath,
        maxTags: MAX_RECURSIVE_MONITOR_TAGS,
        maxDepth: MAX_RECURSIVE_MONITOR_DEPTH,
        onProgress: ({ visitedFolders, foundTags }) => {
          setBulkProgress(
            `Percorrendo subpastas… (${visitedFolders} pasta(s) · ${foundTags} tag(s))`,
          );
        },
      });

      if (result.tags.length === 0) {
        setActionFeedback({
          type: 'warn',
          message: `Nenhuma tag monitorável encontrada em "${node.displayName || node.nodeId}" ou suas subpastas.`,
        });
        return;
      }

      const { addedCount, totalCount, isRunning } = await onMonitorNodesBatch(
        session,
        result.tags,
      );

      const truncationNote = result.truncated
        ? ` Aviso: varredura limitada ao máximo seguro (${MAX_RECURSIVE_MONITOR_TAGS} tags / profundidade ${MAX_RECURSIVE_MONITOR_DEPTH}).`
        : '';
      const modeHint = isRunning
        ? 'Lendo em tempo real'
        : 'Parado — clique em Iniciar para ler';
      setActionFeedback({
        type: result.truncated ? 'warn' : 'ok',
        message: `${addedCount} tag(s) adicionada(s) ao Monitoramento (${modeHint}) — ${totalCount} encontrada(s) em ${result.visitedFolders} pasta(s).${truncationNote}`,
        showMonitoringLink: true,
      });
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao monitorar pasta recursivamente.',
      });
    } finally {
      setSubscribingNode(false);
      setBulkProgress(null);
    }
  };

  const handleReadDirectChildren = async (
    session: ServerSession,
    node: BrowseNode,
  ) => {
    setSelectedNode(node);
    setReadingNode(true);
    setBulkProgress(`Lendo filhos diretos de "${node.displayName || node.nodeId}"…`);
    setActionFeedback(null);
    try {
      const children = await getOrLoadDirectChildren(session, node);
      const tagChildren = children.filter(isMonitorableTagNode);

      if (tagChildren.length === 0) {
        setActionFeedback({
          type: 'warn',
          message: `Nenhuma tag direta encontrada em "${node.displayName || node.nodeId}" para leitura.`,
        });
        return;
      }

      const values = await readTags({
        sessionId: session.sessionId,
        nodeIds: tagChildren.map((t) => t.nodeId),
      });

      if (values.length > 0) {
        setLastReadValue(values[0]);
        onRecordTagValues(values);
        const goodCount = values.filter((v) => v.quality === 'good').length;
        setActionFeedback({
          type: 'ok',
          message: `Leitura em lote concluída: ${values.length} tag(s) lida(s) (${goodCount} Good).`,
        });
      } else {
        setActionFeedback({
          type: 'warn',
          message: 'O servidor não retornou valores para as tags filhas.',
        });
      }
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao ler filhos diretos da pasta.',
      });
    } finally {
      setReadingNode(false);
      setBulkProgress(null);
    }
  };

  const handleExportTree = async (
    session: ServerSession,
    rootNode: BrowseNode | null,
    format: 'csv' | 'json',
    targetBanner: 'node' | 'global',
  ) => {
    const serverName = session.displayName || session.endpointOrProgId;
    const scopeLabel = rootNode
      ? rootNode.displayName || rootNode.nodeId
      : serverName;

    setBulkProgress(`Exportando nós de "${scopeLabel}" (${format.toUpperCase()})…`);
    if (targetBanner === 'node') {
      setActionFeedback(null);
    } else {
      setGlobalFeedback(null);
    }

    try {
      const rootParentPath = rootNode
        ? (nodeParentPathById.get(rootNode.nodeId) ?? '')
        : '';
      const result = await collectRecursiveTreeNodes({
        fetcher: browseNodes,
        sessionId: session.sessionId,
        rootNode,
        rootParentPath,
        maxNodes: MAX_EXPORT_NODES,
        maxDepth: MAX_EXPORT_DEPTH,
        onProgress: ({ visitedFolders, collectedNodes }) => {
          setBulkProgress(
            `Exportando "${scopeLabel}"… (${visitedFolders} pasta(s) · ${collectedNodes} nó(s))`,
          );
        },
      });

      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const baseName = `ia-opc-tree-${sanitizeFileSegment(scopeLabel)}-${stamp}`;

      if (format === 'csv') {
        const csv = buildTreeCsvExport(session.protocol, serverName, result.nodes);
        triggerTextDownload(csv, `${baseName}.csv`, 'text/csv;charset=utf-8');
      } else {
        const json = buildTreeJsonExport({
          protocol: session.protocol,
          serverName,
          rootNodeId: rootNode?.nodeId ?? null,
          truncated: result.truncated,
          nodes: result.nodes,
        });
        triggerTextDownload(
          json,
          `${baseName}.json`,
          'application/json;charset=utf-8',
        );
      }

      const truncationNote = result.truncated
        ? ` Aviso: exportação truncada no limite seguro (${MAX_EXPORT_NODES} nós / profundidade ${MAX_EXPORT_DEPTH}).`
        : '';

      const feedback: ActionFeedback = {
        type: result.truncated ? 'warn' : 'ok',
        message: `Exportação ${format.toUpperCase()} concluída (${result.nodes.length} nó(s)).${truncationNote}`,
      };
      if (targetBanner === 'node') {
        setActionFeedback(feedback);
      } else {
        setGlobalFeedback(feedback);
      }
    } catch (error) {
      const feedback: ActionFeedback = {
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : `Falha ao exportar árvore (${format.toUpperCase()}).`,
      };
      if (targetBanner === 'node') {
        setActionFeedback(feedback);
      } else {
        setGlobalFeedback(feedback);
      }
    } finally {
      setBulkProgress(null);
    }
  };

  const handleCopyNodeId = async (node: BrowseNode) => {
    setSelectedNode(node);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(node.nodeId);
      }
      setActionFeedback({
        type: 'ok',
        message: `NodeId "${node.nodeId}" copiado para a área de transferência.`,
      });
    } catch {
      setActionFeedback({
        type: 'warn',
        message: `Não foi possível copiar automaticamente. NodeId: ${node.nodeId}`,
      });
    }
  };

  const handleSubscribeAe = async (session: ServerSession, node: BrowseNode) => {
    setSelectedNode(node);
    setSubscribingNode(true);
    setActionFeedback(null);
    try {
      await onSubscribeAlarmArea(session, node.nodeId || node.displayName);
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao assinar área A&E.',
      });
    } finally {
      setSubscribingNode(false);
    }
  };

  const busyBulk = Boolean(bulkProgress);

  const contextMenuItems = useMemo<ContextMenuItem[]>(() => {
    if (!contextMenu) return [];

    if (contextMenu.kind === 'server') {
      const { session } = contextMenu;
      return [
        {
          id: 'server-export-csv',
          label: 'Exportar árvore do servidor (CSV)',
          icon: Download,
          disabled: busyBulk,
          onSelect: () => void handleExportTree(session, null, 'csv', 'global'),
        },
        {
          id: 'server-export-json',
          label: 'Exportar árvore do servidor (JSON)',
          icon: FileJson,
          disabled: busyBulk,
          onSelect: () => void handleExportTree(session, null, 'json', 'global'),
        },
        {
          id: 'server-reload',
          label: 'Recarregar árvore',
          icon: RefreshCw,
          dividerBefore: true,
          onSelect: () => handleReloadServerTree(session),
        },
        {
          id: 'server-disconnect',
          label: 'Desconectar servidor',
          icon: Unplug,
          danger: true,
          dividerBefore: true,
          disabled: disconnectingId === session.sessionId,
          onSelect: () => void handleDisconnectClick(session.sessionId),
        },
      ];
    }

    const { session, node } = contextMenu;

    if (session.protocol === 'opcAe') {
      return [
        {
          id: 'ae-subscribe',
          label: 'Assinar área A&E',
          icon: BellRing,
          disabled: subscribingNode || busyBulk,
          onSelect: () => void handleSubscribeAe(session, node),
        },
        {
          id: 'ae-export-csv',
          label: 'Exportar áreas/fontes (CSV)',
          icon: Download,
          dividerBefore: true,
          disabled: busyBulk,
          onSelect: () => void handleExportTree(session, node, 'csv', 'node'),
        },
        {
          id: 'ae-export-json',
          label: 'Exportar áreas/fontes (JSON)',
          icon: FileJson,
          disabled: busyBulk,
          onSelect: () => void handleExportTree(session, node, 'json', 'node'),
        },
        {
          id: 'node-copy-id',
          label: 'Copiar NodeId / ItemId',
          icon: Copy,
          dividerBefore: true,
          onSelect: () => void handleCopyNodeId(node),
        },
      ];
    }

    const container = isContainerNode(node);
    const monitorableTag = isMonitorableTagNode(node);

    if (container) {
      const items: ContextMenuItem[] = [];
      if (monitorableTag) {
        items.push(
          {
            id: 'node-monitor-single',
            label: 'Monitorar em tempo real',
            icon: Activity,
            disabled: subscribingNode || readingNode || busyBulk,
            onSelect: () => void handleMonitorSingleNode(session, node),
          },
          {
            id: 'node-read-single',
            label: 'Ler valor agora',
            icon: Eye,
            disabled: readingNode || subscribingNode || busyBulk,
            onSelect: () => void handleReadNodeNow(session, node),
          },
        );
      }

      items.push(
        {
          id: 'folder-monitor-direct',
          label: 'Monitorar filhos diretos (tags)',
          icon: ListPlus,
          dividerBefore: monitorableTag,
          disabled: subscribingNode || readingNode || busyBulk,
          onSelect: () => void handleMonitorDirectChildren(session, node),
        },
        {
          id: 'folder-monitor-recursive',
          label: 'Monitorar pasta recursivamente (todos os filhos)',
          icon: FolderPlus,
          disabled: subscribingNode || readingNode || busyBulk,
          onSelect: () => void handleMonitorRecursive(session, node),
        },
        {
          id: 'folder-read-direct',
          label: 'Ler filhos agora',
          icon: Eye,
          disabled: readingNode || subscribingNode || busyBulk,
          onSelect: () => void handleReadDirectChildren(session, node),
        },
        {
          id: 'folder-export-csv',
          label: 'Exportar nó e filhos (CSV)',
          icon: Download,
          dividerBefore: true,
          disabled: busyBulk,
          onSelect: () => void handleExportTree(session, node, 'csv', 'node'),
        },
        {
          id: 'folder-export-json',
          label: 'Exportar nó e filhos (JSON)',
          icon: FileJson,
          disabled: busyBulk,
          onSelect: () => void handleExportTree(session, node, 'json', 'node'),
        },
        {
          id: 'node-copy-id',
          label: 'Copiar NodeId / ItemId',
          icon: Copy,
          dividerBefore: true,
          onSelect: () => void handleCopyNodeId(node),
        },
      );
      return items;
    }

    if (!isMonitorableTagNode(node)) {
      return [
        {
          id: 'leaf-copy-id',
          label: 'Copiar NodeId / ItemId',
          icon: Copy,
          onSelect: () => void handleCopyNodeId(node),
        },
      ];
    }

    return [
      {
        id: 'leaf-monitor',
        label: 'Monitorar em tempo real',
        icon: Activity,
        disabled: subscribingNode || readingNode || busyBulk,
        onSelect: () => void handleMonitorSingleNode(session, node),
      },
      {
        id: 'leaf-read',
        label: 'Ler valor agora',
        icon: Eye,
        disabled: readingNode || subscribingNode || busyBulk,
        onSelect: () => void handleReadNodeNow(session, node),
      },
      {
        id: 'leaf-copy-id',
        label: 'Copiar NodeId / ItemId',
        icon: Copy,
        dividerBefore: true,
        onSelect: () => void handleCopyNodeId(node),
      },
    ];
  }, [contextMenu, busyBulk, disconnectingId, subscribingNode, readingNode]);

  const normalizedFilter = filterText.trim().toLowerCase();

  // Recursive instant filter across ALL cached branches (including collapsed folders)
  const filterAnalysis = useMemo(() => {
    if (!normalizedFilter) {
      return null;
    }

    const visibleIds = new Set<string>();
    const directMatchIds = new Set<string>();
    const autoExpandIds = new Set<string>();
    const activeStack = new Set<string>();

    const evaluateBranch = (parentKey: string): boolean => {
      const branch = branches[parentKey];
      if (!branch) return false;
      let branchHasMatch = false;

      for (const node of branch.nodes) {
        if (activeStack.has(node.nodeId)) continue;
        const text =
          `${node.displayName} ${node.nodeId} ${node.browseName}`.toLowerCase();
        const selfMatches = text.includes(normalizedFilter);

        activeStack.add(node.nodeId);
        const childMatched = branches[node.nodeId]
          ? evaluateBranch(node.nodeId)
          : false;
        activeStack.delete(node.nodeId);

        if (selfMatches) {
          directMatchIds.add(node.nodeId);
        }
        if (childMatched) {
          autoExpandIds.add(node.nodeId);
        }
        if (selfMatches || childMatched) {
          visibleIds.add(node.nodeId);
          branchHasMatch = true;
        }
      }

      return branchHasMatch;
    };

    evaluateBranch(ROOT_KEY);

    return {
      visibleIds,
      directMatchIds,
      autoExpandIds,
      matchCount: directMatchIds.size,
    };
  }, [branches, normalizedFilter]);

  const handleCancelDeepSearch = useCallback(() => {
    deepSearchAbortRef.current?.abort();
  }, []);

  const handleDeepSearch = useCallback(async () => {
    if (!selectedSessionId || deepSearchRunning) return;
    const term = filterText.trim();
    if (!term) return;

    const controller = new AbortController();
    deepSearchAbortRef.current = controller;
    setDeepSearchRunning(true);
    setDeepSearchProgress('Buscando nos filhos (0 pastas)…');

    const visited = new Set<string>();
    const snapshot: Record<string, TreeBranchState> = { ...branchesRef.current };
    const queue: { nodeId: string; depth: number }[] = [];

    // Seed queue from root nodes
    const rootNodes = snapshot[ROOT_KEY]?.nodes ?? [];
    for (const node of rootNodes) {
      if (isContainerNode(node) && !visited.has(node.nodeId)) {
        visited.add(node.nodeId);
        queue.push({ nodeId: node.nodeId, depth: 0 });
      }
    }

    let fetchedFolders = 0;

    try {
      while (
        queue.length > 0 &&
        fetchedFolders < MAX_DEEP_SEARCH_FOLDERS &&
        !controller.signal.aborted
      ) {
        const current = queue.shift()!;
        const existing = snapshot[current.nodeId];

        let children: BrowseNode[];
        if (
          existing &&
          !existing.loading &&
          !existing.error &&
          existing.continuationPoint === null
        ) {
          children = existing.nodes;
        } else {
          fetchedFolders += 1;
          setDeepSearchProgress(
            `Buscando nos filhos… (${fetchedFolders} pasta${fetchedFolders === 1 ? '' : 's'})`,
          );
          try {
            children = await browseAllDirectChildren(
              browseNodes,
              selectedSessionId,
              current.nodeId,
              controller.signal,
            );
          } catch {
            continue;
          }
          if (controller.signal.aborted) break;

          const nextBranch: TreeBranchState = {
            nodes: children,
            continuationPoint: null,
            loading: false,
            error: null,
            diagnosticMessage: null,
          };
          snapshot[current.nodeId] = nextBranch;
          setBranches((prev) => ({
            ...prev,
            [current.nodeId]: nextBranch,
          }));
        }

        if (current.depth + 1 < MAX_DEEP_SEARCH_DEPTH) {
          for (const child of children) {
            if (isContainerNode(child) && !visited.has(child.nodeId)) {
              visited.add(child.nodeId);
              queue.push({ nodeId: child.nodeId, depth: current.depth + 1 });
            }
          }
        }
      }
    } finally {
      if (deepSearchAbortRef.current === controller) {
        deepSearchAbortRef.current = null;
        setDeepSearchRunning(false);
        setDeepSearchProgress(null);
      }
    }
  }, [selectedSessionId, deepSearchRunning, filterText]);

  const renderTreeLevel = (parentKey: string, depth: number) => {
    const branch = branches[parentKey];
    if (!branch) return null;

    const visibleNodes = filterAnalysis
      ? branch.nodes.filter((n) => filterAnalysis.visibleIds.has(n.nodeId))
      : branch.nodes;

    return (
      <>
        {visibleNodes.map((node) => {
          const Icon = getNodeIcon(node.nodeClass);
          const isExpanded = Boolean(
            expandedKeys[node.nodeId] ||
              filterAnalysis?.autoExpandIds.has(node.nodeId),
          );
          const isSelected = selectedNode?.nodeId === node.nodeId;
          const childBranch = branches[node.nodeId];

          return (
            <li key={`${parentKey}-${node.nodeId}`}>
              <div
                className={`tree-row ${isSelected ? 'tree-row--selected' : ''}`}
                style={{ paddingLeft: `${depth * 18 + 4}px` }}
                onContextMenu={(event) => {
                  if (!selectedSession) return;
                  event.preventDefault();
                  setSelectedNode(node);
                  setContextMenu({
                    kind: 'node',
                    x: event.clientX,
                    y: event.clientY,
                    session: selectedSession,
                    node,
                  });
                }}
              >
                {node.hasChildren ? (
                  <button
                    type="button"
                    className="tree-expand-btn"
                    onClick={() => handleToggleExpand(node)}
                    aria-label={
                      isExpanded
                        ? `Recolher ${node.displayName}`
                        : `Expandir ${node.displayName}`
                    }
                    aria-expanded={isExpanded}
                  >
                    {childBranch?.loading ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : isExpanded ? (
                      <ChevronDown size={14} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={14} aria-hidden="true" />
                    )}
                  </button>
                ) : (
                  <span className="tree-expand-spacer" aria-hidden="true" />
                )}

                <button
                  type="button"
                  className="tree-node-btn"
                  onClick={() => {
                    setSelectedNode(node);
                    setLastReadValue(null);
                    setActionFeedback(null);
                  }}
                >
                  <span className="tree-node-main">
                    <Icon size={14} style={{ flexShrink: 0 }} aria-hidden="true" />
                    <span className="tree-node-label" title={node.nodeId}>
                      {node.displayName || node.browseName || node.nodeId}
                    </span>
                  </span>
                  <span className="tree-node-class">
                    {node.dataType || node.nodeClass}
                  </span>
                </button>
              </div>

              {isExpanded && childBranch?.error && (
                <div
                  className="field-error"
                  style={{
                    paddingLeft: `${(depth + 1) * 18 + 12}px`,
                    margin: '4px 0',
                  }}
                  role="alert"
                >
                  <AlertCircle size={13} aria-hidden="true" />
                  <span>{childBranch.error}</span>
                </div>
              )}

              {isExpanded &&
                childBranch &&
                !childBranch.loading &&
                childBranch.nodes.length > 0 && (
                  <ul
                    className="nav-list"
                    role="group"
                    aria-label={`Filhos de ${node.displayName}`}
                  >
                    {renderTreeLevel(node.nodeId, depth + 1)}
                  </ul>
                )}
            </li>
          );
        })}

        {branch.continuationPoint && selectedSessionId && (
          <li style={{ paddingLeft: `${depth * 18 + 32}px`, marginTop: 4 }}>
            <button
              type="button"
              className="btn btn--sm"
              disabled={branch.loading}
              onClick={() =>
                void loadBranch(
                  selectedSessionId,
                  parentKey === ROOT_KEY ? null : parentKey,
                  branch.continuationPoint,
                  true,
                )
              }
            >
              {branch.loading ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : null}
              <span>Carregar mais nós…</span>
            </button>
          </li>
        )}
      </>
    );
  };

  const rootBranch = branches[ROOT_KEY];
  const qualityMeta = lastReadValue
    ? getQualityMeta(lastReadValue.quality)
    : null;
  const selectedIsContainer = selectedNode ? isContainerNode(selectedNode) : false;
  const selectedIsMonitorable = selectedNode
    ? isMonitorableTagNode(selectedNode)
    : false;

  const getBannerClass = (type: ActionFeedback['type']) => {
    switch (type) {
      case 'danger':
        return 'notice-banner notice-banner--danger';
      case 'warn':
        return 'notice-banner notice-banner--warn';
      case 'ok':
      default:
        return 'notice-banner notice-banner--info';
    }
  };

  return (
    <section
      className="view-sticky-shell"
      aria-labelledby="explorer-heading"
    >
      <div className="view-header">
        <h1 id="explorer-heading" className="view-title">
          Servidores &amp; Explorer
        </h1>
        <div className="view-actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void handleRefreshSessionsClick()}
            disabled={refreshingSessions}
          >
            {refreshingSessions ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>Atualizar sessões</span>
          </button>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={onOpenConnectModal}
          >
            <Plus size={14} aria-hidden="true" />
            <span>Nova conexão</span>
          </button>
        </div>
      </div>

      {sessionError && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{sessionError}</span>
        </div>
      )}

      {bulkProgress && (
        <div className="notice-banner notice-banner--info" role="status" aria-live="polite">
          <Loader2 size={16} className="spin" style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{bulkProgress}</span>
        </div>
      )}

      {globalFeedback && (
        <div
          className={getBannerClass(globalFeedback.type)}
          role={globalFeedback.type === 'danger' ? 'alert' : 'status'}
        >
          <span>{globalFeedback.message}</span>
        </div>
      )}

      <div className="explorer-grid">
        {/* Column 1: Connected Sessions */}
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Server size={14} aria-hidden="true" />
              <span>Servidores</span>
            </h2>
            <span className="badge badge--neutral">{sessions.length}</span>
          </div>

          {sessions.length === 0 ? (
            <div className="empty-state">
              <span className="empty-state-icon" aria-hidden="true">
                <Server size={18} />
              </span>
              <h3 className="empty-state-title">Sem conexões ativas</h3>
              <p className="empty-state-desc">
                Conecte-se a um servidor descoberto no Scanner de IP ou clique em
                &ldquo;Nova conexão&rdquo; para abrir uma sessão OPC UA, DA ou A&amp;E.
              </p>
            </div>
          ) : (
            <div className="session-list" role="list" aria-label="Sessões conectadas">
              {sessions.map((session) => {
                const proto = PROTOCOL_META[session.protocol];
                const stateMeta = getSessionStateBadge(session.state);
                const isSelected = session.sessionId === selectedSessionId;
                const isDisconnecting = disconnectingId === session.sessionId;
                const serverDisplayName =
                  session.displayName || session.endpointOrProgId;

                return (
                  <div
                    key={session.sessionId}
                    role="listitem"
                    className={`session-card ${
                      isSelected ? 'session-card--selected' : ''
                    }`}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setContextMenu({
                        kind: 'server',
                        x: event.clientX,
                        y: event.clientY,
                        session,
                      });
                    }}
                  >
                    <button
                      type="button"
                      className="session-card-select"
                      onClick={() => onSelectSession(session.sessionId)}
                      aria-current={isSelected ? 'true' : undefined}
                    >
                      <div className="session-card-head">
                        <span className={proto.badgeClass}>{proto.label}</span>
                        <span className={stateMeta.badgeClass}>
                          <span className={stateMeta.ledClass} aria-hidden="true" />
                          <span>{stateMeta.label}</span>
                        </span>
                      </div>
                      <div className="session-card-name">{serverDisplayName}</div>
                      <div className="session-card-meta">
                        {session.endpointOrProgId}
                      </div>
                      {session.securitySummary && (
                        <div className="field-hint">{session.securitySummary}</div>
                      )}
                    </button>

                    <div className="session-card-footer">
                      <span className="field-hint mono">{session.host}</span>
                      <div className="session-card-actions">
                        {isDisconnecting && (
                          <Loader2 size={12} className="spin" aria-hidden="true" />
                        )}
                        <button
                          type="button"
                          className="btn btn--sm session-card-more-btn"
                          aria-label={`Ações do servidor ${serverDisplayName}`}
                          aria-haspopup="menu"
                          disabled={isDisconnecting}
                          onClick={(event) => {
                            const rect =
                              event.currentTarget.getBoundingClientRect();
                            setContextMenu({
                              kind: 'server',
                              x: rect.right,
                              y: rect.bottom + 4,
                              session,
                            });
                          }}
                        >
                          <MoreVertical size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Column 2: Interactive Browse Tree */}
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <FolderTree size={14} aria-hidden="true" />
              <span>
                {selectedSession
                  ? selectedSession.protocol === 'opcAe'
                    ? 'Áreas & Fontes A&E'
                    : 'Árvore de Nós & Tags'
                  : 'Árvore de Nós & Tags'}
              </span>
            </h2>
            {selectedSession && (
              <button
                type="button"
                className="btn btn--sm"
                style={{ minHeight: 28 }}
                onClick={() => void loadBranch(selectedSession.sessionId, null)}
                disabled={rootBranch?.loading}
                aria-label="Recarregar raiz da árvore"
              >
                <RefreshCw size={12} aria-hidden="true" />
                <span>Recarregar</span>
              </button>
            )}
          </div>

          {!selectedSession ? (
            <div className="empty-state">
              <span className="empty-state-icon" aria-hidden="true">
                <FolderTree size={18} />
              </span>
              <h3 className="empty-state-title">Selecione um servidor</h3>
              <p className="empty-state-desc">
                A hierarquia de objetos, variáveis, branches/leafs DA e áreas A&amp;E
                aparecerá aqui com carregamento sob demanda.
              </p>
            </div>
          ) : (
            <>
              <div className="tree-toolbar">
                <div className="tree-search-input-wrap">
                  <Search
                    size={14}
                    className="tree-search-icon"
                    aria-hidden="true"
                  />
                  <label htmlFor="explorer-tree-filter" className="sr-only">
                    Filtrar nós e filhos
                  </label>
                  <input
                    id="explorer-tree-filter"
                    type="text"
                    className="input"
                    style={{
                      minHeight: 34,
                      fontSize: 13,
                      paddingLeft: 30,
                      paddingRight: filterText ? 28 : 10,
                    }}
                    placeholder="Filtrar nós e filhos por nome ou NodeId…"
                    value={filterText}
                    onChange={(e) => setFilterText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && filterText.trim().length > 0) {
                        e.preventDefault();
                        void handleDeepSearch();
                      }
                    }}
                  />
                  {filterText && (
                    <button
                      type="button"
                      className="input-clear-btn"
                      aria-label="Limpar filtro"
                      title="Limpar filtro"
                      onClick={() => setFilterText('')}
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>

                {deepSearchRunning ? (
                  <button
                    type="button"
                    className="btn btn--danger-ghost btn--sm"
                    onClick={handleCancelDeepSearch}
                  >
                    <X size={13} aria-hidden="true" />
                    <span>Cancelar</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!filterText.trim() || rootBranch?.loading}
                    onClick={() => void handleDeepSearch()}
                    title="Percorre e carrega subpastas ainda não abertas para buscar o termo"
                  >
                    <Search size={13} aria-hidden="true" />
                    <span>Buscar nos filhos</span>
                  </button>
                )}
              </div>

              {(filterAnalysis || deepSearchProgress) && (
                <div className="tree-filter-status" role="status" aria-live="polite">
                  {deepSearchProgress ? (
                    <span className="toolbar-inline" style={{ gap: 6 }}>
                      <Loader2 size={12} className="spin" aria-hidden="true" />
                      <span>{deepSearchProgress}</span>
                    </span>
                  ) : null}
                  {filterAnalysis && (
                    <span
                      className="field-hint"
                      data-testid="explorer-filter-count"
                    >
                      {filterAnalysis.matchCount}{' '}
                      {filterAnalysis.matchCount === 1
                        ? 'resultado encontrado'
                        : 'resultados encontrados'}
                    </span>
                  )}
                </div>
              )}

              {rootBranch?.loading && rootBranch.nodes.length === 0 ? (
                <div className="empty-state" aria-busy="true">
                  <Loader2 size={20} className="spin" aria-hidden="true" />
                  <h3 className="empty-state-title">Carregando AddressSpace…</h3>
                </div>
              ) : rootBranch?.error ? (
                <div className="panel-body">
                  <div className="notice-banner notice-banner--danger" role="alert">
                    <AlertCircle size={16} aria-hidden="true" />
                    <span>{rootBranch.error}</span>
                  </div>
                </div>
              ) : rootBranch && rootBranch.nodes.length === 0 ? (
                rootBranch.diagnosticMessage ? (
                  <div className="panel-body">
                    <div
                      className="notice-banner notice-banner--info"
                      role="status"
                      data-testid="explorer-diagnostic-notice"
                    >
                      <Info
                        size={16}
                        style={{ flexShrink: 0, marginTop: 2 }}
                        aria-hidden="true"
                      />
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <span>{rootBranch.diagnosticMessage}</span>
                        <div>
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            onClick={onNavigateToAlarms}
                          >
                            <BellRing size={13} aria-hidden="true" />
                            <span>Abrir Alarmes (A&amp;E)</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="empty-state">
                    <span className="empty-state-icon" aria-hidden="true">
                      <FolderTree size={18} />
                    </span>
                    <h3 className="empty-state-title">Nenhum nó retornado na raiz</h3>
                    <p className="empty-state-desc">
                      O servidor não retornou nós filhos para este ponto de partida.
                    </p>
                  </div>
                )
              ) : (
                <ul className="tree-list" role="tree" aria-label="Árvore de nós OPC">
                  {renderTreeLevel(ROOT_KEY, 0)}
                </ul>
              )}
            </>
          )}
        </div>

        {/* Column 3: Node Details & Actions */}
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Layers size={14} aria-hidden="true" />
              <span>Propriedades do Nó</span>
            </h2>
          </div>

          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">NodeId / ItemId</span>
              <span className="kv-val mono" data-testid="explorer-node-id">
                {selectedNode?.nodeId ?? '—'}
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">DisplayName</span>
              <span className="kv-val">{selectedNode?.displayName ?? '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">BrowseName</span>
              <span className="kv-val mono">{selectedNode?.browseName ?? '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">NodeClass</span>
              <span className="kv-val mono">{selectedNode?.nodeClass ?? '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">DataType</span>
              <span className="kv-val mono">{selectedNode?.dataType ?? '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">AccessLevel</span>
              <span className="kv-val mono">{selectedNode?.accessLevel ?? '—'}</span>
            </div>
            {selectedNode?.description && (
              <div className="kv-row">
                <span className="kv-key">Descrição</span>
                <span className="kv-val">{selectedNode.description}</span>
              </div>
            )}
            <div className="kv-row">
              <span className="kv-key">Valor Atual</span>
              <span className="kv-val value-cell-strong" data-testid="explorer-node-value">
                {lastReadValue !== null ? (lastReadValue.value ?? '(null)') : '—'}
              </span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Qualidade</span>
              <span className="kv-val">
                {qualityMeta && lastReadValue ? (
                  <span className={qualityMeta.badgeClass}>
                    <span className={qualityMeta.ledClass} aria-hidden="true" />
                    <span>
                      {qualityMeta.label} ({lastReadValue.statusCode || 'OK'})
                    </span>
                  </span>
                ) : (
                  <span className="mono">—</span>
                )}
              </span>
            </div>
            {lastReadValue && (
              <div className="kv-row">
                <span className="kv-key">Timestamp (UTC)</span>
                <span className="kv-val mono">
                  {formatUtcTimestamp(
                    lastReadValue.sourceTimestampUtc ??
                      lastReadValue.serverTimestampUtc,
                  )}
                </span>
              </div>
            )}
          </div>

          {selectedSession && selectedNode && (
            <div className="detail-actions-stack">
              {selectedSession.protocol === 'opcAe' ? (
                <>
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => void handleSubscribeAe(selectedSession, selectedNode)}
                    disabled={subscribingNode || busyBulk}
                  >
                    {subscribingNode ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <BellRing size={14} aria-hidden="true" />
                    )}
                    <span>
                      {subscribingNode ? 'Assinando área…' : 'Assinar área A&E'}
                    </span>
                  </button>

                  <div className="detail-actions-row">
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() =>
                        void handleExportTree(selectedSession, selectedNode, 'csv', 'node')
                      }
                      disabled={busyBulk}
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>Exportar CSV</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() =>
                        void handleExportTree(selectedSession, selectedNode, 'json', 'node')
                      }
                      disabled={busyBulk}
                    >
                      <FileJson size={13} aria-hidden="true" />
                      <span>Exportar JSON</span>
                    </button>
                  </div>
                </>
              ) : selectedIsContainer ? (
                <>
                  {selectedIsMonitorable && (
                    <div className="detail-actions-row">
                      <button
                        type="button"
                        className="btn btn--sm"
                        onClick={() =>
                          void handleReadNodeNow(selectedSession, selectedNode)
                        }
                        disabled={readingNode || subscribingNode || busyBulk}
                      >
                        <Eye size={13} aria-hidden="true" />
                        <span>Ler agora</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        onClick={() =>
                          void handleMonitorSingleNode(selectedSession, selectedNode)
                        }
                        disabled={subscribingNode || readingNode || busyBulk}
                      >
                        <Activity size={13} aria-hidden="true" />
                        <span>Monitorar tag</span>
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() =>
                      void handleMonitorDirectChildren(selectedSession, selectedNode)
                    }
                    disabled={subscribingNode || readingNode || busyBulk}
                  >
                    {subscribingNode ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <ListPlus size={14} aria-hidden="true" />
                    )}
                    <span>Monitorar filhos diretos (tags)</span>
                  </button>

                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void handleMonitorRecursive(selectedSession, selectedNode)
                    }
                    disabled={subscribingNode || readingNode || busyBulk}
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    <span>Monitorar pasta recursivamente</span>
                  </button>

                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void handleReadDirectChildren(selectedSession, selectedNode)
                    }
                    disabled={readingNode || subscribingNode || busyBulk}
                  >
                    {readingNode ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Eye size={14} aria-hidden="true" />
                    )}
                    <span>Ler filhos agora</span>
                  </button>

                  <div className="detail-actions-row">
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() =>
                        void handleExportTree(selectedSession, selectedNode, 'csv', 'node')
                      }
                      disabled={busyBulk}
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>Exportar CSV</span>
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() =>
                        void handleExportTree(selectedSession, selectedNode, 'json', 'node')
                      }
                      disabled={busyBulk}
                    >
                      <FileJson size={13} aria-hidden="true" />
                      <span>Exportar JSON</span>
                    </button>
                  </div>
                </>
              ) : isMonitorableTagNode(selectedNode) ? (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void handleReadNodeNow(selectedSession, selectedNode)
                    }
                    disabled={readingNode || subscribingNode || busyBulk}
                  >
                    {readingNode ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Eye size={14} aria-hidden="true" />
                    )}
                    <span>{readingNode ? 'Lendo…' : 'Ler agora'}</span>
                  </button>

                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() =>
                      void handleMonitorSingleNode(selectedSession, selectedNode)
                    }
                    disabled={subscribingNode || readingNode || busyBulk}
                  >
                    {subscribingNode ? (
                      <Loader2 size={14} className="spin" aria-hidden="true" />
                    ) : (
                      <Activity size={14} aria-hidden="true" />
                    )}
                    <span>
                      {subscribingNode
                        ? 'Assinando…'
                        : 'Monitorar em tempo real'}
                    </span>
                  </button>
                </>
              ) : null}

              <button
                type="button"
                className="btn btn--sm"
                onClick={() => void handleCopyNodeId(selectedNode)}
              >
                <Copy size={13} aria-hidden="true" />
                <span>Copiar NodeId / ItemId</span>
              </button>

              {actionFeedback && (
                <div
                  className={getBannerClass(actionFeedback.type)}
                  role={actionFeedback.type === 'danger' ? 'alert' : 'status'}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <span>{actionFeedback.message}</span>
                    {actionFeedback.showMonitoringLink && (
                      <div>
                        <button
                          type="button"
                          className="btn btn--sm"
                          onClick={onNavigateToMonitoring}
                        >
                          Abrir Monitoramento
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <ContextMenu
        open={Boolean(contextMenu)}
        x={contextMenu?.x ?? 0}
        y={contextMenu?.y ?? 0}
        ariaLabel={
          contextMenu?.kind === 'server'
            ? `Ações do servidor ${contextMenu.session.displayName || contextMenu.session.endpointOrProgId}`
            : contextMenu?.kind === 'node'
              ? `Ações do nó ${contextMenu.node.displayName || contextMenu.node.nodeId}`
              : 'Menu de contexto'
        }
        items={contextMenuItems}
        onClose={handleCloseContextMenu}
      />
    </section>
  );
}
