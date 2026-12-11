import { Menu, Moon, Power, Radio, Sun, X } from 'lucide-react';
import type { SystemInfo, ThemeMode } from '../types/hub';

interface TopBarProps {
  systemInfo: SystemInfo;
  hubHealthy: boolean | null;
  theme: ThemeMode;
  mobileMenuOpen: boolean;
  isShuttingDown: boolean;
  onToggleTheme: () => void;
  onToggleMobileMenu: () => void;
  onRequestShutdown: () => void;
}

export function TopBar({
  systemInfo,
  hubHealthy,
  theme,
  mobileMenuOpen,
  isShuttingDown,
  onToggleTheme,
  onToggleMobileMenu,
  onRequestShutdown,
}: TopBarProps) {
  const hubStatusClass = isShuttingDown
    ? 'hub-status-pill hub-status-pill--danger'
    : hubHealthy === false
      ? 'hub-status-pill hub-status-pill--warn'
      : 'hub-status-pill hub-status-pill--ok';

  const hubLedClass = isShuttingDown
    ? 'led led--danger'
    : hubHealthy === false
      ? 'led led--warn'
      : 'led led--ok';

  const hubStatusText = isShuttingDown
    ? 'Encerrando Hub'
    : hubHealthy === false
      ? 'Hub degradado'
      : 'Hub ativo';

  return (
    <header className="topbar" role="banner">
      <div className="topbar-left">
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={onToggleMobileMenu}
          aria-label={
            mobileMenuOpen
              ? 'Fechar menu de navegação'
              : 'Abrir menu de navegação'
          }
          aria-expanded={mobileMenuOpen}
          aria-controls="workbench-sidebar"
        >
          {mobileMenuOpen ? (
            <X size={18} aria-hidden="true" />
          ) : (
            <Menu size={18} aria-hidden="true" />
          )}
        </button>

        <div className="brand-block">
          <span className="brand-mark" aria-hidden="true">
            <Radio size={16} />
          </span>
          <div className="brand-title-group">
            <span className="brand-name">
              {systemInfo.appName || 'IA OPC Client'}
            </span>
            <span className="version-tag" title="Versão do Hub">
              v{systemInfo.version}
            </span>
          </div>
        </div>
      </div>

      <div className="topbar-right">
        <div
          className={hubStatusClass}
          role="status"
          aria-live="polite"
          title="Status do Hub Web local em 127.0.0.1"
        >
          <span className={hubLedClass} aria-hidden="true" />
          <span className="hub-status-label">{hubStatusText}</span>
        </div>

        <button
          type="button"
          className="btn btn--icon"
          onClick={onToggleTheme}
          aria-label={
            theme === 'dark'
              ? 'Alternar para tema claro'
              : 'Alternar para tema escuro'
          }
          title={
            theme === 'dark'
              ? 'Alternar para tema claro'
              : 'Alternar para tema escuro'
          }
        >
          {theme === 'dark' ? (
            <Sun size={16} aria-hidden="true" />
          ) : (
            <Moon size={16} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          className="btn btn--danger-ghost"
          onClick={onRequestShutdown}
          disabled={isShuttingDown}
          aria-label="Encerrar Hub"
        >
          <Power size={15} aria-hidden="true" />
          <span>Encerrar</span>
        </button>
      </div>
    </header>
  );
}
