import { useEffect, useRef } from 'react';
import { AlertTriangle, Loader2, Power } from 'lucide-react';

interface ShutdownDialogProps {
  open: boolean;
  submitting: boolean;
  errorMessage: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ShutdownDialog({
  open,
  submitting,
  errorMessage,
  onCancel,
  onConfirm,
}: ShutdownDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    previousActiveElementRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelBtnRef.current?.focus();

    return () => {
      const previous = previousActiveElementRef.current;
      previousActiveElementRef.current = null;
      if (previous && previous.isConnected) {
        previous.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) {
        onCancel();
        return;
      }

      if (event.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );

        if (focusables.length === 0) {
          event.preventDefault();
          dialog.focus();
          return;
        }

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialog.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, submitting, onCancel]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) {
          onCancel();
        }
      }}
    >
      <div
        ref={dialogRef}
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shutdown-dialog-title"
        aria-describedby="shutdown-dialog-desc"
        tabIndex={-1}
      >
        <div className="modal-header">
          <span
            className="badge badge--danger"
            style={{ padding: '8px', borderRadius: 'var(--radius-md)' }}
            aria-hidden="true"
          >
            <AlertTriangle size={18} />
          </span>
          <div>
            <h2 id="shutdown-dialog-title" className="modal-title">
              Encerrar IA OPC Client Hub?
            </h2>
            <p id="shutdown-dialog-desc" className="modal-body" style={{ marginTop: 6 }}>
              Todas as sessões OPC UA ativas e o worker OPC Classic (quando em
              execução) serão finalizados de forma limpa e o servidor local será
              desligado.
            </p>
          </div>
        </div>

        {errorMessage && (
          <div className="notice-banner notice-banner--danger" role="alert">
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="modal-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="btn"
            onClick={onCancel}
            disabled={submitting}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn--danger-solid"
            onClick={onConfirm}
            disabled={submitting}
          >
            {submitting ? (
              <Loader2 size={15} className="spin" aria-hidden="true" />
            ) : (
              <Power size={15} aria-hidden="true" />
            )}
            <span>{submitting ? 'Encerrando...' : 'Confirmar encerramento'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
