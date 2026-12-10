import { useState } from 'react';
import { Activity, Clock, Download } from 'lucide-react';

export function MonitoringView() {
  const [timestampMode, setTimestampMode] = useState<'utc' | 'local'>('utc');

  return (
    <section aria-labelledby="monitoring-heading">
      <div className="view-header">
        <div>
          <h1 id="monitoring-heading" className="view-title">
            Monitoramento (UA / DA)
          </h1>
          <p className="view-subtitle">
            Leitura contínua e assinaturas de tags em tempo real com precisão
            tabular, código de qualidade e exportação direta.
          </p>
        </div>

        <div className="view-actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() =>
              setTimestampMode((prev) => (prev === 'utc' ? 'local' : 'utc'))
            }
            aria-label="Alternar fuso horário dos timestamps"
          >
            <Clock size={14} aria-hidden="true" />
            <span className="mono">
              Timestamp: {timestampMode === 'utc' ? 'UTC' : 'Local'}
            </span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled
            title="Disponível quando houver tags em monitoramento (Entregas 2/3)"
          >
            <Download size={14} aria-hidden="true" />
            <span>Exportar CSV</span>
          </button>

          <button
            type="button"
            className="btn btn--sm"
            disabled
            title="Disponível quando houver tags em monitoramento (Entregas 2/3)"
          >
            <Download size={14} aria-hidden="true" />
            <span>Exportar TSV</span>
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="panel-header">
          <h2 className="panel-title">
            <Activity size={15} aria-hidden="true" />
            <span>Tabela de Tags em Tempo Real</span>
          </h2>
          <span className="badge badge--neutral">0 tags assinadas</span>
        </div>

        <div className="panel-body panel-body--flush">
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">NodeId / ItemId</th>
                  <th scope="col">Valor</th>
                  <th scope="col">Qualidade</th>
                  <th scope="col">
                    Timestamp ({timestampMode === 'utc' ? 'UTC' : 'Local'})
                  </th>
                  <th scope="col">Tipo</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={5} style={{ padding: 0, borderBottom: 0 }}>
                    <div className="empty-state">
                      <span className="empty-state-icon" aria-hidden="true">
                        <Activity size={20} />
                      </span>
                      <h3 className="empty-state-title">
                        Nenhuma tag em monitoramento
                      </h3>
                      <p className="empty-state-desc">
                        Adicione variáveis a partir do Servidores &amp; Explorer para
                        acompanhar valores, qualidade (Good / Uncertain / Bad),
                        timestamps e exportar séries em CSV ou TSV.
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
