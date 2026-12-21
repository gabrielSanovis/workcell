{generatedMd}
# Issue tracker: GitHub Issues

As issues deste repositório ficam no GitHub, repositório **{repository}**, acessado só pelo servidor MCP
`{mcpServer}`. Dentro da fábrica uma issue é `{project}-<número>` (`{project}-123` é a issue #123);
as ferramentas recebem `owner`, `repo` e `issue_number`. Este arquivo substitui o setup das skills
externas: use estas regras sempre que uma skill falar do "issue tracker".

O servidor roda com as features `issues_granular` e `issue_dependencies` ligadas, e cada escrita
tem a sua ferramenta.

## Ler

- Uma issue: {tool:issue_read} com `method: get` e `issue_number`.
- Comentários, sub-issues, labels: {tool:issue_read} com `method: get_comments`, `get_sub_issues` ou `get_labels`.
- Busca: {tool:search_issues} com `owner` e `repo` de {repository}.

## Escrever

Toda escrita passa pela estação da fábrica, que mostra o lote e pede o aval antes. Nunca escreva direto
de uma skill externa.

| Ação | Ferramenta | Observação |
|---|---|---|
| Atualizar a descrição | {tool:update_issue_body} | troca o corpo inteiro; o título não muda |
| Criar issue | {tool:create_issue} | só título e corpo: o GitHub não recebe labels na criação, e o tipo do lote não é definido (a chamada avisa) |
| Criar sub-issue | {tool:create_issue} | com `parent_issue_number`: `create_subtask`, ou `create_issue` com `parent` no lote |
| Bloqueio | {tool:issue_dependency_write} | `method: add`, `type: blocking`: `issue_number` bloqueia `related_issue_number` |
| Comentar | {tool:add_issue_comment} | |
| Mudar o status | {tool:update_issue_labels} | o status é um label: leia os labels antes e mande a lista inteira |

## Tipos de issue

O tipo é o tipo de issue do GitHub ou um label com o nome abaixo.

{issueTypes}

## Operações do wayfinding

Como a skill wayfinder (estação mapear) se expressa no GitHub. A estação só desenha o mapa.

- **O mapa é o próprio épico:** a descrição dele ({tool:update_issue_body}), com seções `<h2>`.
- **Ticket de decisão:** no lote, `create_issue` com `parent="<chave do épico>"`, e a decisão vira
  sub-issue do épico, sem link `Relates` (o GitHub não tem); o tipo vai no começo do título, ex.:
  `[grilling] <pergunta>`.
- **Bloqueio:** {tool:issue_dependency_write}, na segunda passada, depois que todos os tickets têm número.
- **Tickets do mapa e fronteira:** {tool:issue_read} com `method: get_sub_issues` no épico.

## Estados da fábrica

O label de cada estado da fábrica. Uma issue tem um deles por vez.

| Estado da fábrica | Label |
|---|---|
{states}

## Formato do texto

Descrições e comentários são escritos no HTML restrito do lote da estação, nunca em Markdown: a fábrica
converte o lote para o Markdown do GitHub em código, e o hook confere a escrita contra essa conversão.
Tags aceitas: {tags}; atributos só `href` (http ou https) em `<a>` e
`class="language-<nome>"` no `<code>` dentro de `<pre>`.

Quando o GitHub não consegue gravar uma escrita como aprovada (quebra de linha numa célula de tabela,
comentário numa transição), a escrita fica pendente com o motivo. O carimbo da fábrica fecha cada texto
gravado; ele entra na confirmação, não o escreva.
