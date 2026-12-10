import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BellRing,
  Box,
  ChevronDown,
  ChevronRight,
  Eye,
  Folder,
  FolderTree,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Server,
  Tag,
  Unplug,
} from 'lucide-react';
import {
  browseNodes,
  HubApiError,
  readTags,
} from '../api/hubClient';
import type {
  BrowseNode,
  BrowseNodeClass,
  ServerSession,
  TagValue,
} from '../types/hub';
import { formatUtcTimestamp } from '../utils/formatters';
import {
  getQualityMeta,
  getSessionStateBadge,
  PROTOCOL_META,
} from '../utils/protocolMeta';

interface ExplorerViewProps {
  sessions: ServerSession[];
  selectedSessionId: string | null;
  onSelectSession: (sessionId: string | null) => void;
  onRefreshSessions: () => Promise<void>;
  onDisconnectSession: (sessionId: string) => Promise<void>;
  onOpenConnectModal: () => void;
  onMonitorNode: (session: ServerSession, node: BrowseNode) => Promise<void>;
  onSubscribeAlarmArea: (session: ServerSession, area: string) => Promise<void>;
  onRecordTagValues: (values: TagValue[]) => void;
  onNavigateToMonitoring: () => void;
}

interface TreeBranchState {
  nodes: BrowseNode[];
  continuationPoint: string | null;
  loading: boolean;
  error: string | null;
}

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

export function ExplorerView({
  sessions,
  selectedSessionId,
  onSelectSession,
  onRefreshSessions,
  onDisconnectSession,
  onOpenConnectModal,
  onMonitorNode,
  onSubscribeAlarmArea,
  onRecordTagValues,
  onNavigateToMonitoring,
}: ExplorerViewProps) {
  const [refreshingSessions, setRefreshingSessions] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const [branches, setBranches] = useState<Record<string, TreeBranchState>>({});
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [selectedNode, setSelectedNode] = useState<BrowseNode | null>(null);
  const [filterText, setFilterText] = useState('');

  const [readingNode, setReadingNode] = useState(false);
  const [subscribingNode, setSubscribingNode] = useState(false);
  const [lastReadValue, setLastReadValue] = useState<TagValue | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'ok' | 'danger';
    message: string;
    showMonitoringLink?: boolean;
  } | null>(null);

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
          },
        }));
      }
    },
    [],
  );

  // Reset tree and load root when selectedSessionId changes
  useEffect(() => {
    setBranches({});
    setExpandedKeys({});
    setSelectedNode(null);
    setLastReadValue(null);
    setActionFeedback(null);
    setFilterText('');

    if (selectedSessionId) {
      void loadBranch(selectedSessionId, null);
    }
  }, [selectedSessionId, loadBranch]);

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

  const handleReadNow = async () => {
    if (!selectedSession || !selectedNode) return;
    setReadingNode(true);
    setActionFeedback(null);
    try {
      const values = await readTags({
        sessionId: selectedSession.sessionId,
        nodeIds: [selectedNode.nodeId],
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

  const handleMonitorClick = async () => {
    if (!selectedSession || !selectedNode) return;
    setSubscribingNode(true);
    setActionFeedback(null);
    try {
      await onMonitorNode(selectedSession, selectedNode);
      setActionFeedback({
        type: 'ok',
        message: `Tag "${selectedNode.displayName || selectedNode.nodeId}" adicionada ao monitoramento em tempo real.`,
        showMonitoringLink: true,
      });
    } catch (error) {
      setActionFeedback({
        type: 'danger',
        message:
          error instanceof HubApiError
            ? error.detail ?? error.message
            : 'Falha ao assinar monitoramento da tag.',
      });
    } finally {
      setSubscribingNode(false);
    }
  };

  const handleSubscribeAeClick = async () => {
    if (!selectedSession || !selectedNode) return;
    setSubscribingNode(true);
    setActionFeedback(null);
    try {
      await onSubscribeAlarmArea(
        selectedSession,
        selectedNode.nodeId || selectedNode.displayName,
      );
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

  const normalizedFilter = filterText.trim().toLowerCase();

  const renderTreeLevel = (parentKey: string, depth: number) => {
    const branch = branches[parentKey];
    if (!branch) return null;

    const visibleNodes = normalizedFilter
      ? branch.nodes.filter((n) => {
          const text =
            `${n.displayName} ${n.nodeId} ${n.browseName}`.toLowerCase();
          return text.includes(normalizedFilter) || expandedKeys[n.nodeId];
        })
      : branch.nodes;

    return (
      <>
        {visibleNodes.map((node) => {
          const Icon = getNodeIcon(node.nodeClass);
          const isExpanded = Boolean(expandedKeys[node.nodeId]);
          const isSelected = selectedNode?.nodeId === node.nodeId;
          const childBranch = branches[node.nodeId];

          return (
            <li key={`${parentKey}-${node.nodeId}`}>
              <div
                className={`tree-row ${isSelected ? 'tree-row--selected' : ''}`}
                style={{ paddingLeft: `${depth * 18 + 4}px` }}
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
                  style={{ paddingLeft: `${(depth + 1) * 18 + 12}px`, margin: '4px 0' }}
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

  return (
    <section aria-labelledby="explorer-heading">
      <div className="view-header">
        <div>
          <h1 id="explorer-heading" className="view-title">
            Servidores &amp; Explorer
          </h1>
          <p className="view-subtitle">
            Navegação mestre-detalhe de servidores conectados (OPC UA, DA e A&amp;E),
            árvore sob demanda de nós/tags/áreas e leitura direta de atributos.
          </p>
        </div>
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

                return (
                  <div
                    key={session.sessionId}
                    role="listitem"
                    className={`session-card ${
                      isSelected ? 'session-card--selected' : ''
                    }`}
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
                      <div className="session-card-name">
                        {session.displayName || session.endpointOrProgId}
                      </div>
                      <div className="session-card-meta">
                        {session.endpointOrProgId}
                      </div>
                      {session.securitySummary && (
                        <div className="field-hint">{session.securitySummary}</div>
                      )}
                    </button>

                    <div className="session-card-footer">
                      <span className="field-hint mono">{session.host}</span>
                      <button
                        type="button"
                        className="btn btn--danger-ghost btn--sm"
                        style={{ minHeight: 28 }}
                        disabled={isDisconnecting}
                        onClick={() => void handleDisconnectClick(session.sessionId)}
                        aria-label={`Desconectar ${session.displayName || session.endpointOrProgId}`}
                      >
                        {isDisconnecting ? (
                          <Loader2 size={12} className="spin" aria-hidden="true" />
                        ) : (
                          <Unplug size={12} aria-hidden="true" />
                        )}
                        <span>Desconectar</span>
                      </button>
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
                <Search size={14} style={{ color: 'var(--text-muted)' }} aria-hidden="true" />
                <label htmlFor="explorer-tree-filter" className="sr-only">
                  Filtrar nós carregados
                </label>
                <input
                  id="explorer-tree-filter"
                  type="text"
                  className="input"
                  style={{ minHeight: 34, fontSize: 13 }}
                  placeholder="Filtrar nós carregados por nome ou NodeId…"
                  value={filterText}
                  onChange={(e) => setFilterText(e.target.value)}
                />
              </div>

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
                <div className="empty-state">
                  <span className="empty-state-icon" aria-hidden="true">
                    <FolderTree size={18} />
                  </span>
                  <h3 className="empty-state-title">Nenhum nó retornado na raiz</h3>
                  <p className="empty-state-desc">
                    O servidor não retornou nós filhos para este ponto de partida.
                  </p>
                </div>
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
              {selectedSession.protocol !== 'opcAe' ? (
                <>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleReadNow()}
                    disabled={readingNode || subscribingNode}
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
                    onClick={() => void handleMonitorClick()}
                    disabled={subscribingNode || readingNode}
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
              ) : (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void handleSubscribeAeClick()}
                  disabled={subscribingNode}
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
              )}

              {actionFeedback && (
                <div
                  className={`notice-banner ${
                    actionFeedback.type === 'danger'
                      ? 'notice-banner--danger'
                      : 'notice-banner--info'
                  }`}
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
    </section>
  );
}
