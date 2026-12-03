# Contrato: CLI (mudanças)

Só o que muda em relação a [004/contracts/cli.md](../../004-fabrica-primeiro-corte/contracts/cli.md).

## `workcell migrate`

```text
workcell migrate [--dir <projeto>] [--check] [--json]
```

- Migra o `factory/factory.yaml` da `schemaVersion` 1 para a 2 ([configuracao.md](configuracao.md)).
- `--check`: não grava; sai com `1` se houver migração a fazer.
- Saída `0`: migrado ou já na 2. Saída `1`, como nos outros comandos (2 é erro de uso no CLI):
  `--check` com migração pendente (`migracao-pendente`), configuração inválida (as mesmas mensagens
  do `validate`) ou bloco `tracker` em estilo de fluxo, que pede a migração à mão
  (`migracao-manual`). O `--json` diz qual pelo código.
- Depois de migrar, a mensagem lembra de rodar `workcell apply` e commitar os dois juntos.

## `workcell apply` e `workcell plan`

Passam a gerar também:

| Arquivo ou chave | O quê |
|---|---|
| `.claude/factory/board.mjs` | bundle do servidor do board e do conversor (arquivo inteiro gerado, hash no lockfile) |
| `.claude/skills/factory/SKILL.md` | a skill `/factory`, que chama `open_board` |
| `.mcp.json` → `mcpServers.factory-board` | `{ "command": "node", "args": [".claude/factory/board.mjs", "serve"] }` (R6) |
| `settings.json` → `permissions.allow` | `mcp__factory-board__open_board`, `record_batch`, `pending`, `create_item`, `get_item`, `verdict` |
| `settings.json` → `permissions.ask` | `mcp__factory-board__mark_synced` (fecha uma escrita sem ela ir ao destino) |
| `settings.json` → `permissions.ask` | as escritas dos destinos externos saem daqui: o hook decide `ask` ou `allow` (R5) |
| `settings.json` → `enabledMcpjsonServers` | item `factory-board` (R6) |
| `settings.json` → hooks | matcher do `PostToolUse` ampliado para as escritas dos destinos externos ([hooks.md](hooks.md)) |
| `.claude/factory/manifest.json` | `manifestVersion: 2` |
| bloco do `CLAUDE.md` | cita `/factory` e que toda escrita vai primeiro para o board |

`plan --check` acusa o `board.mjs` editado à mão como qualquer outro arquivo gerado.

## `workcell doctor`

Acrescenta, nesta ordem, cada uma com código próprio:

| Código | Checagem |
|---|---|
| `node-ausente` / `node-antigo` | `node --version` existe e é 24 ou mais |
| `board-nao-abre` | `node .claude/factory/board.mjs serve` responde ao `initialize` e lista as ferramentas |
| `board-pasta` | a pasta do board existe ou pode ser criada, e aceita gravação |
| `conversao-falha` | o `render` converte o lote de exemplo para cada destino habilitado com o resultado esperado |

## `workcell installer`

O instalador gerado passa a garantir o Node (R7): se `node --version` for menor que 24 ou não
existir, baixa o zip oficial da última 24 de `nodejs.org`, confere o sha256 com o `SHASUMS256.txt`
da mesma pasta, extrai em `%LOCALAPPDATA%\Programs\nodejs` e acrescenta ao PATH do usuário, sem
pedir administrador.
