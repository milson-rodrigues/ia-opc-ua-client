import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createAuthSession,
  disconnectSession,
  extractAndStripBootstrapToken,
  getAlarms,
  getHealth,
  getSessions,
  getSystemInfo,
  HubApiError,
  readTags,
  requestShutdown,
  subscribeAlarms,
  subscribeTags,
  unsubscribeAlarms,
  unsubscribeTags,
} from './api/hubClient';
import { createOpcRealtimeClient } from './api/opcSignalR';
import { ConnectServerModal } from './components/ConnectServerModal';
import { SessionGate } from './components/SessionGate';
import { ShutdownDialog } from './components/ShutdownDialog';
import { SidebarNav } from './components/SidebarNav';
import { TopBar } from './components/TopBar';
import type {
  AlarmEvent,
  AppLogEntry,
  BrowseNode,
  ConnectionCredentials,
  DiscoveredServer,
  MonitoredTagItem,
  NavSectionId,
  ProtocolKey,
  RealtimeStatus,
  ServerSession,
  SessionPhase,
  SystemInfo,
  TagValue,
  ThemeMode,
} from './types/hub';
import { DEFAULT_OPC_UA_PORTS } from './utils/formatters';
import { isMonitorableTagNode } from './utils/treeTraversal';
import { AlarmsView } from './views/AlarmsView';
import { CertificatesView } from './views/CertificatesView';
import { DcomAssistantView } from './views/DcomAssistantView';
import { ExplorerView } from './views/ExplorerView';
import { LogsView } from './views/LogsView';
import { MonitoringView } from './views/MonitoringView';
import {
  ScannerView,
  type ScannerPersistedState,
} from './views/ScannerView';
import { SystemDiagnosticsView } from './views/SystemDiagnosticsView';

const THEME_STORAGE_KEY = 'ia-opc-client-theme';
const MAX_ALARM_EVENTS = 2000;
const MAX_LOG_ENTRIES = 1000;

function mergeLogEntries(
  existing: AppLogEntry[],
  incoming: AppLogEntry[],
): AppLogEntry[] {
  const byId = new Map<number, AppLogEntry>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  const merged = Array.from(byId.values()).sort((a, b) => a.id - b.id);
  return merged.length > MAX_LOG_ENTRIES
    ? merged.slice(merged.length - MAX_LOG_ENTRIES)
    : merged;
}

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') {
      return saved;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return 'dark';
}

function makeTagKey(sessionId: string, nodeId: string): string {
  return `${sessionId}::${nodeId}`;
}

function isSessionNotFoundError(reason: unknown): boolean {
  if (reason instanceof HubApiError) {
    if (reason.status === 404) return true;
    const text = `${reason.detail ?? ''} ${reason.message}`.toLowerCase();
    return text.includes('session_not_found');
  }
  if (reason instanceof Error) {
    return reason.message.toLowerCase().includes('session_not_found');
  }
  return false;
}

export interface AppProps {
  initialSection?: NavSectionId;
}

export function App({ initialSection = 'scanner' }: AppProps) {
  const [phase, setPhase] = useState<SessionPhase>('bootstrapping');
  const [systemInfo, setSystemInfo] = useState<SystemInfo | null>(null);
  const [hubHealthy, setHubHealthy] = useState<boolean | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [submittingToken, setSubmittingToken] = useState(false);

  const [activeSection, setActiveSection] = useState<NavSectionId>(initialSection);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);

  const [refreshingSystem, setRefreshingSystem] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [lastUpdatedUtc, setLastUpdatedUtc] = useState<string | null>(null);

  const [shutdownDialogOpen, setShutdownDialogOpen] = useState(false);
  const [shutdownSubmitting, setShutdownSubmitting] = useState(false);
  const [shutdownError, setShutdownError] = useState<string | null>(null);

  // Operational state (Sessions, Monitoring, Alarms, Realtime SignalR, Connect Modal)
  const [sessions, setSessions] = useState<ServerSession[]>([]);
  const [selectedExplorerSessionId, setSelectedExplorerSessionId] = useState<
    string | null
  >(null);
  const [monitoredTags, setMonitoredTags] = useState<MonitoredTagItem[]>([]);
  const [monitoringRunning, setMonitoringRunning] = useState(false);
  const [alarms, setAlarms] = useState<AlarmEvent[]>([]);
  const [subscribedAlarmSessions, setSubscribedAlarmSessions] = useState<
    Record<string, boolean>
  >({});
  const [realtimeStatus, setRealtimeStatus] =
    useState<RealtimeStatus>('disconnected');
  const [appLogs, setAppLogs] = useState<AppLogEntry[]>([]);
  const [currentLogFile, setCurrentLogFile] = useState('');
  const [unreadLogErrors, setUnreadLogErrors] = useState(0);

  const [connectModalOpen, setConnectModalOpen] = useState(false);
  const [connectTargetServer, setConnectTargetServer] =
    useState<DiscoveredServer | null>(null);
  const [connectInitialCreds, setConnectInitialCreds] =
    useState<ConnectionCredentials | null>(null);

  // Persisted Scanner state across tab switches
  const [scannerState, setScannerState] = useState<ScannerPersistedState>(() => ({
    targetHost: '',
    selectedProtocols: { opcUa: true, opcDa: true, opcAe: true },
    uaPortsInput: DEFAULT_OPC_UA_PORTS,
    scanResult: null,
    scanError: null,
    protocolFilter: 'all',
  }));

  useEffect(() => {
    if (!systemInfo) return;
    setScannerState((prev) => ({
      ...prev,
      selectedProtocols: {
        opcUa: systemInfo.protocols.opcUa.supported
          ? prev.selectedProtocols.opcUa
          : false,
        opcDa: systemInfo.protocols.opcDa.supported
          ? prev.selectedProtocols.opcDa
          : false,
        opcAe: systemInfo.protocols.opcAe.supported
          ? prev.selectedProtocols.opcAe
          : false,
      },
    }));
  }, [
    systemInfo?.protocols.opcUa.supported,
    systemInfo?.protocols.opcDa.supported,
    systemInfo?.protocols.opcAe.supported,
  ]);

  const bootstrapStartedRef = useRef(false);
  const sessionsRef = useRef<ServerSession[]>(sessions);
  sessionsRef.current = sessions;
  const monitoredTagsRef = useRef<MonitoredTagItem[]>(monitoredTags);
  monitoredTagsRef.current = monitoredTags;
  const monitoringRunningRef = useRef<boolean>(monitoringRunning);
  monitoringRunningRef.current = monitoringRunning;
  const activeSectionRef = useRef<NavSectionId>(activeSection);
  activeSectionRef.current = activeSection;

  useEffect(() => {
    if (activeSection === 'logs') {
      setUnreadLogErrors(0);
    }
  }, [activeSection]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

  const syncSystemInfoSilently = useCallback(async () => {
    try {
      const info = await getSystemInfo();
      setSystemInfo(info);
      setLastUpdatedUtc(new Date().toISOString());
    } catch {
      // Non-fatal background sync for Worker Classic status
    }
  }, []);

  const applyTagValues = useCallback(
    (values: TagValue[], options: { allowPaused?: boolean } = {}) => {
      if (values.length === 0) return;
      const allowPaused = Boolean(options.allowPaused);
      if (!allowPaused && !monitoringRunningRef.current) {
        return;
      }
      setMonitoredTags((prev) => {
        const byKey = new Map(prev.map((item) => [item.key, item]));
        let changed = false;
        for (const tv of values) {
          const key = makeTagKey(tv.sessionId, tv.nodeId);
          const existing = byKey.get(key);
          if (!existing) {
            continue;
          }
          if (existing.paused && !allowPaused) {
            continue;
          }
          byKey.set(key, {
            ...existing,
            displayName: tv.displayName || existing.displayName,
            latestValue: tv,
          });
          changed = true;
        }
        return changed ? Array.from(byKey.values()) : prev;
      });
    },
    [],
  );

  const handleIncomingLogEntry = useCallback((entry: AppLogEntry) => {
    setAppLogs((prev) => mergeLogEntries(prev, [entry]));
    if (entry.level === 'error' && activeSectionRef.current !== 'logs') {
      setUnreadLogErrors((count) => count + 1);
    }
  }, []);

  const handleReplaceLogs = useCallback(
    (entries: AppLogEntry[], logFile: string) => {
      setAppLogs((prev) => mergeLogEntries(prev, entries));
      if (logFile) {
        setCurrentLogFile(logFile);
      }
    },
    [],
  );

  const handleClearLocalLogs = useCallback((clearEntry?: AppLogEntry) => {
    setAppLogs(clearEntry ? [clearEntry] : []);
    setUnreadLogErrors(0);
  }, []);

  const mergeAlarmEvents = useCallback((incoming: AlarmEvent[]) => {
    if (incoming.length === 0) return;
    setAlarms((prev) => {
      const seen = new Set<string>();
      const merged: AlarmEvent[] = [];
      for (const ev of [...incoming, ...prev]) {
        if (seen.has(ev.eventId)) continue;
        seen.add(ev.eventId);
        merged.push(ev);
        if (merged.length >= MAX_ALARM_EVENTS) break;
      }
      merged.sort(
        (a, b) =>
          new Date(b.occurredAtUtc).getTime() -
          new Date(a.occurredAtUtc).getTime(),
      );
      return merged;
    });
  }, []);

  const removeSessionLocally = useCallback((sessionId: string) => {
    setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
    setMonitoredTags((prev) => {
      const next = prev.filter((t) => t.sessionId !== sessionId);
      if (next.length === 0) {
        setMonitoringRunning(false);
      }
      return next;
    });
    setSubscribedAlarmSessions((prev) => {
      if (!(sessionId in prev)) {
        return prev;
      }
      const next = { ...prev };
      delete next[sessionId];
      return next;
    });
    setSelectedExplorerSessionId((prev) => (prev === sessionId ? null : prev));
  }, []);

  const upsertSession = useCallback(
    (session: ServerSession) => {
      if (session.state === 'disconnected') {
        removeSessionLocally(session.sessionId);
        return;
      }
      setSessions((prev) => {
        const idx = prev.findIndex((s) => s.sessionId === session.sessionId);
        if (idx === -1) {
          return [...prev, session];
        }
        const copy = [...prev];
        copy[idx] = session;
        return copy;
      });
    },
    [removeSessionLocally],
  );

  const refreshSessions = useCallback(async () => {
    const list = await getSessions();
    setSessions(list);
    const activeIds = new Set(list.map((s) => s.sessionId));
    setMonitoredTags((prev) => {
      const next = prev.filter((item) => activeIds.has(item.sessionId));
      if (next.length === 0) {
        setMonitoringRunning(false);
      }
      return next;
    });
    setSubscribedAlarmSessions((prev) => {
      const next: Record<string, boolean> = {};
      for (const [id, active] of Object.entries(prev)) {
        if (activeIds.has(id)) {
          next[id] = active;
        }
      }
      return next;
    });
  }, []);

  // Connect SignalR and load active sessions once authenticated
  useEffect(() => {
    if (phase !== 'authenticated') {
      return;
    }

    let cancelled = false;

    void getSessions()
      .then((list) => {
        if (!cancelled) {
          setSessions(list);
        }
      })
      .catch(() => {
        // Non-fatal: sessions can be refreshed manually in Explorer
      });

    const realtime = createOpcRealtimeClient({
      onTagValuesUpdated: (values) => applyTagValues(values),
      onAlarmEventsReceived: mergeAlarmEvents,
      onSessionStateChanged: (session) => {
        upsertSession(session);
        if (session.protocol === 'opcDa' || session.protocol === 'opcAe') {
          void syncSystemInfoSilently();
        }
      },
      onLogEntry: handleIncomingLogEntry,
      onStatusChanged: (status) => {
        if (!cancelled) {
          setRealtimeStatus(status);
        }
      },
    });

    void realtime.start();

    return () => {
      cancelled = true;
      void realtime.stop();
    };
  }, [
    phase,
    applyTagValues,
    mergeAlarmEvents,
    upsertSession,
    syncSystemInfoSilently,
    handleIncomingLogEntry,
  ]);

  const fetchHubTelemetry = useCallback(async () => {
    const info = await getSystemInfo();
    setSystemInfo(info);
    setLastUpdatedUtc(new Date().toISOString());

    try {
      const health = await getHealth();
      setHubHealthy(health.status.toLowerCase() === 'ok');
    } catch {
      setHubHealthy(false);
    }

    setPhase('authenticated');
    setGateError(null);
    setRefreshError(null);
  }, []);

  const runBootstrap = useCallback(
    async (explicitToken?: string | null) => {
      setPhase('bootstrapping');
      setGateError(null);

      try {
        if (explicitToken) {
          await createAuthSession(explicitToken);
        }
        await fetchHubTelemetry();
      } catch (error) {
        if (error instanceof HubApiError) {
          if (error.status === 401 || error.status === 403) {
            setPhase('unauthorized');
            setGateError(
              explicitToken
                ? 'Token inválido ou expirado. Copie o token atual exibido no terminal do Hub.'
                : null,
            );
            return;
          }
          setPhase('offline');
          setGateError(error.detail ?? error.message);
          return;
        }
        setPhase('offline');
        setGateError('Não foi possível inicializar a conexão com o Hub local.');
      }
    },
    [fetchHubTelemetry],
  );

  useEffect(() => {
    if (bootstrapStartedRef.current) {
      return;
    }
    bootstrapStartedRef.current = true;

    const urlToken = extractAndStripBootstrapToken();
    void runBootstrap(urlToken);
  }, [runBootstrap]);

  const handleManualTokenSubmit = async (token: string) => {
    setSubmittingToken(true);
    setGateError(null);
    try {
      await createAuthSession(token);
      await fetchHubTelemetry();
    } catch (error) {
      if (error instanceof HubApiError) {
        if (error.status === 401 || error.status === 403) {
          setGateError(
            'Token recusado pelo Hub. Verifique se o token corresponde à instância ativa.',
          );
          setPhase('unauthorized');
        } else {
          setGateError(error.detail ?? error.message);
          setPhase('offline');
        }
      } else {
        setGateError('Erro ao autenticar sessão no Hub local.');
      }
    } finally {
      setSubmittingToken(false);
    }
  };

  const handleRefreshSystem = async () => {
    setRefreshingSystem(true);
    setRefreshError(null);
    try {
      await fetchHubTelemetry();
    } catch (error) {
      if (
        error instanceof HubApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        setPhase('unauthorized');
        setGateError(
          'Sua sessão expirou. Informe o token do terminal para continuar.',
        );
      } else if (error instanceof HubApiError) {
        setRefreshError(error.detail ?? error.message);
        setHubHealthy(false);
      } else {
        setRefreshError('Erro inesperado ao consultar o Hub.');
        setHubHealthy(false);
      }
    } finally {
      setRefreshingSystem(false);
    }
  };

  const handleConfirmShutdown = async () => {
    setShutdownSubmitting(true);
    setShutdownError(null);
    try {
      await requestShutdown();
      setShutdownDialogOpen(false);
      setPhase('shutdown');
    } catch (error) {
      if (
        error instanceof HubApiError &&
        (error.status === 401 || error.status === 403)
      ) {
        setShutdownDialogOpen(false);
        setPhase('unauthorized');
        setGateError('Sessão expirada antes de concluir o encerramento.');
      } else if (error instanceof HubApiError) {
        setShutdownError(error.detail ?? error.message);
      } else {
        setShutdownError('Falha ao enviar comando de encerramento para o Hub.');
      }
    } finally {
      setShutdownSubmitting(false);
    }
  };

  const handleRequestConnect = (
    server: DiscoveredServer | null,
    credentials: ConnectionCredentials | null,
  ) => {
    setConnectTargetServer(server);
    setConnectInitialCreds(credentials);
    setConnectModalOpen(true);
  };

  const handleSessionConnected = (session: ServerSession) => {
    upsertSession(session);
    setSelectedExplorerSessionId(session.sessionId);
    setConnectModalOpen(false);
    setConnectTargetServer(null);
    setActiveSection('explorer');
    if (session.protocol === 'opcDa' || session.protocol === 'opcAe') {
      void syncSystemInfoSilently();
    }
  };

  const handleDisconnectSession = async (sessionId: string) => {
    const targetSession = sessionsRef.current.find(
      (s) => s.sessionId === sessionId,
    );
    await disconnectSession(sessionId);
    removeSessionLocally(sessionId);
    if (
      targetSession &&
      (targetSession.protocol === 'opcDa' || targetSession.protocol === 'opcAe')
    ) {
      void syncSystemInfoSilently();
    }
  };

  const handleScanCompleted = useCallback(
    (protocols: ProtocolKey[]) => {
      if (protocols.includes('opcDa') || protocols.includes('opcAe')) {
        void syncSystemInfoSilently();
      }
    },
    [syncSystemInfoSilently],
  );

  const registerMonitoredBatch = async (
    session: ServerSession,
    entries: { nodeId: string; displayName: string; tagPath?: string }[],
    samplingIntervalMs = 1000,
  ): Promise<{ addedCount: number; totalCount: number; isRunning: boolean }> => {
    const uniqueByNodeId = new Map<
      string,
      { displayName: string; tagPath: string }
    >();
    for (const entry of entries) {
      if (!uniqueByNodeId.has(entry.nodeId)) {
        const displayName = entry.displayName || entry.nodeId;
        const tagPath =
          entry.tagPath && entry.tagPath.trim().length > 0
            ? entry.tagPath.trim()
            : displayName;
        uniqueByNodeId.set(entry.nodeId, { displayName, tagPath });
      }
    }

    const nodeIds = Array.from(uniqueByNodeId.keys());
    const currentlyRunning = monitoringRunningRef.current;
    if (nodeIds.length === 0) {
      return { addedCount: 0, totalCount: 0, isRunning: currentlyRunning };
    }

    const existingByKey = new Map(
      monitoredTagsRef.current.map((t) => [t.key, t]),
    );
    const nodeIdsToSubscribe = currentlyRunning
      ? nodeIds.filter((nodeId) => {
          const existing = existingByKey.get(
            makeTagKey(session.sessionId, nodeId),
          );
          return !existing || existing.paused;
        })
      : [];

    let stoppedDuringSubscribe = false;

    // Only subscribe immediately if Monitoring is already running;
    // when Stopped, register tags in Stopped state without calling /api/monitoring/subscribe.
    if (currentlyRunning && nodeIdsToSubscribe.length > 0) {
      await subscribeTags({
        sessionId: session.sessionId,
        nodeIds: nodeIdsToSubscribe,
        samplingIntervalMs,
      });

      if (!monitoringRunningRef.current) {
        stoppedDuringSubscribe = true;
        try {
          await unsubscribeTags({
            sessionId: session.sessionId,
            nodeIds: nodeIdsToSubscribe,
          });
        } catch {
          // Ignore cleanup errors if the session was closed or already unsubscribed
        }
      }
    }

    const effectiveRunning =
      currentlyRunning &&
      !stoppedDuringSubscribe &&
      monitoringRunningRef.current;

    const existingKeys = new Set(monitoredTagsRef.current.map((t) => t.key));
    let addedCount = 0;
    for (const nodeId of nodeIds) {
      if (!existingKeys.has(makeTagKey(session.sessionId, nodeId))) {
        addedCount += 1;
      }
    }

    setMonitoredTags((prev) => {
      const byKey = new Map(prev.map((item) => [item.key, item]));
      for (const [nodeId, meta] of uniqueByNodeId.entries()) {
        const key = makeTagKey(session.sessionId, nodeId);
        const existing = byKey.get(key);
        if (existing) {
          byKey.set(key, {
            ...existing,
            displayName: meta.displayName || existing.displayName,
            tagPath: meta.tagPath || existing.tagPath || meta.displayName,
            samplingIntervalMs,
            paused: !effectiveRunning,
          });
        } else {
          byKey.set(key, {
            key,
            sessionId: session.sessionId,
            sessionDisplayName: session.displayName || session.endpointOrProgId,
            nodeId,
            displayName: meta.displayName,
            tagPath: meta.tagPath,
            protocol: session.protocol,
            samplingIntervalMs,
            paused: !effectiveRunning,
            latestValue: null,
          });
        }
      }
      return Array.from(byKey.values());
    });

    if (effectiveRunning && nodeIdsToSubscribe.length > 0) {
      try {
        const initialValues = await readTags({
          sessionId: session.sessionId,
          nodeIds: nodeIdsToSubscribe,
        });
        if (monitoringRunningRef.current) {
          applyTagValues(initialValues, { allowPaused: true });
        }
      } catch {
        // SignalR will deliver subsequent updates
      }
    }

    return {
      addedCount,
      totalCount: nodeIds.length,
      isRunning: effectiveRunning,
    };
  };

  const handleMonitorNode = async (
    session: ServerSession,
    node: BrowseNode,
    tagPath?: string,
  ): Promise<{ addedCount: number; totalCount: number; isRunning: boolean }> => {
    if (!isMonitorableTagNode(node)) {
      return {
        addedCount: 0,
        totalCount: 0,
        isRunning: monitoringRunningRef.current,
      };
    }
    return registerMonitoredBatch(
      session,
      [
        {
          nodeId: node.nodeId,
          displayName: node.displayName || node.nodeId,
          tagPath: tagPath || node.displayName || node.nodeId,
        },
      ],
      1000,
    );
  };

  const handleMonitorNodesBatch = async (
    session: ServerSession,
    nodes: (BrowseNode & { tagPath?: string })[],
  ) => {
    const leafNodes = nodes.filter(isMonitorableTagNode);
    return registerMonitoredBatch(
      session,
      leafNodes.map((node) => ({
        nodeId: node.nodeId,
        displayName: node.displayName || node.nodeId,
        tagPath: node.tagPath || node.displayName || node.nodeId,
      })),
      1000,
    );
  };

  const handleSubscribeManualNode = async (
    session: ServerSession,
    nodeId: string,
    samplingIntervalMs: number,
  ) => {
    return registerMonitoredBatch(
      session,
      [{ nodeId, displayName: nodeId, tagPath: nodeId }],
      samplingIntervalMs,
    );
  };

  const handleReadBatch = async () => {
    const connectedIds = new Set(sessionsRef.current.map((s) => s.sessionId));
    const grouped = new Map<string, string[]>();
    for (const item of monitoredTagsRef.current) {
      if (!connectedIds.has(item.sessionId)) continue;
      const list = grouped.get(item.sessionId) ?? [];
      list.push(item.nodeId);
      grouped.set(item.sessionId, list);
    }

    if (grouped.size === 0) return;

    const results = await Promise.all(
      Array.from(grouped.entries()).map(([sessionId, nodeIds]) =>
        readTags({ sessionId, nodeIds }),
      ),
    );
    applyTagValues(results.flat(), { allowPaused: true });
  };

  const handleStopMonitoring = async () => {
    const grouped = new Map<string, string[]>();
    for (const item of monitoredTagsRef.current) {
      if (item.paused) continue;
      const list = grouped.get(item.sessionId) ?? [];
      list.push(item.nodeId);
      grouped.set(item.sessionId, list);
    }

    let unexpectedError: unknown = null;
    if (grouped.size > 0) {
      const results = await Promise.allSettled(
        Array.from(grouped.entries()).map(([sessionId, nodeIds]) =>
          unsubscribeTags({ sessionId, nodeIds }),
        ),
      );
      const firstUnexpected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && !isSessionNotFoundError(result.reason),
      );
      if (firstUnexpected) {
        unexpectedError = firstUnexpected.reason;
      }
    }

    setMonitoringRunning(false);
    setMonitoredTags((prev) =>
      prev.map((item) => (item.paused ? item : { ...item, paused: true })),
    );

    if (unexpectedError !== null) {
      throw unexpectedError;
    }
  };

  const handleStartMonitoring = async () => {
    const connectedIds = new Set(sessionsRef.current.map((s) => s.sessionId));
    const grouped = new Map<
      string,
      { nodeIds: string[]; samplingIntervalMs: number }
    >();

    for (const item of monitoredTagsRef.current) {
      if (!connectedIds.has(item.sessionId)) continue;
      const entry = grouped.get(item.sessionId) ?? {
        nodeIds: [],
        samplingIntervalMs: item.samplingIntervalMs,
      };
      entry.nodeIds.push(item.nodeId);
      grouped.set(item.sessionId, entry);
    }

    if (grouped.size === 0) {
      return;
    }

    await Promise.all(
      Array.from(grouped.entries()).map(([sessionId, group]) =>
        subscribeTags({
          sessionId,
          nodeIds: group.nodeIds,
          samplingIntervalMs: group.samplingIntervalMs,
        }),
      ),
    );

    setMonitoringRunning(true);
    setMonitoredTags((prev) =>
      prev
        .filter((item) => connectedIds.has(item.sessionId))
        .map((item) => ({ ...item, paused: false })),
    );

    try {
      const results = await Promise.all(
        Array.from(grouped.entries()).map(([sessionId, group]) =>
          readTags({ sessionId, nodeIds: group.nodeIds }),
        ),
      );
      applyTagValues(results.flat(), { allowPaused: true });
    } catch {
      // SignalR will deliver subsequent updates
    }
  };

  const handleUnsubscribeTags = async (items: MonitoredTagItem[]) => {
    if (items.length === 0) {
      return;
    }

    const grouped = new Map<string, string[]>();
    if (monitoringRunningRef.current) {
      for (const item of items) {
        if (item.paused) continue;
        const list = grouped.get(item.sessionId) ?? [];
        list.push(item.nodeId);
        grouped.set(item.sessionId, list);
      }
    }

    let unexpectedError: unknown = null;
    if (grouped.size > 0) {
      const results = await Promise.allSettled(
        Array.from(grouped.entries()).map(([sessionId, nodeIds]) =>
          unsubscribeTags({ sessionId, nodeIds }),
        ),
      );
      const firstUnexpected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && !isSessionNotFoundError(result.reason),
      );
      if (firstUnexpected) {
        unexpectedError = firstUnexpected.reason;
      }
    }

    const keysToRemove = new Set(items.map((item) => item.key));
    setMonitoredTags((prev) => {
      const next = prev.filter((t) => !keysToRemove.has(t.key));
      if (next.length === 0) {
        setMonitoringRunning(false);
      }
      return next;
    });

    if (unexpectedError !== null) {
      throw unexpectedError;
    }
  };

  const handleUnsubscribeNode = async (item: MonitoredTagItem) => {
    await handleUnsubscribeTags([item]);
  };

  const handleUnsubscribeAll = async () => {
    const grouped = new Map<string, string[]>();
    if (monitoringRunningRef.current) {
      for (const item of monitoredTagsRef.current) {
        if (item.paused) continue;
        const list = grouped.get(item.sessionId) ?? [];
        list.push(item.nodeId);
        grouped.set(item.sessionId, list);
      }
    }
    let unexpectedError: unknown = null;
    if (grouped.size > 0) {
      const results = await Promise.allSettled(
        Array.from(grouped.entries()).map(([sessionId, nodeIds]) =>
          unsubscribeTags({ sessionId, nodeIds }),
        ),
      );
      const firstUnexpected = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected' && !isSessionNotFoundError(result.reason),
      );
      if (firstUnexpected) {
        unexpectedError = firstUnexpected.reason;
      }
    }
    setMonitoringRunning(false);
    setMonitoredTags([]);
    if (unexpectedError !== null) {
      throw unexpectedError;
    }
  };

  const handleSubscribeAlarms = async (
    sessionId: string,
    areas: string[],
    minSeverity: number,
    maxBufferSize: number,
  ) => {
    await subscribeAlarms({
      sessionId,
      areas: areas.length > 0 ? areas : undefined,
      minSeverity,
      maxBufferSize,
    });
    setSubscribedAlarmSessions((prev) => ({ ...prev, [sessionId]: true }));
    try {
      const initialEvents = await getAlarms(sessionId);
      mergeAlarmEvents(initialEvents);
    } catch {
      // Live SignalR feed remains active
    }
  };

  const handleUnsubscribeAlarms = async (sessionId: string) => {
    await unsubscribeAlarms(sessionId);
    setSubscribedAlarmSessions((prev) => ({ ...prev, [sessionId]: false }));
  };

  const handleReloadAlarms = async (sessionId: string) => {
    const history = await getAlarms(sessionId);
    mergeAlarmEvents(history);
  };

  const handleSubscribeAlarmAreaFromExplorer = async (
    session: ServerSession,
    area: string,
  ) => {
    await handleSubscribeAlarms(session.sessionId, [area], 1, 1000);
    setActiveSection('alarms');
  };

  if (phase !== 'authenticated' || !systemInfo) {
    return (
      <SessionGate
        phase={phase === 'authenticated' ? 'bootstrapping' : phase}
        errorMessage={gateError}
        submittingToken={submittingToken}
        onSubmitToken={handleManualTokenSubmit}
        onRetryConnection={() => void runBootstrap(null)}
      />
    );
  }

  return (
    <div className="workbench">
      <a href="#main-content" className="skip-link">
        Pular para o conteúdo principal
      </a>

      <TopBar
        systemInfo={systemInfo}
        hubHealthy={hubHealthy}
        theme={theme}
        mobileMenuOpen={mobileMenuOpen}
        isShuttingDown={shutdownSubmitting}
        onToggleTheme={() =>
          setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))
        }
        onToggleMobileMenu={() => setMobileMenuOpen((prev) => !prev)}
        onRequestShutdown={() => {
          setShutdownError(null);
          setShutdownDialogOpen(true);
        }}
      />

      <div className="workbench-body">
        <SidebarNav
          activeSection={activeSection}
          systemInfo={systemInfo}
          mobileOpen={mobileMenuOpen}
          sessionCount={sessions.length}
          monitoredCount={monitoredTags.length}
          alarmCount={alarms.length}
          unreadLogErrorCount={unreadLogErrors}
          onSelectSection={setActiveSection}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main id="main-content" className="main-workspace" tabIndex={-1}>
          {activeSection === 'scanner' && (
            <ScannerView
              systemInfo={systemInfo}
              state={scannerState}
              onStateChange={setScannerState}
              onRequestConnect={handleRequestConnect}
              onScanCompleted={handleScanCompleted}
            />
          )}

          {activeSection === 'explorer' && (
            <ExplorerView
              sessions={sessions}
              selectedSessionId={selectedExplorerSessionId}
              onSelectSession={setSelectedExplorerSessionId}
              onRefreshSessions={refreshSessions}
              onDisconnectSession={handleDisconnectSession}
              onOpenConnectModal={() => handleRequestConnect(null, null)}
              onMonitorNode={handleMonitorNode}
              onMonitorNodesBatch={handleMonitorNodesBatch}
              onSubscribeAlarmArea={handleSubscribeAlarmAreaFromExplorer}
              onRecordTagValues={(values) =>
                applyTagValues(values, { allowPaused: true })
              }
              onNavigateToMonitoring={() => setActiveSection('monitoring')}
              onNavigateToAlarms={() => setActiveSection('alarms')}
            />
          )}

          {activeSection === 'monitoring' && (
            <MonitoringView
              sessions={sessions}
              monitoredTags={monitoredTags}
              isRunning={monitoringRunning}
              realtimeStatus={realtimeStatus}
              onStartMonitoring={handleStartMonitoring}
              onStopMonitoring={handleStopMonitoring}
              onReadBatch={handleReadBatch}
              onSubscribeManualNode={handleSubscribeManualNode}
              onUnsubscribeNode={handleUnsubscribeNode}
              onRemoveTags={handleUnsubscribeTags}
              onUnsubscribeAll={handleUnsubscribeAll}
            />
          )}

          {activeSection === 'alarms' && (
            <AlarmsView
              systemInfo={systemInfo}
              sessions={sessions}
              alarms={alarms}
              subscribedSessionIds={subscribedAlarmSessions}
              onSubscribeAlarms={handleSubscribeAlarms}
              onUnsubscribeAlarms={handleUnsubscribeAlarms}
              onReloadAlarms={handleReloadAlarms}
            />
          )}

          {activeSection === 'certificates' && <CertificatesView />}

          {activeSection === 'dcom' && <DcomAssistantView />}

          {activeSection === 'logs' && (
            <LogsView
              logs={appLogs}
              logFilePath={currentLogFile}
              realtimeStatus={realtimeStatus}
              onReplaceLogs={handleReplaceLogs}
              onClearLocalLogs={handleClearLocalLogs}
            />
          )}

          {activeSection === 'system' && (
            <SystemDiagnosticsView
              systemInfo={systemInfo}
              hubHealthy={hubHealthy}
              refreshing={refreshingSystem}
              refreshError={refreshError}
              lastUpdatedUtc={lastUpdatedUtc}
              onRefresh={handleRefreshSystem}
            />
          )}
        </main>
      </div>

      <ConnectServerModal
        open={connectModalOpen}
        server={connectTargetServer}
        systemInfo={systemInfo}
        initialCredentials={connectInitialCreds}
        onClose={() => setConnectModalOpen(false)}
        onConnected={handleSessionConnected}
        onOpenCertificates={() => {
          setConnectModalOpen(false);
          setActiveSection('certificates');
        }}
      />

      <ShutdownDialog
        open={shutdownDialogOpen}
        submitting={shutdownSubmitting}
        errorMessage={shutdownError}
        onCancel={() => {
          if (!shutdownSubmitting) {
            setShutdownDialogOpen(false);
            setShutdownError(null);
          }
        }}
        onConfirm={() => void handleConfirmShutdown()}
      />
    </div>
  );
}

export default App;
