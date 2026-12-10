import { FolderTree, Layers, Server } from 'lucide-react';

export function ExplorerView() {
  return (
    <section aria-labelledby="explorer-heading">
      <div className="view-header">
        <div>
          <h1 id="explorer-heading" className="view-title">
            Servidores &amp; Explorer
          </h1>
          <p className="view-subtitle">
            Navegação mestre-detalhe de servidores conectados, árvore de nós
            (AddressSpace UA / Hierarquia DA) e inspeção de atributos em tempo real.
          </p>
        </div>
        <div className="view-actions">
          <span className="badge badge--accent">Estrutura Pronta · Entregas 2/3</span>
        </div>
      </div>

      <div className="explorer-grid">
        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Server size={14} aria-hidden="true" />
              <span>Servidores</span>
            </h2>
            <span className="badge badge--neutral">0</span>
          </div>
          <div className="empty-state">
            <span className="empty-state-icon" aria-hidden="true">
              <Server size={18} />
            </span>
            <h3 className="empty-state-title">Sem conexões ativas</h3>
            <p className="empty-state-desc">
              Conecte-se a um servidor descoberto no Scanner de IP para abrir a
              sessão OPC UA ou OPC DA.
            </p>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <FolderTree size={14} aria-hidden="true" />
              <span>Árvore de Nós &amp; Tags</span>
            </h2>
            <span className="badge badge--neutral">AddressSpace</span>
          </div>
          <div className="empty-state">
            <span className="empty-state-icon" aria-hidden="true">
              <FolderTree size={18} />
            </span>
            <h3 className="empty-state-title">Selecione um servidor</h3>
            <p className="empty-state-desc">
              A hierarquia de objetos, variáveis, pastas e ItemIds aparecerá aqui
              com navegação sob demanda e filtro rápido.
            </p>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h2 className="panel-title">
              <Layers size={14} aria-hidden="true" />
              <span>Propriedades do Nó</span>
            </h2>
          </div>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">NodeId / ItemId</span>
              <span className="kv-val mono">—</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">BrowseName</span>
              <span className="kv-val mono">—</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">DataType</span>
              <span className="kv-val mono">—</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">AccessLevel</span>
              <span className="kv-val mono">—</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Valor Atual</span>
              <span className="kv-val mono">—</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Qualidade</span>
              <span className="kv-val mono">—</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
