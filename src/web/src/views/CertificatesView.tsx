import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileKey2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  exportOwnCertificate,
  getCertificates,
  HubApiError,
  importCertificate,
  regenerateOwnCertificate,
  updateCertificateTrust,
} from '../api/hubClient';
import type { CertificateInfo, CertificateTrustAction } from '../types/hub';
import { readFileAsBase64, triggerBlobDownload } from '../utils/exportData';
import { formatUtcTimestamp } from '../utils/formatters';

type CertTab = 'trusted' | 'rejected' | 'import';

function getValidityBadge(notAfterUtc: string): {
  label: string;
  className: string;
} {
  const expiryMs = new Date(notAfterUtc).getTime();
  if (Number.isNaN(expiryMs)) {
    return { label: 'Validade desconhecida', className: 'badge badge--neutral' };
  }
  const now = Date.now();
  const daysLeft = Math.floor((expiryMs - now) / 86_400_000);
  if (daysLeft < 0) {
    return { label: 'Expirado', className: 'badge badge--danger' };
  }
  if (daysLeft <= 30) {
    return { label: `Expira em ${daysLeft}d`, className: 'badge badge--warn' };
  }
  return { label: `Válido (${daysLeft}d)`, className: 'badge badge--ok' };
}

export function CertificatesView() {
  const [certificates, setCertificates] = useState<CertificateInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<CertTab>('trusted');
  const [copiedThumbprint, setCopiedThumbprint] = useState<string | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'der' | 'pem' | null>(null);
  const [busyThumbprint, setBusyThumbprint] = useState<string | null>(null);

  const [regenConfirmOpen, setRegenConfirmOpen] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const cancelRegenRef = useRef<HTMLButtonElement | null>(null);

  const [importTrust, setImportTrust] = useState(true);
  const [importing, setImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadCertificates = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const list = await getCertificates();
      setCertificates(list);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao carregar repositório de certificados OPC UA.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadCertificates();
  }, [loadCertificates]);

  useEffect(() => {
    if (!regenConfirmOpen) return;
    cancelRegenRef.current?.focus();
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !regenerating) {
        setRegenConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [regenConfirmOpen, regenerating]);

  const ownCert = useMemo(
    () => certificates.find((c) => c.store === 'own') ?? null,
    [certificates],
  );
  const trustedCerts = useMemo(
    () => certificates.filter((c) => c.store === 'trusted'),
    [certificates],
  );
  const rejectedCerts = useMemo(
    () => certificates.filter((c) => c.store === 'rejected'),
    [certificates],
  );

  const displayedList = activeTab === 'trusted' ? trustedCerts : rejectedCerts;

  const handleCopyThumbprint = async (thumbprint: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(thumbprint);
        setCopiedThumbprint(thumbprint);
        window.setTimeout(() => setCopiedThumbprint(null), 1800);
      }
    } catch {
      setCopiedThumbprint(null);
    }
  };

  const handleExportOwn = async (format: 'der' | 'pem') => {
    setExportingFormat(format);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { blob, fileName } = await exportOwnCertificate(format);
      triggerBlobDownload(blob, fileName);
      setStatusMsg(`Certificado público exportado (${fileName}).`);
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : `Falha ao exportar certificado .${format.toUpperCase()}.`,
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const handleConfirmRegenerate = async () => {
    setRegenerating(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const updated = await regenerateOwnCertificate();
      setRegenConfirmOpen(false);
      setStatusMsg(
        `Novo certificado próprio gerado com sucesso (Thumbprint: ${updated.thumbprint}).`,
      );
      await loadCertificates();
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao regenerar certificado próprio.',
      );
      setRegenConfirmOpen(false);
    } finally {
      setRegenerating(false);
    }
  };

  const handleTrustAction = async (
    cert: CertificateInfo,
    action: CertificateTrustAction,
  ) => {
    setBusyThumbprint(cert.thumbprint);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await updateCertificateTrust({ thumbprint: cert.thumbprint, action });
      const actionLabel =
        action === 'trust'
          ? 'movido para Confiáveis'
          : action === 'reject'
            ? 'movido para Rejeitados'
            : 'removido do repositório';
      setStatusMsg(`Certificado "${cert.subject}" ${actionLabel}.`);
      await loadCertificates();
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : 'Falha ao atualizar confiança do certificado.',
      );
    } finally {
      setBusyThumbprint(null);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setImporting(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const base64 = await readFileAsBase64(file);
      const imported = await importCertificate({
        certificateBase64: base64,
        fileName: file.name,
        trust: importTrust,
      });
      setStatusMsg(
        `Certificado "${imported.subject || file.name}" importado para ${
          importTrust ? 'Confiáveis' : 'Rejeitados'
        }.`,
      );
      setActiveTab(importTrust ? 'trusted' : 'rejected');
      await loadCertificates();
    } catch (error) {
      setErrorMsg(
        error instanceof HubApiError
          ? error.detail ?? error.message
          : error instanceof Error
            ? error.message
            : 'Falha ao importar arquivo de certificado.',
      );
    } finally {
      setImporting(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const ownValidity = ownCert ? getValidityBadge(ownCert.notAfterUtc) : null;

  return (
    <section aria-labelledby="certificates-heading">
      <div className="view-header">
        <h1 id="certificates-heading" className="view-title">
          Certificados OPC UA (PKI)
        </h1>

        <div className="view-actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void loadCertificates()}
            disabled={loading}
          >
            {loading ? (
              <Loader2 size={14} className="spin" aria-hidden="true" />
            ) : (
              <RefreshCw size={14} aria-hidden="true" />
            )}
            <span>Atualizar PKI</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="notice-banner notice-banner--danger" role="alert">
          <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="notice-banner notice-banner--info" role="status">
          <CheckCircle2 size={16} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Compact Own Certificate Summary */}
      <div className="panel">
        <div className="panel-header" style={{ flexWrap: 'wrap' }}>
          <h2 className="panel-title">
            <FileKey2 size={15} aria-hidden="true" />
            <span>Certificado Próprio (Own)</span>
            {ownValidity && (
              <span className={ownValidity.className}>{ownValidity.label}</span>
            )}
          </h2>
          <div className="toolbar-inline">
            <button
              type="button"
              className="btn btn--sm"
              disabled={!ownCert || exportingFormat !== null}
              onClick={() => void handleExportOwn('der')}
            >
              {exportingFormat === 'der' ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              <span>Exportar .DER</span>
            </button>

            <button
              type="button"
              className="btn btn--sm"
              disabled={!ownCert || exportingFormat !== null}
              onClick={() => void handleExportOwn('pem')}
            >
              {exportingFormat === 'pem' ? (
                <Loader2 size={13} className="spin" aria-hidden="true" />
              ) : (
                <Download size={13} aria-hidden="true" />
              )}
              <span>Exportar .PEM</span>
            </button>

            <button
              type="button"
              className="btn btn--danger-ghost btn--sm"
              disabled={regenerating}
              onClick={() => setRegenConfirmOpen(true)}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>Regenerar</span>
            </button>
          </div>
        </div>

        {loading && !ownCert ? (
          <div className="empty-state" aria-busy="true">
            <Loader2 size={18} className="spin" aria-hidden="true" />
            <h3 className="empty-state-title">Carregando certificado próprio…</h3>
          </div>
        ) : !ownCert ? (
          <div className="empty-state">
            <h3 className="empty-state-title">Certificado próprio não encontrado</h3>
            <p className="empty-state-desc">
              Clique em &ldquo;Regenerar&rdquo; para criar o certificado local.
            </p>
          </div>
        ) : (
          <div className="cert-own-grid">
            <div className="cert-own-item">
              <span className="cert-own-label">Subject</span>
              <span className="cert-own-value mono">{ownCert.subject}</span>
            </div>

            <div className="cert-own-item">
              <span className="cert-own-label">Thumbprint (SHA-1)</span>
              <div className="toolbar-inline" style={{ gap: 6 }}>
                <span className="cert-own-value mono">{ownCert.thumbprint}</span>
                <button
                  type="button"
                  className="btn btn--sm"
                  style={{ minHeight: 24, padding: '0 6px', fontSize: 11 }}
                  onClick={() => void handleCopyThumbprint(ownCert.thumbprint)}
                  aria-label="Copiar thumbprint do certificado próprio"
                >
                  {copiedThumbprint === ownCert.thumbprint ? (
                    <Check size={12} aria-hidden="true" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  <span>
                    {copiedThumbprint === ownCert.thumbprint ? 'Copiado' : 'Copiar'}
                  </span>
                </button>
              </div>
            </div>

            <div className="cert-own-item">
              <span className="cert-own-label">Validade (UTC)</span>
              <span className="cert-own-value mono">
                {formatUtcTimestamp(ownCert.notBeforeUtc)} →{' '}
                {formatUtcTimestamp(ownCert.notAfterUtc)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Trusted, Rejected & Import Tabs */}
      <div className="panel">
        <div className="tabs-bar" role="tablist" aria-label="Repositórios de certificados">
          <button
            type="button"
            role="tab"
            id="tab-trusted"
            aria-selected={activeTab === 'trusted'}
            aria-controls="panel-certificates-content"
            className={`tab-btn ${activeTab === 'trusted' ? 'tab-btn--active' : ''}`}
            onClick={() => setActiveTab('trusted')}
          >
            <ShieldCheck size={15} aria-hidden="true" />
            <span>Confiáveis</span>
            <span className="badge badge--ok">{trustedCerts.length}</span>
          </button>

          <button
            type="button"
            role="tab"
            id="tab-rejected"
            aria-selected={activeTab === 'rejected'}
            aria-controls="panel-certificates-content"
            className={`tab-btn ${activeTab === 'rejected' ? 'tab-btn--active' : ''}`}
            onClick={() => setActiveTab('rejected')}
          >
            <ShieldAlert size={15} aria-hidden="true" />
            <span>Rejeitados</span>
            <span
              className={`badge ${
                rejectedCerts.length > 0 ? 'badge--warn' : 'badge--neutral'
              }`}
            >
              {rejectedCerts.length}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            id="tab-import"
            aria-selected={activeTab === 'import'}
            aria-controls="panel-certificates-content"
            className={`tab-btn ${activeTab === 'import' ? 'tab-btn--active' : ''}`}
            onClick={() => setActiveTab('import')}
          >
            <Upload size={15} aria-hidden="true" />
            <span>Importar</span>
          </button>
        </div>

        <div
          id="panel-certificates-content"
          role="tabpanel"
          aria-labelledby={`tab-${activeTab}`}
          className={
            activeTab === 'import' ? 'panel-body' : 'panel-body panel-body--flush'
          }
        >
          {activeTab === 'import' ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 16,
                flexWrap: 'wrap',
              }}
            >
              <label
                htmlFor="cert-import-trust"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                <input
                  id="cert-import-trust"
                  type="checkbox"
                  checked={importTrust}
                  onChange={(e) => setImportTrust(e.target.checked)}
                  disabled={importing}
                />
                <span>Importar diretamente para Confiáveis (Trusted)</span>
              </label>

              <div className="toolbar-inline">
                <input
                  ref={fileInputRef}
                  id="cert-import-file"
                  type="file"
                  accept=".der,.cer,.crt,.pem"
                  className="sr-only"
                  onChange={(e) => void handleFileChange(e)}
                  disabled={importing}
                />
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={importing}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {importing ? (
                    <Loader2 size={14} className="spin" aria-hidden="true" />
                  ) : (
                    <Upload size={14} aria-hidden="true" />
                  )}
                  <span>
                    {importing ? 'Importando…' : 'Selecionar arquivo .der / .cer'}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Subject / ApplicationUri</th>
                    <th scope="col">Thumbprint</th>
                    <th scope="col">Validade</th>
                    <th scope="col">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedList.length === 0 ? (
                    <tr>
                      <td colSpan={4} style={{ padding: 0, borderBottom: 0 }}>
                        <div className="empty-state">
                          <span className="empty-state-icon" aria-hidden="true">
                            {activeTab === 'trusted' ? (
                              <ShieldCheck size={20} />
                            ) : (
                              <ShieldAlert size={20} />
                            )}
                          </span>
                          <h3 className="empty-state-title">
                            {activeTab === 'trusted'
                              ? 'Nenhum certificado confiável armazenado'
                              : 'Nenhum certificado rejeitado pendente'}
                          </h3>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    displayedList.map((cert) => {
                      const validity = getValidityBadge(cert.notAfterUtc);
                      const isBusy = busyThumbprint === cert.thumbprint;
                      return (
                        <tr key={`${cert.store}-${cert.thumbprint}`}>
                          <td>
                            <div className="server-cell-title">{cert.subject}</div>
                            {cert.applicationUri && (
                              <div className="field-hint mono" style={{ marginTop: 2 }}>
                                {cert.applicationUri}
                              </div>
                            )}
                            <div className="field-hint" style={{ marginTop: 2 }}>
                              Emissor: {cert.issuer}
                            </div>
                          </td>
                          <td className="mono" style={{ fontSize: 12, wordBreak: 'break-all' }}>
                            {cert.thumbprint}
                          </td>
                          <td>
                            <div>
                              <span className={validity.className}>{validity.label}</span>
                            </div>
                            <div className="field-hint mono" style={{ marginTop: 4 }}>
                              até {formatUtcTimestamp(cert.notAfterUtc)}
                            </div>
                          </td>
                          <td>
                            <div className="toolbar-inline">
                              {activeTab === 'rejected' ? (
                                <button
                                  type="button"
                                  className="btn btn--primary btn--sm"
                                  disabled={isBusy}
                                  onClick={() => void handleTrustAction(cert, 'trust')}
                                >
                                  {isBusy ? (
                                    <Loader2 size={13} className="spin" aria-hidden="true" />
                                  ) : (
                                    <ShieldCheck size={13} aria-hidden="true" />
                                  )}
                                  <span>Confiar</span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn btn--sm"
                                  disabled={isBusy}
                                  onClick={() => void handleTrustAction(cert, 'reject')}
                                >
                                  {isBusy ? (
                                    <Loader2 size={13} className="spin" aria-hidden="true" />
                                  ) : (
                                    <ShieldX size={13} aria-hidden="true" />
                                  )}
                                  <span>Rejeitar</span>
                                </button>
                              )}

                              <button
                                type="button"
                                className="btn btn--danger-ghost btn--sm"
                                disabled={isBusy}
                                onClick={() => void handleTrustAction(cert, 'delete')}
                                aria-label={`Remover certificado ${cert.subject}`}
                              >
                                <Trash2 size={13} aria-hidden="true" />
                                <span>Remover</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Regenerate Confirmation Modal */}
      {regenConfirmOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !regenerating) {
              setRegenConfirmOpen(false);
            }
          }}
        >
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="regen-cert-title"
            aria-describedby="regen-cert-desc"
          >
            <div className="modal-header">
              <span
                className="badge badge--warn"
                style={{ padding: 8, borderRadius: 'var(--radius-md)' }}
                aria-hidden="true"
              >
                <AlertTriangle size={18} />
              </span>
              <div>
                <h2 id="regen-cert-title" className="modal-title">
                  Regenerar certificado próprio OPC UA?
                </h2>
                <p id="regen-cert-desc" className="modal-body" style={{ marginTop: 6 }}>
                  Um novo par de chaves X.509 será gerado localmente. Servidores OPC
                  UA que já confiavam no certificado anterior precisarão aprovar o novo
                  certificado público (.der / .pem).
                </p>
              </div>
            </div>

            <div className="modal-actions">
              <button
                ref={cancelRegenRef}
                type="button"
                className="btn"
                disabled={regenerating}
                onClick={() => setRegenConfirmOpen(false)}
              >
                Cancelar
              </button>
              <button
                type="button"
                className="btn btn--danger-solid"
                disabled={regenerating}
                onClick={() => void handleConfirmRegenerate()}
              >
                {regenerating ? (
                  <Loader2 size={14} className="spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={14} aria-hidden="true" />
                )}
                <span>{regenerating ? 'Regenerando…' : 'Confirmar regeneração'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
