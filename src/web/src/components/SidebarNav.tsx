import type { KeyboardEvent } from 'react';
import {
  Activity,
  BellRing,
  Cpu,
  FolderTree,
  Radar,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { NavSectionId, SystemInfo } from '../types/hub';

interface SidebarNavProps {
  activeSection: NavSectionId;
  systemInfo: SystemInfo;
  mobileOpen: boolean;
  sessionCount?: number;
  monitoredCount?: number;
  alarmCount?: number;
  onSelectSection: (section: NavSectionId) => void;
  onCloseMobile: () => void;
}

interface NavItemDefinition {
  id: NavSectionId;
  label: string;
  icon: typeof Radar;
  staticBadge?: string;
  live?: boolean;
}

const NAV_ITEMS: NavItemDefinition[] = [
  { id: 'scanner', label: 'Scanner de IP', icon: Radar },
  { id: 'explorer', label: 'Servidores & Explorer', icon: FolderTree },
  { id: 'monitoring', label: 'Monitoramento (UA / DA)', icon: Activity },
  { id: 'alarms', label: 'Alarmes & Eventos (A&E)', icon: BellRing },
  { id: 'certificates', label: 'Certificados (PKI)', icon: ShieldCheck },
  { id: 'dcom', label: 'Assistente DCOM', icon: Wrench },
  {
    id: 'system',
    label: 'Sistema & Diagnóstico',
    icon: Cpu,
    staticBadge: 'LIVE',
    live: true,
  },
];

export function SidebarNav({
  activeSection,
  systemInfo,
  mobileOpen,
  sessionCount = 0,
  monitoredCount = 0,
  alarmCount = 0,
  onSelectSection,
  onCloseMobile,
}: SidebarNavProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const currentIndex = NAV_ITEMS.findIndex((item) => item.id === activeSection);
    if (currentIndex === -1) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % NAV_ITEMS.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + NAV_ITEMS.length) % NAV_ITEMS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = NAV_ITEMS.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const targetItem = NAV_ITEMS[nextIndex];
      onSelectSection(targetItem.id);
      const nextButton = event.currentTarget.querySelector<HTMLButtonElement>(
        `[data-nav-id="${targetItem.id}"]`,
      );
      nextButton?.focus();
    }
  };

  const workerStatusLabel = (() => {
    switch (systemInfo.workerClassic.status) {
      case 'running':
        return 'RUNNING';
      case 'stopped':
        return 'STOPPED';
      case 'unavailable':
        return 'UNAVAILABLE';
      case 'unsupported':
        return 'N/A';
    }
  })();

  const resolveBadge = (item: NavItemDefinition) => {
    if (item.staticBadge) {
      return { text: item.staticBadge, live: Boolean(item.live), title: undefined };
    }
    if (item.id === 'explorer' && sessionCount > 0) {
      return {
        text: String(sessionCount),
        live: true,
        title: `${sessionCount} sessão(ões) ativa(s)`,
      };
    }
    if (item.id === 'monitoring' && monitoredCount > 0) {
      return {
        text: String(monitoredCount),
        live: true,
        title: `${monitoredCount} tag(s) monitorada(s)`,
      };
    }
    if (item.id === 'alarms') {
      if (!systemInfo.protocols.opcAe.supported) {
        return {
          text: 'OFF',
          live: false,
          title:
            systemInfo.protocols.opcAe.reason ?? 'Indisponível nesta plataforma',
        };
      }
      if (alarmCount > 0) {
        return {
          text: String(alarmCount),
          live: true,
          title: `${alarmCount} evento(s) recebidos`,
        };
      }
    }
    return null;
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="sidebar-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        id="workbench-sidebar"
        className={`sidebar ${mobileOpen ? 'sidebar--open' : ''}`}
        aria-label="Navegação do workbench"
      >
        <div>
          <div className="sidebar-section-label">Workbench OPC</div>
          <nav aria-label="Seções principais">
            <ul className="nav-list" onKeyDown={handleKeyDown}>
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                const badge = resolveBadge(item);

                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      data-nav-id={item.id}
                      className={`nav-item-btn ${isActive ? 'nav-item-btn--active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => {
                        onSelectSection(item.id);
                        onCloseMobile();
                      }}
                    >
                      <span className="nav-item-left">
                        <Icon
                          size={16}
                          className="nav-item-icon"
                          aria-hidden="true"
                        />
                        <span className="nav-item-label">{item.label}</span>
                      </span>
                      {badge && (
                        <span
                          className={`nav-item-badge ${
                            badge.live ? 'nav-item-badge--live' : ''
                          }`}
                          title={badge.title}
                        >
                          {badge.text}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
        </div>

        <div className="sidebar-footer" aria-label="Resumo local do runtime">
          <div className="sidebar-meta-row">
            <span>RID</span>
            <span className="sidebar-meta-value">{systemInfo.runtimeIdentifier}</span>
          </div>
          <div className="sidebar-meta-row">
            <span>Worker Classic</span>
            <span className="sidebar-meta-value">{workerStatusLabel}</span>
          </div>
          <div className="sidebar-meta-row">
            <span>Escopo</span>
            <span className="sidebar-meta-value">127.0.0.1</span>
          </div>
        </div>
      </aside>
    </>
  );
}
