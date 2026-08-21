# Prompt Registry

## Current prompt set

### IAOPCUA-ORG-001
- Title: Preparação do IA OPC UA Client para Open Source
- Version: 1.0.0
- Status: Active
- Origin: IaOpcUa_Client_Prompt_01
- Author: Milson
- Created by: ChatGPT
- Date: 2026-08-20
- Objective: Prepare the public repository for professional open-source publication while preserving the product and excluding private engineering assets.

### IAOPCUA-ORG-002
- Title: Contribution Governance, Prompt Versioning and Change Traceability
- Version: 1.2.0
- Status: Active
- Origin: IAOPCUA-ORG-002
- Author: Milson Rodrigues de Souza
- Created by: Project Maintainer
- Date: 2026-08-20
- Objective: Establish contribution governance, prompt versioning, and change traceability for public Open Source collaboration.

### IAOPCUA-ORG-003
- Title: Correct Public/Private Prompt Response Boundary
- Version: 1.0.0
- Status: Active
- Origin: IAOPCUA-ORG-003
- Author: Milson Rodrigues de Souza
- Created by: Project Maintainer
- Date: 2026-08-20
- Objective: Maintain the boundary between public prompt definitions and private execution responses.

### IAOPCUA-ORG-004
- Title: Final Public Repository Audit
- Version: 1.0.0
- Status: Active
- Origin: IAOPCUA-ORG-004
- Author: Milson Rodrigues de Souza
- Created by: Project Maintainer
- Date: 2026-08-20
- Objective: Final public repository audit before the first GitHub commit.

### IAOPCUA-DOC-001
- Title: Tradução e Padronização da Documentação Pública
- Version: 1.0.0
- Status: Active
- Origin: IAOPCUA-DOC-001
- Author: Milson Rodrigues de Souza
- Created by: Project Maintainer
- Date: 2026-08-21
- Objective: Traduzir a documentação pública para português brasileiro e padronizar a comunicação pública do projeto.

### IAOPCUA-DOC-002
- Title: Padronização da Documentação Pública e Modelo de Distribuição do Produto
- Version: 1.0.1
- Status: Active
- Origin: IAOPCUA-DOC-002
- Author: Milson Rodrigues de Souza
- Created by: Project Maintainer
- Date: 2026-08-21
- Objective: Ajustar a documentação pública para refletir o modelo de distribuição portátil do produto e separar claramente o fluxo do usuário final do fluxo de desenvolvimento.

## Version history

### v1.0.0
- Initial public release preparation prompt.
- Captures the audit, repository cleanup, policy, and governance scope for the public repository.

### v1.2.0
- Introduces explicit contribution governance and traceability rules.
- Requires versioned prompts, mandatory responses, and a documented relationship between prompts, implementations, reviews, commits, and pull requests.

### v1.0.0 (IAOPCUA-ORG-003)
- Corrects the public/private boundary for prompt execution responses.
- Preserves public prompt definitions while moving execution-response records to the private engineering workspace.

### v1.0.0 (IAOPCUA-ORG-004)
- Performs the final repository hygiene and public-release audit.
- Verifies the public repo contains only public material and no private or generated artifacts.

### v1.0.0 (IAOPCUA-DOC-001)
- Translates and standardizes the public documentation to Brazilian Portuguese.
- Preserves technical terminology, commands, file names, and project structure while improving accessibility for Brazilian users.

### v1.0.0 (IAOPCUA-DOC-002)
- Reframes the public documentation around the portable product model for end users.
- Separates the end-user flow from the developer flow without altering behavior or source code.

### v1.0.1 (IAOPCUA-DOC-002)
- Refines the README to explicitly separate the end-user and developer flows.
- Clarifies that the portable product does not require Python for end users.

## Registry notes

- The public prompt registry is limited to prompts explicitly intended for public project use.
- Private engineering instructions and confidential internal knowledge are intentionally excluded.
- The registry preserves the lineage of the prompt and the version used for the repository preparation work.
- Execution response records remain in the private engineering workspace unless a prompt explicitly defines a public purpose.
