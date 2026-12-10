# Contribuição

Obrigado pelo interesse em contribuir com o IA OPC Client.

## Fluxo principal

O projeto é distribuído como aplicação portátil para uso final. Para usuários finais, a forma correta de uso é pela release pública do pacote distribuído.

Para contribuidores e desenvolvedores, o fluxo de código e contribuição continua sendo:

1. Faça um fork do repositório.
2. Crie uma branch de recurso a partir da `main`.
3. Implemente a alteração.
4. Execute os testes relevantes.
5. Atualize a documentação, se necessário.
6. Abra um pull request.
7. Aguarde a revisão e aprovação dos mantenedores.

## Separação entre usuário final e desenvolvimento

### Usuário final

Usuários finais devem usar o pacote portátil publicado em Releases do GitHub e não precisam instalar runtimes externos (.NET, Node.js ou Python) nem manipular o código-fonte.

### Desenvolvedor

Desenvolvedores e contribuidores precisam preparar o ambiente local, instalar dependências e validar a aplicação a partir do código-fonte.

## Proteção de branch

A branch `main` é protegida. Commits diretos na `main` não são o fluxo pretendido.

## Requisitos do pull request

Todas as contribuições devem ser enviadas por meio de pull request. Os mantenedores podem solicitar modificações antes da aprovação.

## Padrões

- Mantenha as alterações focadas e tecnicamente justificadas.
- Preserve os contratos existentes dos clientes OPC (UA, DA e A&E) e da API local do Hub.
- Não adicione material secreto, credenciais ou detalhes privados de infraestrutura.
- Documente mudanças de comportamento quando relevante.
- Valide os testes afetados ou verificações manuais antes da submissão.

## Revisão

Pull requests são revisados pelos mantenedores. Nenhuma contribuição é incorporada automaticamente.

## Segurança

Não reporte vulnerabilidades em issues públicas. Siga o processo em `SECURITY.md`.
