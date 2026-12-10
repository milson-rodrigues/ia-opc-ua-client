# IA OPC Client (v2)

Cliente OPC industrial **100% portátil** (pasta única, zero instalação e sem dependência de `.bat`) para descoberta, navegação, leitura/monitoramento e diagnóstico de servidores **OPC UA**, **OPC DA** e **OPC A&E**.

> **Status:** `2.0.0-dev` — repositório reestruturado para a arquitetura v2 (.NET 10 LTS + React/TypeScript). A implementação v1 (Python/Flask/asyncua) permanece preservada no histórico Git (veja a seção [Versão v1 legado](#versão-v1-legado-python)).

## Visão da v2

- **Pasta única portátil sem instalação:** executáveis nativos self-contained sem necessidade de instalar .NET, Node.js, Python ou rodar scripts `.bat`.
- **Suporte multiplataforma:**
  - **Windows x64 (`win-x64`) e Windows x86 (`win-x86`):** **OPC UA** nativo + **OPC DA** e **OPC A&E** nativos via Worker COM/DCOM isolado (Reg-Free COM).
  - **Linux (`linux-x64`, `linux-arm64`) e macOS (`osx-arm64`, `osx-x64`):** **OPC UA** nativo (com indicação transparente de indisponibilidade de COM/DCOM para OPC DA/A&E nesses SOs).
- **Scan unificado por IP:** descoberta consolidada de endpoints OPC UA e servidores OPC Classic (OPCEnum no Windows) a partir do endereço IP/hostname informado.
- **Credenciais por conexão na UI:** autenticação por servidor diretamente na interface web local (incluindo suporte a credenciais de rede isoladas e `PKT_INTEGRITY` para DCOM endurecido no Windows), sem armazenar segredos no repositório.
- **Execução local segura:** Hub ASP.NET Core vinculado a `127.0.0.1` com token de sessão, encerramento limpo e suporte a System Tray no Windows.

Para detalhes técnicos completos, consulte [`docs/architecture/ARCHITECTURE_V2.md`](docs/architecture/ARCHITECTURE_V2.md).

## Estrutura do repositório

```text
.
├── assets/
│   └── opcua.ico                 # Ícone oficial da aplicação
├── docs/
│   ├── README.md                 # Índice da documentação v2
│   └── architecture/
│       └── ARCHITECTURE_V2.md    # Documento arquitetural da v2
├── scripts/                      # Scripts multiplataforma de build/publish (sem .bat)
├── src/
│   ├── hub/                      # Hub Web .NET 10 LTS (ASP.NET Core + OPC UA + Scan Engine + UI embutida)
│   ├── worker-classic/           # Worker .NET 10 LTS Windows COM/DCOM Reg-Free (OPCEnum, OPC DA, OPC A&E)
│   ├── shared/                   # Contratos IPC e DTOs compartilhados entre Hub e Worker
│   └── web/                      # Frontend SPA (React + TypeScript + Vite)
├── tests/                        # Testes automatizados da v2
├── .github/                      # Templates de issues, PR e funding
├── .gitattributes                # Normalização de finais de linha e binários
├── .gitignore                    # Exclusões de build, portables, logs, PKI e segredos
├── CHANGELOG.md                  # Histórico de versões
├── CODE_OF_CONDUCT.md            # Código de conduta
├── CONTRIBUTING.md               # Diretrizes de contribuição
├── LICENSE                       # Licença MIT
├── SECURITY.md                   # Política de segurança
└── VERSION                       # Versão atual (2.0.0-dev)
```

## Segurança e dados locais

Certificados OPC UA (`pki/`), chaves privadas (`*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.der`), logs (`Logs/`, `*.log`), variáveis de ambiente (`.env*`) e configurações locais (`config.local.json`) nunca devem ser versionados e estão explicitamente bloqueados no `.gitignore`. Consulte [`SECURITY.md`](SECURITY.md).

## Versão v1 legado (Python)

A v1 (`1.0.0`, baseada em Python/Flask/asyncua) foi preservada integralmente para fins de histórico e consulta:

- **Branch:** `legacy/v1-python`
- **Tag anotada:** `v1.0.0-python-legacy`

Para consultar a v1 localmente:

```bash
git checkout v1.0.0-python-legacy
# ou
git checkout legacy/v1-python
```

## Contribuição e licença

- Contribuições: consulte [`CONTRIBUTING.md`](CONTRIBUTING.md) e [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
- Licença: MIT — consulte [`LICENSE`](LICENSE).
