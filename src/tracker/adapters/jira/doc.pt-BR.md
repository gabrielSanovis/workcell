{generatedMd}
# Issue tracker: Jira

As issues deste repositório ficam no Jira, projeto **{project}**, acessado só pelo servidor MCP
`{mcpServer}`. Este arquivo substitui o setup das skills externas: use estas regras sempre que
uma skill falar em "issue tracker".

## Ler

- Uma issue: {tool:jira_get_issue} com `issue_key` (ex.: `{project}-123`).
- Busca: {tool:jira_search} com JQL, sempre com `project = {project}`.
- Subtarefas de uma issue: {tool:jira_search} com JQL `parent = <chave>`.
- Transições disponíveis: {tool:jira_get_transitions}, antes de mudar o status.
- Tipos de link: {tool:jira_get_link_types}.

## Gravar

Toda gravação passa pela estação da fábrica, que mostra o lote e pede o aval antes. Nunca grave
direto de uma skill externa.

| Ação | Ferramenta | Observação |
|---|---|---|
| Atualizar descrição ou campos | {tool:jira_update_issue} | `fields` é um texto JSON, ex.: `{"description": "..."}` |
| Criar issue | {tool:jira_create_issue} | `project_key: {project}` |
| Criar subtarefa | {tool:jira_create_issue} | `issue_type: {subtaskType}` e `{"parent": "<chave da mãe>"}` em `additional_fields` |
| Ligar issues (bloqueio) | {tool:jira_create_issue_link} | tipo `Blocks`; confira o nome com {tool:jira_get_link_types} |
| Comentar | {tool:jira_add_comment} | |
| Mudar o status | {tool:jira_transition_issue} | use o `transition_id` lido em {tool:jira_get_transitions} |

## Tipos de issue

{issueTypes}

## Wayfinding operations

Como a skill wayfinder (estação mapear) se expressa neste Jira. A estação só desenha o mapa; ela
não resolve tickets, não dispara pesquisa em subagente e não cria branch.

- **O mapa é o próprio épico.** Destination, Notes, Decisions so far, Not yet specified e Out of
  scope vão na descrição do épico ({tool:jira_update_issue}), como seções `<h2>`. Não crie outra
  issue para o mapa nem o rótulo `wayfinder:map`.
- **Ticket de decisão:** {tool:jira_create_issue} com `issue_type: {decisionType}`, `project_key: {project}`,
  o título com a pergunta, a descrição com a seção `<h2>Question</h2>` e o rótulo do tipo em
  `additional_fields`, ex.: `{"labels": ["wayfinder-grilling"]}` (`wayfinder-research`,
  `wayfinder-prototype`, `wayfinder-grilling`, `wayfinder-task`).
- **Ligado ao épico:** {tool:jira_create_issue_link} do ticket com o épico, tipo `Relates`.
- **Bloqueio:** {tool:jira_create_issue_link} tipo `Blocks`, na segunda passada, depois que todos os
  tickets têm chave. Confira os nomes dos tipos de link com {tool:jira_get_link_types}.
- **Tickets do mapa e fronteira:** {tool:jira_search} com JQL
  `issue in linkedIssues(<chave do épico>, "relates to") AND statusCategory != Done`; os
  bloqueados aparecem nos links `is blocked by` de cada um.

## Estados da fábrica

O status real de cada estado da fábrica. Quando uma skill externa falar em rótulo ou estado (ex.:
"ready-for-agent"), use o status do estado `ready`.

| Estado da fábrica | Status no Jira |
|---|---|
{states}

## Formato do texto

Descrições e comentários são escritos no HTML restrito do lote da estação, nunca em wiki markup nem
em Markdown: a fábrica converte o lote para o Jira por código, e o hook confere a gravação contra
essa conversão. Tags aceitas: {tags}; atributos só
`href` (http ou https) em `<a>` e `class="language-<nome>"` no `<code>` dentro de `<pre>`.

| Para | Escreva |
|---|---|
| Título | `<h2>Título</h2>` |
| Negrito, itálico | `<strong>negrito</strong>`, `<em>itálico</em>` |
| Código na linha | `<code>codigo</code>` |
| Bloco de código | `<pre><code class="language-ts">...</code></pre>` |
| Lista | `<ul><li>item</li></ul>`; numerada: `<ol>` |
| Link | `<a href="https://endereco">texto</a>` |
| Tabela | `<table>` com uma linha de `<th>` e as linhas de `<td>` |

Quando o Jira não consegue gravar uma marcação sem mudar o texto, a escrita fica pendente com o
motivo. O carimbo da fábrica fecha cada texto gravado; ele é acrescentado na confirmação, não o escreva.
