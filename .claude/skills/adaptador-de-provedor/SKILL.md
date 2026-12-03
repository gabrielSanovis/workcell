---
name: adaptador-de-provedor
description: "Padrão do workcell para o que depende do provedor de agente (hoje o Claude Code; amanhã, por exemplo, o Gemini com o Antigravity): o código da fábrica fala com um adaptador, nunca direto com o provedor. Use sempre que for adicionar feature, refatorar ou corrigir bug em código que toca o provedor (caminhos .claude/, settings.json, hooks e seus eventos e campos, agentes, skills, CLAUDE.md, nomes mcp__servidor__ferramenta, claude -p, modelo e effort). Não é para varrer o projeto: aplique só no que a mudança já vai mexer."
---

# Adaptador entre o workcell e o provedor

O workcell gera e confere uma fábrica para um provedor de agente. Hoje só existe o Claude Code, mas
o motor não pode depender dele: um segundo provedor (por exemplo, o Gemini com o Antigravity) tem
de entrar escrevendo um adaptador novo, sem mexer nas estações, no board, no lote nem no tracker.

O modelo é o adaptador do tracker (`src/tracker/adapter.ts` e `src/tracker/registry.ts`): o motor
fala em termos da fábrica (escrita, chamada, destino), e o adaptador traduz para o Jira. Com o
provedor é igual: o motor fala em termos da fábrica (estação, inspetor, veredito, ferramenta do
board, evento de "antes da ferramenta"), e o adaptador do provedor traduz para o Claude Code.

## Quando aplicar

Só no que a tarefa já vai mexer: feature nova, refatoração ou correção de bug que toca código
acoplado ao provedor. **Não** faça uma varredura nem um PR só para isso. A regra é deixar o trecho
que você tocou melhor do que estava:

- código novo que precisa de algo do provedor nasce atrás do adaptador;
- código existente que você já está mudando e que fala direto com o provedor passa para o adaptador,
  no mesmo commit, se a mudança for pequena; se crescer, deixe um comentário `TODO(provedor)` no
  ponto e cite no PR;
- código acoplado que a tarefa não toca fica como está.

## O que é do provedor

Tudo o que mudaria se o agente fosse outro. Exemplos no workcell de hoje:

- caminhos e arquivos gerados: `.claude/`, `.claude/settings.json`, `.claude/agents/*.md`,
  `.claude/skills/*/SKILL.md`, `CLAUDE.md`, `.mcp.json`, e o frontmatter deles (`model`, `effort`,
  `tools`);
- hooks: nomes de evento (`PreToolUse`, `PostToolUse`, `SubagentStop`, `UserPromptSubmit`,
  `SessionStart`), matchers, o formato de saída (`hookSpecificOutput`, `permissionDecision`) e os
  campos da entrada (`tool_name`, `tool_input`, `tool_response`, `agent_id`, `agent_type`,
  `session_id`, `CLAUDE_PROJECT_DIR`);
- nomes de ferramenta: `mcp__<servidor>__<ferramenta>`, `Agent`, `Task`, `Skill`, e o resultado do
  `Agent` (`status: async_launched`, `agentId`);
- permissões (`permissions.allow`, `permissions.ask`, `permissions.deny`) e a linha de status;
- a execução sem interface da bancada (`claude -p`) e as variáveis de credencial do modelo;
- nomes de modelo e de esforço (`sonnet`, `medium`).

O que **não** é do provedor e não entra no adaptador: o preset, as estações, os roteiros, o lote e
o envelope, o board, o tracker e o carimbo.

## Como fazer

1. Procure se já existe o ponto no adaptador do provedor. Enquanto ele não existir, o primeiro
   trecho que precisar cria o módulo `src/provider/` com a interface (`ProviderAdapter`) e o
   adaptador `claude-code`, no mesmo formato do tracker: interface em `adapter.ts`, implementação
   em um arquivo por provedor e escolha em `registry.ts`. Comece pequeno: só os membros que a sua
   mudança usa.
2. O motor pede ao adaptador em termos da fábrica, por exemplo `provider.toolName(servidor,
   ferramenta)`, `provider.agentFile(nome)`, `provider.hookEvent('antes-da-ferramenta')`. Nada de
   `'.claude/...'`, `mcp__...` ou nome de evento escrito direto no código do motor.
3. Nos hooks em PowerShell, o que é do provedor vai para funções de `common.ps1` (por exemplo, ler
   o id e o tipo do subagente da entrada) ou para o `manifest.json`, que o gerador preenche pelo
   adaptador. O corpo do hook fala em termos da fábrica.
4. Os testes da parte da fábrica não dependem do provedor; os do adaptador conferem a tradução
   (nome da ferramenta, caminho, evento) para o Claude Code.
5. No PR, diga em uma linha o que passou para o adaptador e o que ficou acoplado (com o
   `TODO(provedor)`).

## Exemplo

Antes, no gerador:

```ts
export const VERDICT = `mcp__${BOARD_SERVER}__${VERDICT_TOOL}`;
```

Depois, pelo helper que já existe para os nomes de ferramenta MCP (o primeiro passo para ele ir ao
adaptador do provedor):

```ts
export const VERDICT = mcpToolName(BOARD_SERVER, VERDICT_TOOL);
```
