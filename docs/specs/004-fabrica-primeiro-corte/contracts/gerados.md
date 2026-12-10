# Contrato: arquivos gerados no projeto

O que o `apply` escreve e o `plan --check` confere. Arquivos inteiros levam o cabeçalho
`gerado pelo workcell apply a partir de factory/factory.yaml; não edite` (no formato de comentário de
cada tipo; em JSON, no campo `"$generated"` quando o formato aceita, senão só no lockfile).

| Caminho | Tipo | Conteúdo |
|---|---|---|
| `.claude/skills/factory-<estação>/SKILL.md` | inteiro | skill de entrada da estação: `model` e `effort` da máquina, roteiro dos passos (ler a issue, chamar a skill da máquina, chamar o inspetor, mostrar o lote, gravar, transicionar), contrato e parâmetros já preenchidos |
| `.claude/agents/factory-inspector-<estação>.md` (`factory-inspetor-` antes da `schemaVersion` 3) | inteiro | subagente inspetor: `model`, `effort`, `tools` só de leitura, checagens da estação |
| `.claude/skills/<skill externa>/**` | inteiro (cópia) | skills do pacote externo sem alteração, mais as dependências, com a licença |
| `.claude/factory/hooks/*.ps1` | inteiro | hooks ([hooks.md](hooks.md)) |
| `.claude/factory/statusline.ps1` | inteiro | linha de status que grava o custo da sessão |
| `.claude/factory/manifest.json` | inteiro | o que os hooks leem: fábrica, estações, máquinas e versões, ferramentas do MCP permitidas por estação, estados, limites, nome da variável de limites e da chave, depreciações |
| `.claude/settings.json` | chaves gerenciadas | `hooks` da fábrica; `permissions.ask` com as ferramentas de escrita do MCP; `permissions.allow` com as de leitura; `statusLine` só se ausente |
| `.mcp.json` | chave gerenciada | `mcpServers.<tracker.mcpServer>` com o endereço do APIM e `${<apimKeyEnv>}` |
| `CLAUDE.md` | bloco gerenciado | entre `<!-- factory:begin -->` e `<!-- factory:end -->`: como usar a fábrica e as skills de entrada |
| `docs/agents/issue-tracker.md` | inteiro | regras do tracker para as skills externas: projeto, tipos, estados, formato de texto, ferramentas do MCP |
| `factory/factory.lock.json` | inteiro | lockfile ([data-model.md](../data-model.md#lockfile-factoryfactorylockjson-gerado)) |
| `.gitignore` | linhas gerenciadas | `factory/local.yaml` e `.claude/factory/state/` |

## Lockfile

```json
{
  "lockVersion": 1,
  "motor": "0.1.0",
  "locale": "pt-BR",
  "preset": { "uses": "@acme/preset-exemplo@1.0.0", "version": "1.0.0", "sha256": "…" },
  "packs": {
    "mattpocock": {
      "source": "https://github.com/mattpocock/skills", "ref": "v1.3.2", "commit": "…",
      "files": { "grill-me/SKILL.md": "…", "grilling/SKILL.md": "…" }
    }
  },
  "generated": { ".claude/skills/factory-refinar/SKILL.md": "…" },
  "managed": {
    ".claude/settings.json": ["hooks.SessionStart[factory]", "permissions.ask[mcp__mcp-atlassian__jira_update_issue]"],
    ".mcp.json": ["mcpServers.mcp-atlassian"]
  },
  "adopted": { ".claude/skills/qa-e2e/SKILL.md": "sha256 anterior" }
}
```

## Regras

- O `apply` nunca altera nem apaga um arquivo que não está em `generated`, `managed` ou `adopted`
  (FR-008). Um arquivo escrito à mão no caminho de um arquivo a gerar, sem a configuração citar a
  ferramenta dele, é erro de validação (caso de borda da spec).
- O `plan --check` falha se: um arquivo de `generated` tem hash diferente; uma chave gerenciada
  sumiu ou mudou; a configuração gera algo que não está no lockfile.
- Nenhum arquivo gerado contém valor de segredo; só `${NOME}`.
