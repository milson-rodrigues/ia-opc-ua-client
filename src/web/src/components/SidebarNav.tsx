import type { KeyboardEvent } from 'react';
import {
  Activity,
  BellRing,
  Cpu,
  FolderTree,
  Radar,
} from 'lucide-react';
import type { NavSectionId, SystemInfo } from '../types/hub';

interface SidebarNavProps {
  activeSection: NavSectionId;
  systemInfo: SystemInfo;
  mobileOpen: boolean;
  onSelectSection: (section: NavSectionId) => void;
  onCloseMobile: () => void;
}

interface NavItemDefinition {
  id: NavSectionId;
  label: string;
  icon: typeof Radar;
  badge?: string;
  live?: boolean;
}

const NAV_ITEMS: NavItemDefinition[] = [
  { id: 'scanner', label: 'Scanner de IP', icon: Radar },
  { id: 'explorer', label: 'Servidores & Explorer', icon: FolderTree },
  { id: 'monitoring', label: 'Monitoramento (UA / DA)', icon: Activity },
  { id: 'alarms', label: 'Alarmes & Eventos (A&E)', icon: BellRing },
  { id: 'system', label: 'Sistema & Diagnóstico', icon: Cpu, badge: 'LIVE', live: true },
];

export function SidebarNav({
  activeSection,
  systemInfo,
  mobileOpen,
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
                const aeUnavailable =
                  item.id === 'alarms' && !systemInfo.protocols.opcAe.supported;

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
                      {item.badge ? (
                        <span
                          className={`nav-item-badge ${
                            item.live ? 'nav-item-badge--live' : ''
                          }`}
                        >
                          {item.badge}
                        </span>
                      ) : aeUnavailable ? (
                        <span
                          className="nav-item-badge"
                          title={
                            systemInfo.protocols.opcAe.reason ??
                            'Indisponível nesta plataforma'
                          }
                        >
                          OFF
                        </span>
                      ) : null}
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
