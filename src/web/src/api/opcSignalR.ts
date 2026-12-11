import {
  HubConnection,
  HubConnectionBuilder,
  LogLevel,
} from '@microsoft/signalr';
import type {
  AlarmEvent,
  AppLogEntry,
  RealtimeStatus,
  ServerSession,
  TagValue,
} from '../types/hub';

export interface OpcRealtimeHandlers {
  onTagValuesUpdated: (values: TagValue[]) => void;
  onAlarmEventsReceived: (events: AlarmEvent[]) => void;
  onSessionStateChanged: (session: ServerSession) => void;
  onLogEntry?: (entry: AppLogEntry) => void;
  onStatusChanged: (status: RealtimeStatus) => void;
}

export interface OpcRealtimeClient {
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

function resolveHubUrl(): string | null {
  if (typeof window === 'undefined' || !window.location) {
    return null;
  }
  const { protocol, origin } = window.location;
  if ((protocol === 'http:' || protocol === 'https:') && origin && origin !== 'null') {
    return `${origin}/hubs/opc`;
  }
  return null;
}

/**
 * Creates a resilient SignalR connection to /hubs/opc using cookie auth
 * (withCredentials: true) and automatic reconnection.
 */
export function createOpcRealtimeClient(
  handlers: OpcRealtimeHandlers,
): OpcRealtimeClient {
  let stopped = false;
  let retryTimer: number | null = null;

  const hubUrl = resolveHubUrl();
  let connection: HubConnection | null = null;

  if (hubUrl) {
    try {
      connection = new HubConnectionBuilder()
        .withUrl(hubUrl, {
          withCredentials: true,
        })
        .withAutomaticReconnect([0, 1500, 3000, 5000, 10000])
        .configureLogging(LogLevel.None)
        .build();
    } catch {
      connection = null;
    }
  }

  if (!connection) {
    return {
      start: async () => {
        handlers.onStatusChanged('disconnected');
      },
      stop: async () => {
        stopped = true;
      },
    };
  }

  connection.on('TagValuesUpdated', (payload: TagValue[] | TagValue) => {
    const items = Array.isArray(payload) ? payload : payload ? [payload] : [];
    if (items.length > 0) {
      handlers.onTagValuesUpdated(items);
    }
  });

  connection.on('AlarmEventsReceived', (payload: AlarmEvent[] | AlarmEvent) => {
    const items = Array.isArray(payload) ? payload : payload ? [payload] : [];
    if (items.length > 0) {
      handlers.onAlarmEventsReceived(items);
    }
  });

  connection.on('SessionStateChanged', (session: ServerSession) => {
    if (session && typeof session.sessionId === 'string') {
      handlers.onSessionStateChanged(session);
    }
  });

  connection.on('LogEntry', (entry: AppLogEntry) => {
    if (entry && typeof entry.id === 'number') {
      handlers.onLogEntry?.(entry);
    }
  });

  connection.onreconnecting(() => {
    if (!stopped) {
      handlers.onStatusChanged('reconnecting');
    }
  });

  connection.onreconnected(() => {
    if (!stopped) {
      handlers.onStatusChanged('connected');
    }
  });

  connection.onclose(() => {
    if (!stopped) {
      handlers.onStatusChanged('disconnected');
    }
  });

  const scheduleReconnect = () => {
    if (stopped || retryTimer !== null) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      if (!stopped) {
        void start();
      }
    }, 5000);
  };

  const start = async (): Promise<void> => {
    if (stopped || !connection) return;
    handlers.onStatusChanged('connecting');
    try {
      await connection.start();
      if (!stopped) {
        handlers.onStatusChanged('connected');
      }
    } catch {
      if (!stopped) {
        handlers.onStatusChanged('reconnecting');
        scheduleReconnect();
      }
    }
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    try {
      await connection?.stop();
    } catch {
      // Ignore stop errors during teardown
    }
    handlers.onStatusChanged('disconnected');
  };

  return { start, stop };
}
