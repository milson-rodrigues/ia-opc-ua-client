# IA OPC UA Client

IA OPC UA Client é uma aplicação Windows portátil para monitoramento, navegação e leitura de dados em servidores OPC UA em ambientes industriais e de automação.

## Apresentação

O IA OPC UA Client foi desenvolvido para facilitar a conexão com servidores OPC UA, a inspeção de nós e namespaces, a leitura de variáveis e o acompanhamento do estado das conexões por meio de uma interface local simples.

Ele foi pensado para uso operacional, com foco em execução prática em ambiente de produção e uso diário por usuários finais que precisam consultar dispositivos e sistemas industrializados sem depender de um ambiente Python de desenvolvimento.

## Principais recursos

- Conexão com endpoints OPC UA;
- navegação em árvore de nós e namespaces;
- leitura de valores de variáveis;
- monitoramento de conexão e sessão;
- interface web local para operação e consulta;
- pacote de distribuição preparado para execução portátil.

## Público-alvo

Este projeto atende principalmente a:

- usuários finais que precisam operar sistemas OPC UA;
- integradores e profissionais de automação;
- equipes que necessitam de uma solução leve para inspeção e monitoramento local.

## Fluxos do projeto

O projeto possui quatro fluxos distintos, com responsabilidades diferentes:

### 1. Usuário final

O usuário final deve utilizar o pacote distribuído, conforme publicado na release do projeto. O produto foi pensado para execução direta e não exige instalação de Python, pip, virtualenv ou dependências manuais.

### 2. Desenvolvedor

O ambiente de desenvolvimento é destinado a quem modifica e valida o código-fonte. Esse fluxo inclui Python 3.11+, bibliotecas de suporte, execução local e testes.

### 3. Contribuidor

O contribuidor usa o fluxo de desenvolvimento para preparar alterações, validar impacto e submeter pull request. As contribuições devem seguir as orientações em `CONTRIBUTING.md`.

### 4. Build e release

O processo de build e empacotamento gera a release pública. Esse mecanismo usa um Python portátil e depende dos arquivos de build e do script `COMPILAR.bat`, e não do processo manual de instalação do usuário final.

## Requisitos

### Usuário final

A aplicação distribuída foi projetada para uso sem necessidade de instalar Python ou configurar ambientes de desenvolvimento.

Requisitos reais de execução do usuário final:

- sistema operacional compatível com a release distribuída;
- acesso à rede para conexão com servidores OPC UA;
- permissões necessárias para executar o aplicativo localmente;
- configuração dos endpoints e credenciais exigidos pelos servidores industriais.

Não é necessário instalar Python para utilizar a aplicação distribuída.

### Desenvolvedor

A seção abaixo é destinada a contribuidores e mantenedores do projeto.

- Python 3.11+
- ambiente virtual recomendado;
- dependências listadas em `requirements.txt`;
- execução a partir do código-fonte para desenvolvimento e testes.

## Download e instalação

### Usuário final

1. Acesse a seção de Releases no GitHub.
2. Baixe o pacote disponibilizado para a plataforma suportada.
3. Extraia os arquivos em uma pasta local.
4. Execute a aplicação do pacote distribuído.
5. Configure os servidores OPC UA e as credenciais necessárias para operação local.

### Desenvolvedor

Para quem deseja contribuir ou manter o projeto, o ambiente de desenvolvimento exige:

```bash
python -m pip install -r requirements.txt
python app.py --host 0.0.0.0 --port 5000 --ws-port 9765
```

## Arquitetura

A arquitetura do produto inclui:

- backend para comunicação OPC UA;
- API para operação e integração local;
- interface web para consulta e monitoramento;
- gerenciamento de conexões com servidores OPC UA;
- estrutura de PKI local para certificados do ambiente de execução.

## Configuração

A aplicação pode exigir material local de certificado OPC UA para ambientes específicos. Esse material deve ser gerado por máquina e mantido fora do controle de versão.

O diretório `pki/own/<profile>/` existe para esse propósito e deve ser tratado como configuração local de execução, não como conteúdo público do projeto.

## Contrato de timestamp OPC UA

O backend usa o `SourceTimestamp` do `DataValue` OPC UA quando disponível e usa o `ServerTimestamp` como fallback. Se ambos não existirem, utiliza um timestamp UTC atual como último recurso.

Na API, o campo `timestamp` é serializado em ISO 8601 com precisão de microssegundos e offset preservado:

```text
YYYY-MM-DDTHH:mm:ss.ffffff+00:00
```

A API atual não expõe `sourceTimestamp`, `serverTimestamp` ou `timestampSource` separadamente.

O Viewer normaliza a apresentação para UTC e exibe seis dígitos de fração:

```text
YYYY-MM-DD HH:mm:ss-ffffff
```

O CSV preserva a representação de timestamp recebida da API, sem conversão adicional que reduza a precisão.

## Execução

A aplicação distribuída deve ser executada conforme o pacote disponibilizado na release. O fluxo principal do usuário final é utilizar o binário ou aplicativo empacotado e configurar os endpoints desejados.

## Testes

Para desenvolvimento e validação local:

```bash
python -m pytest
```

## Serviço Windows

A solução inclui suporte para execução local por launcher em ambiente Windows. Esse serviço é uma funcionalidade opcional de execução contínua e não deve ser tratado como requisito para uso principal da aplicação.

A documentação detalhada do serviço deve ser validada conforme o ambiente do mantenedor e a release específica distribuída.

## Contribuição

Contribuições são bem-vindas por meio de Issues e Pull Requests. O projeto segue uma revisão e aprovação dos mantenedores antes da incorporação de mudanças.

Consulte `CONTRIBUTING.md` para o fluxo de contribuição e os padrões do projeto.

## Segurança

Consulte `SECURITY.md` antes de reportar vulnerabilidades ou compartilhar qualquer informação sensível.

## Licença

Este projeto está licenciado sob a MIT License. Consulte `LICENSE` para mais detalhes.

## Apoie o projeto

Contribuições de código, documentação, testes e revisão ajudam a manter e evoluir a aplicação de forma segura e sustentável.

## Status

Status: produto distribuível em preparação para uso público e Open Source.
