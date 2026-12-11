import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: ComponentType<{
    size?: number;
    'aria-hidden'?: boolean | 'true' | 'false';
  }>;
  danger?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onSelect: () => void;
}

export interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  ariaLabel: string;
  items: ContextMenuItem[];
  onClose: () => void;
}

const VIEWPORT_MARGIN = 8;

export function ContextMenu({
  open,
  x,
  y,
  ariaLabel,
  items,
  onClose,
}: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [position, setPosition] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    if (!open) return;

    const menuEl = menuRef.current;
    if (!menuEl) {
      setPosition({ left: x, top: y });
      return;
    }

    const rect = menuEl.getBoundingClientRect();
    const maxLeft = Math.max(
      VIEWPORT_MARGIN,
      window.innerWidth - rect.width - VIEWPORT_MARGIN,
    );
    const maxTop = Math.max(
      VIEWPORT_MARGIN,
      window.innerHeight - rect.height - VIEWPORT_MARGIN,
    );

    const clampedLeft = Math.max(VIEWPORT_MARGIN, Math.min(x, maxLeft));
    const clampedTop = Math.max(VIEWPORT_MARGIN, Math.min(y, maxTop));
    setPosition({ left: clampedLeft, top: clampedTop });
  }, [open, x, y, items.length]);

  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    // Focus first enabled menu item on open
    const menuEl = menuRef.current;
    const firstEnabled = menuEl?.querySelector<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)',
    );
    firstEnabled?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onCloseRef.current();
      }
    };

    const handleKeyDownDocument = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    const handleScrollOrResize = () => {
      onCloseRef.current();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDownDocument);
    window.addEventListener('scroll', handleScrollOrResize, true);
    window.addEventListener('resize', handleScrollOrResize);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDownDocument);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [open]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const menuEl = menuRef.current;
    if (!menuEl) return;

    const buttons = Array.from(
      menuEl.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    );
    if (buttons.length === 0) return;

    const currentIndex = buttons.findIndex(
      (btn) => btn === document.activeElement,
    );

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next =
        currentIndex === -1 ? 0 : (currentIndex + 1) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev =
        currentIndex === -1
          ? buttons.length - 1
          : (currentIndex - 1 + buttons.length) % buttons.length;
      buttons[prev]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons[buttons.length - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      previousFocusRef.current?.focus();
    } else if (event.key === 'Tab') {
      onClose();
    }
  };

  if (!open || items.length === 0) {
    return null;
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      className="context-menu"
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
      onKeyDown={handleMenuKeyDown}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <div key={item.id} role="none">
            {item.dividerBefore && (
              <div role="separator" className="context-menu-divider" />
            )}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={`context-menu-item ${
                item.danger ? 'context-menu-item--danger' : ''
              }`}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
            >
              {Icon && <Icon size={14} aria-hidden="true" />}
              <span>{item.label}</span>
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
