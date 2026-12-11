import type { KeyboardEvent } from 'react';
import {
  Activity,
  BellRing,
  Cpu,
  FolderTree,
  Radar,
  ScrollText,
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
  unreadLogErrorCount?: number;
  onSelectSection: (section: NavSectionId) => void;
  onCloseMobile: () => void;
}

interface NavItemDefinition {
  id: NavSectionId;
  label: string;
  icon: typeof Radar;
}

interface NavGroupDefinition {
  title: string;
  items: NavItemDefinition[];
}

const NAV_GROUPS: NavGroupDefinition[] = [
  {
    title: 'OPERAÇÃO',
    items: [
      { id: 'scanner', label: 'Scanner', icon: Radar },
      { id: 'explorer', label: 'Explorer', icon: FolderTree },
      { id: 'monitoring', label: 'Monitoramento', icon: Activity },
      { id: 'alarms', label: 'Alarmes (A&E)', icon: BellRing },
    ],
  },
  {
    title: 'SISTEMA',
    items: [
      { id: 'certificates', label: 'Certificados', icon: ShieldCheck },
      { id: 'dcom', label: 'DCOM', icon: Wrench },
      { id: 'logs', label: 'Logs', icon: ScrollText },
      { id: 'system', label: 'Diagnóstico', icon: Cpu },
    ],
  },
];

const FLAT_NAV_ITEMS: NavItemDefinition[] = NAV_GROUPS.flatMap((g) => g.items);

export function SidebarNav({
  activeSection,
  systemInfo,
  mobileOpen,
  sessionCount = 0,
  monitoredCount = 0,
  alarmCount = 0,
  unreadLogErrorCount = 0,
  onSelectSection,
  onCloseMobile,
}: SidebarNavProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const currentIndex = FLAT_NAV_ITEMS.findIndex(
      (item) => item.id === activeSection,
    );
    if (currentIndex === -1) return;

    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % FLAT_NAV_ITEMS.length;
    } else if (event.key === 'ArrowUp') {
      nextIndex =
        (currentIndex - 1 + FLAT_NAV_ITEMS.length) % FLAT_NAV_ITEMS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = FLAT_NAV_ITEMS.length - 1;
    }

    if (nextIndex !== null) {
      event.preventDefault();
      const targetItem = FLAT_NAV_ITEMS[nextIndex];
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
        title: `${monitoredCount} tag(s) na lista`,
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
          danger: false,
          title: `${alarmCount} evento(s) recebidos`,
        };
      }
    }
    if (item.id === 'logs' && unreadLogErrorCount > 0 && activeSection !== 'logs') {
      return {
        text: unreadLogErrorCount > 99 ? '99+' : String(unreadLogErrorCount),
        live: false,
        danger: true,
        title: `${unreadLogErrorCount} erro(s) novo(s) nos logs`,
      };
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
        <nav
          className="sidebar-nav-groups"
          aria-label="Seções principais"
          onKeyDown={handleKeyDown}
        >
          {NAV_GROUPS.map((group) => (
            <div key={group.title} className="sidebar-group">
              <div className="sidebar-section-label">{group.title}</div>
              <ul className="nav-list">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeSection === item.id;
                  const badge = resolveBadge(item);

                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        data-nav-id={item.id}
                        className={`nav-item-btn ${
                          isActive ? 'nav-item-btn--active' : ''
                        }`}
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
                              badge.live
                                ? 'nav-item-badge--live'
                                : 'danger' in badge && badge.danger
                                  ? 'nav-item-badge--danger'
                                  : ''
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
            </div>
          ))}
        </nav>

        <div className="sidebar-footer" aria-label="Resumo local do runtime">
          <div className="sidebar-meta-row">
            <span>Worker Classic</span>
            <span
              className={`sidebar-meta-value ${
                systemInfo.workerClassic.status === 'running'
                  ? 'sidebar-meta-value--ok'
                  : systemInfo.workerClassic.status === 'stopped'
                    ? 'sidebar-meta-value--warn'
                    : ''
              }`}
              data-testid="sidebar-worker-classic-status"
            >
              {workerStatusLabel}
            </span>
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
