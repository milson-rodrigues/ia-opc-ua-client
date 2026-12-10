import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createAuthSession,
  extractAndStripBootstrapToken,
  getHealth,
  getSystemInfo,
  HubApiError,
  requestShutdown,
} from './api/hubClient';
import { SessionGate } from './components/SessionGate';
import { ShutdownDialog } from './components/ShutdownDialog';
import { SidebarNav } from './components/SidebarNav';
import { TopBar } from './components/TopBar';
import type {
  NavSectionId,
  SessionPhase,
  SystemInfo,
  ThemeMode,
} from './types/hub';
import { AlarmsView } from './views/AlarmsView';
import { ExplorerView } from './views/ExplorerView';
import { MonitoringView } from './views/MonitoringView';
import { ScannerView } from './views/ScannerView';
import { SystemDiagnosticsView } from './views/SystemDiagnosticsView';

const THEME_STORAGE_KEY = 'ia-opc-client-theme';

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

  const bootstrapStartedRef = useRef(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access errors
    }
  }, [theme]);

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
      if (error instanceof HubApiError && (error.status === 401 || error.status === 403)) {
        setPhase('unauthorized');
        setGateError('Sua sessão expirou. Informe o token do terminal para continuar.');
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
      if (error instanceof HubApiError && (error.status === 401 || error.status === 403)) {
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
          onSelectSection={setActiveSection}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <main id="main-content" className="main-workspace" tabIndex={-1}>
          {activeSection === 'scanner' && <ScannerView systemInfo={systemInfo} />}
          {activeSection === 'explorer' && <ExplorerView />}
          {activeSection === 'monitoring' && <MonitoringView />}
          {activeSection === 'alarms' && <AlarmsView systemInfo={systemInfo} />}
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
