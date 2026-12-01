# Contrato: lote da estação

O lote é o que a estação grava, aprovado uma vez pelo inspetor e pela pessoa. Continua entre uma
linha `<<<LOTE` e uma linha `LOTE>>>` (spec 004), mas passa a ser um envelope com as escritas e o
conteúdo em HTML restrito (FR-013).

## Envelope

```html
<<<LOTE
<write op="update_issue" issue="DEMO-123">
  <field name="summary">Título em texto puro</field>
  <field name="description">
    <h2>Problema</h2>
    <p>Texto com <strong>ênfase</strong> e <code>código</code>.</p>
  </field>
</write>
<write op="create_subtask" parent="DEMO-123" ref="t1">
  <field name="summary">Fatia 1</field>
  <field name="description"><p>...</p></field>
  <field name="labels">factory</field>
</write>
<write op="link_issues" type="Blocks" from="t1" to="t2" />
<write op="add_comment" issue="DEMO-123">
  <field name="comment"><p>...</p></field>
</write>
<write op="transition_issue" issue="DEMO-123" state="specified" />
LOTE>>>
```

- `op`: uma das escritas abstratas do preset (`update_issue`, `create_issue`, `create_subtask`,
  `link_issues`, `add_comment`, `transition_issue`). A estação só pode usar as que a máquina tem em `can`;
  o parser recusa as outras.
- Alvo: `issue` (chave na origem, ou `local-<n>` para um item criado no board pelo `/factory`),
  `parent` (chave ou `ref`), `from`/`to` (chave ou `ref`), `type`
  (tipo de link, um de `LINK_TYPES`), `state` (estado da fábrica, nunca o status do destino).
- `ref`: nome local de um item que o lote cria; vale só dentro do lote e vira a chave de cada
  destino no mapa de chaves do board.
- `field name`: `summary` e `labels` são texto puro (vírgula separa rótulos); `description` e
  `comment` são HTML restrito.
- A ordem das escritas é a ordem de gravação. `transition_issue` vem por último.

## HTML aceito

| Elemento | Atributos |
|---|---|
| `p`, `h1`, `h2`, `h3` | nenhum |
| `ul`, `ol`, `li` (listas aninhadas permitidas) | nenhum |
| `strong`, `em`, `code` | nenhum |
| `pre` com um `code` dentro | `class="language-<nome>"` no `code` |
| `a` | `href` com `https://` ou `http://` |
| `table`, `thead`, `tbody`, `tr`, `th`, `td` | nenhum |
| `br` | nenhum |

- Entidades aceitas: `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`. Qualquer outra é recusada.
- Texto solto fora de bloco dentro de `description` ou `comment` é recusado (precisa de `p`).
- Qualquer outro elemento, atributo, comentário HTML ou `<script>` é recusado antes de qualquer
  gravação, com a marcação encontrada, a linha e a lista desta tabela (FR-014). A tabela só cresce
  numa versão do motor, junto com a conversão para todos os destinos.
- Espaços: sequências de espaço e quebra de linha fora de `pre` viram um espaço; o parser não
  depende de indentação.

## Conversão

Cada adaptador converte cada `field` de HTML para o formato do destino, por código, sem modelo de
linguagem (FR-016). O resultado é uma função pura do lote e da versão do motor.

| Destino | Formato entregue ao servidor MCP | Observação |
|---|---|---|
| `local` | o HTML do lote, normalizado | o board mostra o HTML; nenhuma conversão |
| `jira` (Server/DC, `mcp-atlassian`) | Markdown no subconjunto que o `mcp-atlassian` converte para wiki markup sem perda (R2) | o servidor converte; mandar wiki markup pronto converteria duas vezes |

Mapeamento para o Jira (Markdown), casos de ouro em `src/lote/testdata/jira/`:

| HTML | Markdown |
|---|---|
| `h1`..`h3` | `#`..`###` |
| `p` | parágrafo separado por linha em branco |
| `strong` / `em` / `code` | `**x**` / `_x_` / `` `x` `` (`strong` dentro de `em` vira só `**x**`) |
| `ul` / `ol` (aninhadas com 2 espaços por nível, nunca 4) | `- x` / `1. x` |
| `pre > code` | bloco cercado por três crases, com a linguagem |
| `a` | `[texto](href)` |
| `table` | tabela de pipes com linha de cabeçalho e linha separadora |
| `br` | quebra de linha |

Caracteres que o Markdown interpretaria (`*`, `_`, `` ` ``, `[`, `#` no início de linha) são
escapados no texto. Não são cobertos para o Jira, e deixam a escrita "pendente" com o motivo, sem
gravar nada: tabela dentro de lista, `|` dentro de célula e bloco de código com linha que começa
por `#`, `*` ou `-` (o `mcp-atlassian` 0.24.8 converte também dentro do bloco, R2).

## Identidade do texto

- **Texto convertido**: o que vai para o destino, com as quebras de linha do formato dele.
- **Texto normalizado**: o texto convertido com toda sequência de espaço e quebra de linha (a classe
  `\s` do .NET) trocada por um espaço, e sem espaço nas bordas. É a mesma normalização da spec 004
  (`Get-Normalized`), que o hook usa para conferir que o texto de uma chamada está na conversão
  (`src/lote/normalize.ts`, com teste contra o PowerShell).
- **Hash do campo**: sha256 do texto normalizado em UTF-8, em hexadecimal minúsculo. É o que o aval
  do board guarda (FR-028) e o que o hook calcula em PowerShell para comparar.

## Carimbo

O carimbo é o da spec 004 com a origem do aval no fim: `fábrica <nome> · estação <id> · máquina
<nome>@<versão> · <modelo> <esforço> · aval de <pessoa> (conversa|board)`. O adaptador põe o carimbo no formato do destino (`formatStamp`); no board local ele fica no
histórico do item, não no texto.
