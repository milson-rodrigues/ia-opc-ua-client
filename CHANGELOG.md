# Changelog

Todas as alterações relevantes deste projeto serão documentadas neste arquivo.

## [2.0.0-dev] - Unreleased

Reestruturação completa do repositório na branch `main` para a arquitetura v2 portátil multiplataforma (OPC UA, OPC DA e OPC A&E):

- Preservação integral da v1 (Python/Flask/asyncua) na branch `legacy/v1-python` e na tag anotada `v1.0.0-python-legacy`.
- Remoção do código Python legado, scripts `.bat` e artefatos da v1 da branch `main`.
- Criação da nova estrutura modular v2 (`src/hub`, `src/worker-classic`, `src/shared`, `src/web`, `scripts`, `tests`, `assets`, `docs/architecture`).
- Definição da documentação arquitetural da v2 (`docs/architecture/ARCHITECTURE_V2.md`) cobrindo distribuição portátil em pasta única sem instalação, matriz multiplataforma (`win-x64`, `win-x86`, `linux-x64`/`linux-arm64`, `osx-arm64`/`osx-x64`), Hub Web .NET 10 LTS (`net10.0`) com OPC UA nativo e Worker COM/DCOM Reg-Free isolado para OPC DA e OPC A&E no Windows.
- Blindagem do `.gitignore` e normalização de finais de linha via `.gitattributes`.

## [1.0.0]

Lançamento inicial público (preservado em `legacy/v1-python` e `v1.0.0-python-legacy`).

- Estrutura inicial do repositório em código aberto para o IA OPC UA Client.
- Documentação pública e arquivos de governança adicionados.
- Limpeza focada em segurança de artefatos internos de engenharia e dados de build gerados.
- Registro público de prompts criado para prompts específicos de engenharia assistida por IA.
- Documentação pública revisada para refletir o modelo de distribuição portátil do produto.
