# Contrato: linha de comando `factory`

Contrato público do CLI com quem configura e com o pipeline do projeto. O formato `--json` **só
cresce**: campos novos podem entrar, nenhum sai, muda de nome ou de sentido; mudança incompatível
sobe o `formatVersion`.

Todos os comandos rodam na raiz do repositório do projeto (ou em `--dir <caminho>`) e leem
`factory/factory.yaml`.

## Comandos

| Comando | O que faz | Rede |
|---|---|---|
| `workcell validate [--json]` | valida configuração, preset, máquinas, encadeamento dos roteiros, permissões e invariantes; avisa estações depreciadas (FR-005, FR-002a, FR-002f) | só se o preset ou os pacotes não estiverem no cache |
| `workcell plan [--json]` | mostra o que o `apply` criaria, alteraria, adotaria ou removeria, com a diferença (FR-006, FR-008a) | idem |
| `workcell plan --check` | falha se os arquivos gerados commitados não batem com a configuração e o lockfile; para o pipeline (FR-006) | não: usa o lockfile e os arquivos commitados |
| `workcell apply` | gera os arquivos e atualiza o lockfile (FR-007) | idem ao `validate` |
| `workcell doctor [--json]` | o mesmo diagnóstico do início de sessão, no terminal: roda o `session-start.ps1` gerado em modo diagnóstico, sem atualizar o clone; sai com 1 se há o que corrigir (FR-023) | `git fetch` |
| `workcell update <pacote\|preset> [--to <versão>]` | sobe a versão de um pacote de skills (só com preset em pasta local: a versão do pacote é do preset, em `preset.yaml`) ou do preset do feed ou do git (em `factory.yaml`); sem `--to`, a maior versão publicada. Muda só o valor no arquivo, gera os arquivos e mostra a diferença de cada skill usada e das dependências. Se a versão nova renomeia ou remove uma skill usada, a validação aponta a máquina e o arquivo volta como estava (FR-027) | sim |
| `workcell bench <estação> [--machine <nome>] [--runs 3]` | roda a bancada da estação sem gravar no tracker e imprime o relatório: cada caso numa pasta temporária com as skills do projeto, `claude -p` com o modelo e o esforço da máquina, `--strict-mcp-config` (sem servidor MCP) e as escritas do tracker em `--disallowedTools`; depois um juiz confere as checagens da inspeção e o esperado do caso. Relata cada item como acertos/rodadas. `--machine` testa outra máquina da estação cuja skill já esteja em `.claude/skills` (FR-026, R12) | modelo, pelo `claude -p` |
| `workcell preset-check [--previous <origem>]` | no repositório do preset (`--dir` na pasta dele), para o pipeline que publica: valida as configurações de `compat/` contra a versão atual e, com `--previous` (como em `preset.uses`), as regras de versão contra a última publicada (FR-002e, FR-002g) | só para baixar a versão anterior |
| `workcell installer [--out <arquivo>]` | gera o `install-<fábrica>.ps1` (`instalar-<fábrica>.ps1` antes da `schemaVersion` 3) com o endereço https do remoto `origin`, sem usuário nem senha; remoto ssh é erro (FR-024) | não |
| `factory --version` | versão do CLI | não |

## Saída de erro de validação

Cada erro aponta arquivo, campo e o que fazer:

```text
factory/factory.yaml: stations.revisao-ux: a estação não existe no preset
  @acme/preset-exemplo@1.0.0. Para mudar as estações: peça a quem mantém o preset,
  instale um fork do preset ou crie um preset local (docs/guia.md#mudar-a-linha).
```

`--json`: `{ "formatVersion": 1, "ok": false, "errors": [{ "file", "field", "code", "message" }],
"warnings": [ ... ] }`.

> Desde a 0.41.0, os códigos (`code`) são em inglês; na 0.41.x o código antigo seguiu ao lado, como
> `legacyCode`, que saiu na 0.42.0. A tabela está em [docs/glossary.md](../../../glossary.md#diagnostic-codes).

## Códigos de saída

| Código | Sentido |
|---|---|
| `0` | sucesso (pode haver avisos) |
| `1` | validação falhou ou `plan --check` encontrou diferença |
| `2` | uso incorreto (comando ou opção desconhecida) |
| `3` | dependência externa indisponível (`git`, `npm`, `claude`, feed, rede) |
| `4` | `schemaVersion` desconhecida para este CLI: atualize o CLI (FR-028) |

## Garantias

- Nenhum comando grava no tracker nem lê o tracker.
- Nenhum comando imprime valor de variável de ambiente; só o nome.
- `apply` e `plan` produzem a mesma saída para a mesma entrada em qualquer sistema (FR-009):
  ordem estável, fim de linha `\n`, sem data no conteúdo gerado.
