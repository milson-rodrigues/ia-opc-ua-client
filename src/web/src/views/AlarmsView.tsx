import { AlertTriangle, BellRing } from 'lucide-react';
import type { SystemInfo } from '../types/hub';

interface AlarmsViewProps {
  systemInfo: SystemInfo;
}

export function AlarmsView({ systemInfo }: AlarmsViewProps) {
  const aeSupported = systemInfo.protocols.opcAe.supported;
  const aeReason =
    systemInfo.protocols.opcAe.reason ??
    'OPC A&E depende da pilha COM/DCOM do Windows e está indisponível neste sistema operacional.';

  return (
    <section aria-labelledby="alarms-heading">
      <div className="view-header">
        <div>
          <h1 id="alarms-heading" className="view-title">
            Alarmes &amp; Eventos (OPC A&amp;E)
          </h1>
          <p className="view-subtitle">
            Stream de condições, alarmes e eventos simples recebidos de servidores
            OPC A&amp;E com classificação de severidade, área e estado.
          </p>
        </div>
        <div className="view-actions">
          <span
            className={`badge ${aeSupported ? 'badge--accent' : 'badge--warn'}`}
          >
            {aeSupported ? 'Estrutura Pronta · Entrega 3' : 'Indisponível neste SO'}
          </span>
        </div>
      </div>

      {!aeSupported && (
        <div className="notice-banner notice-banner--warn" role="status">
          <AlertTriangle
            size={16}
            style={{ flexShrink: 0, marginTop: 1 }}
            aria-hidden="true"
          />
          <div>
            <strong>OPC A&amp;E desabilitado nesta plataforma:</strong> {aeReason}
          </div>
        </div>
      )}

      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <BellRing size={15} aria-hidden="true" />
            <span>Feed de Alarmes &amp; Eventos</span>
          </h2>
          <span className="badge badge--neutral">0 eventos</span>
        </div>

        <div className="panel-body panel-body--flush">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Severidade</th>
                  <th scope="col">Área</th>
                  <th scope="col">Origem</th>
                  <th scope="col">Mensagem</th>
                  <th scope="col">Estado</th>
                  <th scope="col">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={6} style={{ padding: 0, borderBottom: 0 }}>
                    <div className="empty-state">
                      <span className="empty-state-icon" aria-hidden="true">
                        <BellRing size={20} />
                      </span>
                      <h3 className="empty-state-title">
                        {aeSupported
                          ? 'Aguardando subscrição de servidor OPC A&E'
                          : 'Feed OPC A&E indisponível fora do Windows'}
                      </h3>
                      <p className="empty-state-desc">
                        {aeSupported
                          ? 'Na Entrega 3 o Worker Classic habilitará subscrições em servidores OPC A&E com diagnóstico explícito de callbacks reversos DCOM.'
                          : 'Execute o pacote portátil em Windows (win-x64 ou win-x86) para monitorar alarmes e eventos OPC A&E via COM/DCOM.'}
                      </p>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
