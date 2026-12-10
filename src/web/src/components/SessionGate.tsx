import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Loader2,
  PowerOff,
  Radio,
  RefreshCw,
} from 'lucide-react';
import type { SessionPhase } from '../types/hub';

interface SessionGateProps {
  phase: Exclude<SessionPhase, 'authenticated'>;
  errorMessage: string | null;
  submittingToken: boolean;
  onSubmitToken: (token: string) => Promise<void>;
  onRetryConnection: () => void;
}

export function SessionGate({
  phase,
  errorMessage,
  submittingToken,
  onSubmitToken,
  onRetryConnection,
}: SessionGateProps) {
  const [tokenInput, setTokenInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const cleaned = tokenInput.trim();
    if (!cleaned) {
      setLocalError('Informe o token de sessão exibido no terminal do Hub.');
      return;
    }
    setLocalError(null);
    await onSubmitToken(cleaned);
  };

  if (phase === 'bootstrapping') {
    return (
      <main className="gate-screen" aria-busy="true">
        <div className="gate-card">
          <div className="gate-head">
            <span className="brand-mark" aria-hidden="true">
              <Loader2 size={16} className="spin" />
            </span>
            <div>
              <h1 className="gate-title">Inicializando sessão segura</h1>
              <p className="gate-desc">
                Validando credencial efêmera e coletando capacidades do Hub local…
              </p>
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (phase === 'shutting_down' || phase === 'shutdown') {
    return (
      <main className="gate-screen">
        <div className="gate-card" role="status" aria-live="polite">
          <div className="gate-head">
            <span
              className="brand-mark"
              style={{
                color:
                  phase === 'shutdown'
                    ? 'var(--signal-ok-text)'
                    : 'var(--signal-warn-text)',
                borderColor:
                  phase === 'shutdown'
                    ? 'var(--signal-ok-border)'
                    : 'var(--signal-warn-border)',
                background:
                  phase === 'shutdown'
                    ? 'var(--signal-ok-bg)'
                    : 'var(--signal-warn-bg)',
              }}
              aria-hidden="true"
            >
              {phase === 'shutdown' ? (
                <PowerOff size={16} />
              ) : (
                <Loader2 size={16} className="spin" />
              )}
            </span>
            <div>
              <h1 className="gate-title">
                {phase === 'shutdown'
                  ? 'Hub encerrado com segurança'
                  : 'Encerrando IA OPC Client Hub…'}
              </h1>
            </div>
          </div>

          <p className="gate-desc">
            {phase === 'shutdown'
              ? 'O processo local do IA OPC Client foi finalizado de forma limpa. Você já pode fechar esta aba do navegador ou iniciar o executável novamente quando precisar.'
              : 'Sinal de desligamento enviado ao Hub. Aguardando finalização limpa das sessões e workers.'}
          </p>

          {phase === 'shutdown' && (
            <div className="notice-banner" style={{ alignItems: 'center' }}>
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>Nenhum serviço local permanece ativo nesta sessão.</span>
            </div>
          )}
        </div>
      </main>
    );
  }

  if (phase === 'offline') {
    return (
      <main className="gate-screen">
        <div className="gate-card" role="alert">
          <div className="gate-head">
            <span className="brand-mark" aria-hidden="true">
              <Radio size={16} />
            </span>
            <div>
              <h1 className="gate-title">Hub local inacessível</h1>
            </div>
          </div>
          <p className="gate-desc">
            Não foi possível conectar ao backend local em{' '}
            <span className="mono">127.0.0.1</span>. Verifique se o executável do
            IA OPC Client está em execução.
          </p>
          {errorMessage && (
            <div className="notice-banner notice-banner--danger">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}
          <div>
            <button
              type="button"
              className="btn btn--primary"
              onClick={onRetryConnection}
            >
              <RefreshCw size={15} aria-hidden="true" />
              <span>Tentar novamente</span>
            </button>
          </div>
        </div>
      </main>
    );
  }

  // Unauthorized / Session expired
  const displayedError = localError ?? errorMessage;

  return (
    <main className="gate-screen">
      <div className="gate-card">
        <div className="gate-head">
          <span className="brand-mark" aria-hidden="true">
            <KeyRound size={16} />
          </span>
          <div>
            <h1 className="gate-title">Sessão expirada ou não autenticada</h1>
          </div>
        </div>

        <p className="gate-desc">
          O Hub local exige o token de sessão efêmero gerado na inicialização.
          Copie o token exibido no terminal do <strong>IA OPC Client</strong> e
          cole abaixo para reabrir a sessão.
        </p>

        <form onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="session-token-input" className="field-label">
              Token de sessão do terminal
            </label>
            <input
              id="session-token-input"
              name="token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              className={`input input--mono ${displayedError ? 'input--error' : ''}`}
              placeholder="Cole o token exibido ao iniciar o Hub"
              value={tokenInput}
              onChange={(event) => {
                setTokenInput(event.target.value);
                if (localError) setLocalError(null);
              }}
              disabled={submittingToken}
              aria-invalid={Boolean(displayedError)}
              aria-describedby={displayedError ? 'session-token-error' : undefined}
            />
            {displayedError && (
              <div id="session-token-error" className="field-error" role="alert">
                <AlertCircle size={14} aria-hidden="true" />
                <span>{displayedError}</span>
              </div>
            )}
          </div>

          <div style={{ marginTop: 'var(--space-4)', display: 'flex', gap: 'var(--space-2)' }}>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={submittingToken}
            >
              {submittingToken ? (
                <Loader2 size={15} className="spin" aria-hidden="true" />
              ) : (
                <KeyRound size={15} aria-hidden="true" />
              )}
              <span>{submittingToken ? 'Validando…' : 'Autenticar sessão'}</span>
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
