# Arquitetura v2 — IA OPC Client (OPC UA, OPC DA e OPC A&E)

## 1. Objetivos e Princípios

A versão v2 redesenha o cliente OPC do zero com foco em operação industrial prática, segurança por padrão e portabilidade real:

- **Pasta única 100% portátil (zero instalação):** distribuição como executável nativo self-contained em pasta única, sem instalador MSI/EXE, sem privilégios administrativos para rodar, sem dependência de runtimes pré-instalados (.NET, Node.js ou Python) e **sem scripts `.bat`**.
- **Unificação de protocolos:** suporte nativo a **OPC UA** em todos os sistemas operacionais suportados e suporte nativo a **OPC DA** e **OPC A&E** no Windows (x64 e x86) sem exigir registro global no Registro do Windows para proxies COM do cliente.
- **Execução local segura:** interface web moderna servida localmente pelo próprio Hub em `127.0.0.1` com autenticação por token de sessão e encerramento limpo.

---

## 2. Matriz Multiplataforma

| Target RID | Plataforma | OPC UA | OPC DA | OPC A&E | Observações |
| --- | --- | :---: | :---: | :---: | --- |
| `win-x64` | Windows 64-bit | Nativo | Nativo (Worker) | Nativo (Worker) | Executável portátil + System Tray opcional |
| `win-x86` | Windows 32-bit | Nativo | Nativo (Worker) | Nativo (Worker) | Compatível com ambientes industriais x86 e servidores COM 32-bit |
| `linux-x64` | Linux x86_64 | Nativo | Indisponível* | Indisponível* | Executável portátil self-contained |
| `linux-arm64` | Linux ARM64 | Nativo | Indisponível* | Indisponível* | Adequado a gateways/edge ARM64 |
| `osx-arm64` | macOS Apple Silicon | Nativo | Indisponível* | Indisponível* | Executável portátil self-contained |
| `osx-x64` | macOS Intel | Nativo | Indisponível* | Indisponível* | Executável portátil self-contained |

\* OPC DA e OPC A&E dependem da pilha Windows COM/DCOM; ver Seção 7 para transparência operacional em Linux/macOS.

---

## 3. Componentes da Arquitetura

```text
+-------------------------------------------------------------------+
|  Browser Local (UI SPA React + TypeScript embutida no Hub)        |
+---------------------------------+---------------------------------+
                                  | HTTP/REST + WebSocket/SignalR
                                  | (127.0.0.1 + Token de Sessão)
                                  v
+-------------------------------------------------------------------+
|  src/hub — Hub Web (.NET 10 LTS ASP.NET Core, Self-Contained)     |
|  - OPC UA nativo via OPCFoundation.NetStandard.Opc.Ua             |
|  - Scan Engine unificado por IP (UA + delegação OPCEnum)          |
|  - Gestão de conexões, sessões, subscrições e PKI local           |
|  - Shutdown limpo e ícone na System Tray (Windows)                |
+---------------------------------+---------------------------------+
                                  | IPC local (src/shared DTOs/contratos)
                                  | (Somente Windows win-x64 / win-x86)
                                  v
+-------------------------------------------------------------------+
|  src/worker-classic — Worker COM/DCOM Isolado (.NET 10 Windows)   |
|  - Reg-Free COM (manifesto side-by-side sem regsvr32)             |
|  - OPCEnum (descoberta de servidores clássicos por host/IP)       |
|  - OPC DA (navegação, leitura/escrita síncrona e assinaturas)     |
|  - OPC A&E (subscrição e acompanhamento de alarmes e eventos)     |
+-------------------------------------------------------------------+
```

### 3.1 `src/hub` (Hub Web .NET 10 LTS / `net10.0`)

- Aplicação ASP.NET Core .NET 10 LTS (`net10.0`) publicada como binário portátil self-contained (sem `.bat` de inicialização).
- Embute os ativos compilados do frontend React/TypeScript (`src/web`), eliminando qualquer servidor web separado.
- Implementa a pilha **OPC UA** diretamente com `OPCFoundation.NetStandard.Opc.Ua` (descoberta de endpoints, políticas de segurança, certificados locais em pasta `pki/` fora do controle de versão, navegação de AddressSpace, leitura, escrita e subscriptions).
- **Segurança local:**
  - Escuta estritamente em `127.0.0.1` (loopback) em porta configurável/efêmera, evitando exposição acidental na rede fabril.
  - Exige **token de sessão** efêmero gerado a cada inicialização para autorizar chamadas de API e canais em tempo real.
- **Ciclo de vida:**
  - Suporte a **shutdown limpo** (encerramento gracioso de sessões OPC UA, término controlado do Worker Classic e liberação de recursos).
  - No Windows, operação integrada com **System Tray** (abrir interface no navegador, status rápido e encerramento seguro sem janela de console persistente).

### 3.2 `src/worker-classic` (Worker COM/DCOM Reg-Free — Windows x64/x86)

- Processo isolado exclusivo para Windows (`win-x64` e `win-x86`), garantindo que falhas ou travamentos em chamadas COM/DCOM nativas não derrubem o Hub nem as conexões OPC UA ativas.
- Utiliza **Reg-Free COM** (manifestos side-by-side para proxies/interfaces OPC quando aplicável), preservando a característica de pasta única portátil sem necessidade de instalar OPC Core Components globalmente na máquina cliente quando o cenário permitir.
- Responsável por:
  - **OPCEnum:** enumeração de servidores OPC DA e OPC A&E disponíveis em um host/IP.
  - **OPC DA:** conexão, navegação de espaço de endereços, leitura/escrita de itens e grupos de monitoramento.
  - **OPC A&E:** descoberta de áreas/fontes e recepção de eventos/alarmes.

### 3.3 `src/shared` (Contratos IPC e DTOs)

- Biblioteca compartilhada entre `src/hub` e `src/worker-classic` contendo exclusivamente contratos de mensagens IPC, DTOs de descoberta, conexões, nós, amostras, alarmes/eventos e códigos de diagnóstico padronizados.

### 3.4 `src/web` (Frontend SPA React/TypeScript/Vite)

- Interface única para descoberta de servidores, gerenciamento de credenciais na UI, inspeção de árvore/itens OPC UA e OPC DA, e visualização de alarmes/eventos OPC A&E.
- Em builds de produção/release, o bundle gerado é incorporado diretamente ao `src/hub`.

---

## 4. Scan Unificado por IP

A engine de descoberta permite informar um endereço IP ou hostname alvo (ou faixa configurada) e consolidar em uma única resposta os servidores disponíveis:

1. **Descoberta OPC UA:** consulta endpoints OPC UA nas portas configuradas (ex.: `4840` e portas customizadas) via `FindServers`/`GetEndpoints`, retornando URLs, modos e políticas de segurança suportadas.
2. **Descoberta OPC Classic (Windows):** aciona o `src/worker-classic` para consultar o serviço **OPCEnum** no host alvo (porta RPC `135` + portas dinâmicas DCOM) e listar servidores **OPC DA** e **OPC A&E** registrados (ProgID, CLSID e descrição).
3. **Consolidado na UI:** os resultados aparecem agrupados por protocolo com status claro de alcançabilidade, latência e eventuais bloqueios de rede/permissão.

---

## 5. Credenciais por Conexão e Segurança DCOM

Para suportar conexões a servidores industriais em domínios ou workgroups distintos sem alterar a conta da sessão do Windows local:

- **Credenciais informadas na UI por conexão:** mantidas em memória durante a sessão (nunca persistidas em texto claro no repositório ou em logs).
- **Isolamento de credenciais de rede no Windows:** uso de `LOGON_NETCREDENTIALS_ONLY` para autenticar exclusivamente o tráfego de rede remoto mantendo o token local do processo inalterado.
- **Identidade e proteção por proxy COM/DCOM:** aplicação explícita de `COAUTHINFO` na ativação remota (`CoCreateInstanceEx`) e configuração de `CoSetProxyBlanket` com nível mínimo **`RPC_C_AUTHN_LEVEL_PKT_INTEGRITY`** (`PKT_INTEGRITY`), compatível com o endurecimento de DCOM da Microsoft (KB5004442 / CVE-2021-26414).
- **OPC UA:** suporte a autenticação anônima, usuário/senha e certificado X.509 de cliente, com material PKI local gerado por máquina fora do controle de versão.

---

## 6. Empacotamento e Distribuição Portátil

- Cada release gera pacotes independentes por RID (`win-x64`, `win-x86`, `linux-x64`, `linux-arm64`, `osx-arm64`, `osx-x64`).
- Estrutura do pacote final: pasta única contendo o executável nativo do Hub (e, nos pacotes Windows, o executável isolado do Worker Classic + manifestos Reg-Free necessários).
- Nenhuma dependência de arquivos `.bat` para compilar, iniciar ou encerrar a aplicação; os futuros scripts de build/publish residirão em `scripts/` de forma multiplataforma.
- Arquivos de runtime (`pki/`, `data/`, `Logs/`, `config.local.json`) são criados ao lado do executável ou em diretório de dados configurado pelo usuário, sempre ignorados pelo Git.

---

## 7. Limitações Transparentes Conhecidas

1. **OPC DA e OPC A&E em Linux e macOS:**
   - Os protocolos OPC Classic (DA 2.x/3.x e A&E 1.x) são nativamente baseados em Microsoft COM/DCOM.
   - Em **Linux** (`linux-x64`, `linux-arm64`) e **macOS** (`osx-arm64`, `osx-x64`), o aplicativo opera integralmente com **OPC UA nativo**. Recursos de OPC DA e OPC A&E são exibidos de forma transparente na UI como indisponíveis nesses sistemas operacionais (sem falhas silenciosas ou mensagens genéricas).
2. **Callbacks reversos em OPC A&E (e assinaturas assíncronas DA) entre Workgroups:**
   - Assinaturas OPC A&E e callbacks assíncronos OPC DA utilizam conexões DCOM reversas (do servidor para o cliente).
   - Em ambientes **Workgroup** (sem Active Directory) ou atrás de firewalls/NAT restritivos, o servidor remoto pode falhar ao abrir o callback de volta para a estação cliente caso não haja usuário/senha espelhados, permissões DCOM de acesso anônimo/remoto adequadas ou regras de firewall liberando a comunicação de retorno.
   - O cliente documenta e diagnostica explicitamente falhas de callback (ex.: `E_ACCESSDENIED` / `RPC_S_SERVER_UNAVAILABLE`), recomendando leitura síncrona (polling) no OPC DA ou ajuste de política DCOM/rede quando callbacks reversos em Workgroup forem bloqueados.
