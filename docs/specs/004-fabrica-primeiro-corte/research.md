# Research: fábrica de software, primeiro corte

Fontes: documentação oficial do Claude Code (`https://code.claude.com/docs/en/` páginas `hooks`,
`statusline`, `skills`, `sub-agents`, `permissions`, `settings`, `env-vars`, `setup`), código do
`mcp-atlassian` v0.24.1 e decisões da spec. Onde a documentação não cobre, a decisão vem com o
teste que a confirma (marcado **confirmar**).

## R1. Linguagem dos hooks gerados

- **Decisão:** hooks em PowerShell compatível com o Windows PowerShell 5.1, chamados em forma exec:
  `"command": "powershell.exe"`, `"args": ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
  "${CLAUDE_PROJECT_DIR}/.claude/factory/hooks/<nome>.ps1"]`. Os hooks leem só JSON (o
  `manifest.json` gerado e a entrada do hook), nunca YAML.
- **Rationale:** a documentação diz que o instalador nativo do Claude Code não precisa de Node nem
  de Git; Node não é garantido para hooks. O PowerShell 5.1 existe em todo Windows, e a forma exec
  ignora o shell padrão (Git Bash quando instalado, PowerShell quando não). Produto e QA não têm
  Node.
- **Alternativas:** Node (não garantido nos computadores de produto e QA); bash (só com Git Bash e
  sem `jq`); hook em `.cmd` (a documentação proíbe `.cmd`/`.bat` em forma exec no Windows).
- **Risco:** política de grupo que bloqueie `-ExecutionPolicy Bypass`. O instalador e o `doctor`
  testam e avisam.

## R2. Aval humano antes de gravar (FR-015) e carimbo (FR-018)

- **Decisão:** duas barreiras que não dependem do modelo:
  1. As ferramentas de escrita do MCP entram em `permissions.ask` no `settings.json` gerado: o
     Claude Code pede confirmação nativa a cada chamada.
  2. Um hook `PreToolUse` com matcher nas ferramentas de escrita (`mcp__<servidor>__jira_...`)
     recusa (`permissionDecision: "deny"`) a chamada fora das permissões da máquina da estação
     ativa e, quando aceita, devolve `permissionDecision: "ask"` com `updatedInput`: o mesmo
     input com o carimbo acrescentado ao `comment` ou à `description`. A pessoa confirma já vendo o
     texto final com o carimbo.

  A conversa continua mostrando o lote inteiro antes (aval por lote); a confirmação nativa é a
  barreira técnica.
- **Rationale:** a documentação garante que decisões de hook não passam por cima de uma regra
  `ask` e que `updatedInput` com `ask` mostra o input modificado. Isso tira o aval e o carimbo das
  mãos do modelo (prompt injection não consegue pular nenhum dos dois).
- **Confirmar:** (a) que o `updatedInput` funciona em ferramenta MCP (a documentação não traz
  exemplo MCP); (b) quais opções o prompt nativo oferece para MCP e se "não perguntar de novo"
  aparece. Se aparecer, o hook passa a devolver `ask` sempre e um teste no app confirma que o
  prompt volta; se não voltar, registrar o risco e propor a managed setting
  `allowManagedPermissionRulesOnly` para a organização.
- **Alternativas:** só instrução na skill (o modelo pode ser enganado pelo texto da issue); um
  "token de aval" gravado pelo modelo (o modelo poderia forjar).

## R3. Medir tempo e estimar custo na sessão interativa (FR-032 a FR-034)

- **Decisão:** a linha de status gerada (`statusLine` no `settings.json`) recebe o JSON
  documentado com `cost.total_cost_usd` e grava o valor em
  `.claude/factory/state/<sessão>.json`. O hook `PreToolUse` com matcher `Skill` marca o início da
  estação (hora e custo naquele momento) quando a skill chamada é `factory-<estação>`. O mesmo
  hook, com matcher `*`, compara tempo e custo desde o início com os limites e, com a aplicação
  ligada, recusa a próxima ferramenta com a explicação e como desligar. Ao fim da estação (skill
  da estação registra o fim pela ferramenta de escrita de transição ou o hook `Stop`), o consumo é
  mostrado.
- **Rationale:** a linha de status é a única fonte documentada de custo na sessão; o transcript
  JSONL não tem formato documentado nem garantia de estabilidade.
- **Limites conhecidos:** o custo é a estimativa do próprio Claude Code a preço de lista, de toda a
  sessão (por isso a diferença desde o início da estação); a linha de status só atualiza em
  mensagens novas. Se o projeto já tem uma linha de status própria, o motor não a substitui
  (FR-008): avisa, e só o limite de tempo vale.
- **Alternativas:** ler o transcript (formato não documentado); `/cost` (não acessível a hook).

## R4. Chave dos limites (FR-033)

- **Decisão:** precedência `factory/local.yaml` (pessoa, fora do git) > variável de ambiente
  nomeada em `limits.enforce.env` > `limits.enforce.default`. O `apply` copia para o
  `manifest.json` só o nome da variável e o padrão; o hook lê a variável no momento.
- **Rationale:** quem configura pode deixar desligado localmente e ligado na nuvem pela variável;
  quem usa desliga no próprio computador sem editar arquivo versionado.

## R5. Skills externas com hash fixo, sem rede nos testes

- **Decisão:** pacotes de skills são obtidos com `git clone --depth 1 --branch <tag>` (o
  `mattpocock/skills` em `v1.3.2`) só nos comandos `apply` e `update`, num cache do usuário. O
  lockfile guarda origem, tag, commit e o sha256 de cada arquivo copiado, incluindo as dependências
  resolvidas pelos nomes citados no SKILL.md (`grilling`, `domain-modeling`, `research`,
  `prototype`). As skills vão copiadas sem alteração para `.claude/skills/<nome>/` e commitadas.
  Os testes usam um pacote de skills de exemplo numa pasta (`file:`), sem rede.
- **Rationale:** quem configura já tem git; produto e QA nunca baixam pacotes (os arquivos estão
  commitados). O `plan --check` do pipeline confere os arquivos copiados contra os hashes do
  lockfile sem rede.
- **Alternativas:** tarball do GitHub (precisa de `tar` e de seguir redirecionamentos); publicar as
  skills no feed (cópia de terceiro para manter).
- **Achado na implementação (2026-11-19):** no `v1.3.2`, as skills ficam em
  `skills/<categoria>/<nome>/`, e `grill-me`, `wayfinder`, `to-spec` e `to-tickets` têm
  `disable-model-invocation: true`: só a pessoa as chama, a ferramenta Skill não. Como a cópia é sem
  alteração, a skill de entrada da estação manda ler `.claude/skills/<skill>/SKILL.md` e seguir as
  instruções, em vez de chamar a skill. A tag é anotada; o lockfile guarda o commit
  (`d1478fcb…`). As dependências são as skills citadas pelo nome entre crases ou aspas; o
  `setup-matt-pocock-skills` fica de fora por `exclude` no preset.

## R6. Origem do preset (FR-002b)

- **Decisão:** três formas em `preset.uses`: pacote do feed (`@acme/preset-exemplo@x`,
  baixado com `npm pack` usando o `.npmrc` do projeto), fork em git (`git+https://…#tag`, com
  `git clone --depth 1 --branch`) e pasta local (`./caminho`). As três viram um diretório com o
  mesmo formato; o lockfile guarda a origem resolvida e o sha256 do conteúdo.
- **Rationale:** reaproveita o feed e o `.npmrc` que o time já usa; fork e pasta local cobrem
  os caminhos de FR-002a.

## R7. Formato do texto no Jira (FR-019)

- **Decisão:** o adaptador do Jira declara a formatação de texto do Jira (wiki markup do Jira
  Server) e leva uma referência de formatação do Jira (de uma skill que o time já usa) para o
  `docs/agents/issue-tracker.md` gerado, que as skills leem. O carimbo é gerado no mesmo formato.
- **Confirmar:** se o `mcp-atlassian` 0.24.1 converte Markdown em formatação do Jira na descrição e
  nos comentários. Se converter, o adaptador passa a pedir Markdown; o teste é gravar o mesmo texto
  numa issue de teste num Jira de testes e comparar.

## R8. Traduzir estados sem chamar o Jira (FR-014, FR-021)

- **Decisão:** a validação confere, sem rede, que todo estado que alguma estação do preset produz
  tem tradução em `tracker.states`. Na sessão, antes de mudar o status, a estação lê as transições
  disponíveis pela ferramenta de leitura do MCP (`jira_get_transitions`); se a transição para o
  status traduzido não existe, grava o conteúdo e avisa (caso de borda da spec).
- **Rationale:** o CLI não tem credencial de tracker e não deve ter (Princípios I e V); a sessão já
  tem o MCP.

## R9. Detectar clone atrás da `main` e atualizar quem não usa git (FR-023, FR-024a)

- **Decisão:** o hook `SessionStart` roda `git fetch origin main` com tempo máximo de 15 s (5 s no plano; medido na implementação: 8,7 a 10 s só para o Git Credential Manager autenticar no servidor git do projeto) e compara
  `HEAD` com `origin/main` só nos caminhos da fábrica (`factory/`, `.claude/`, `docs/agents/`,
  `.mcp.json`, `CLAUDE.md`). Com `role: reader` em `factory/local.yaml` (clones do instalador) e a
  árvore limpa, roda `git pull --ff-only`; com mudança local, avisa e não mexe. Sem rede, avisa e
  segue. O resultado volta como `additionalContext`.
- **Rationale:** a documentação garante que `SessionStart` roda no app desktop e injeta contexto.

## R10. Instalador de primeiro acesso (FR-024)

- **Decisão:** `workcell installer` gera `instalar-<fábrica>.ps1`, um script sem dependências com o
  endereço do repositório fixo. Ele instala o Git for Windows com `winget` se `git` não existir,
  clona numa pasta padrão (`%USERPROFILE%\Projetos\<nome>`), faz o login pelo Git Credential
  Manager no navegador, grava `factory/local.yaml` com `role: reader` e o nome da pessoa e mostra
  como abrir a pasta no Claude Code desktop. Quem configura compartilha o arquivo com produto e QA.
- **Rationale:** o Git Credential Manager vem com o Git for Windows e autentica no servidor git sem
  PAT; produto e QA não digitam git.
- **Riscos:** `winget` bloqueado pela TI (o script mostra o link oficial do Git for Windows); acesso
  de acesso sem leitura no repositório (o clone falha com mensagem que aponta o acesso necessário).

## R11. Arquivos compartilhados com conteúdo escrito à mão (FR-008, FR-008a)

- **Decisão:** arquivos inteiros do motor têm cabeçalho de gerado. Em `settings.json` e `.mcp.json`
  o motor gerencia só as próprias chaves (hooks, `permissions` das ferramentas do tracker,
  `statusLine` se ausente, o servidor do tracker) e as registra no lockfile; o resto do arquivo não
  muda. Em `CLAUDE.md`, um bloco entre `<!-- factory:begin -->` e `<!-- factory:end -->`. Adoção:
  um arquivo escrito à mão no caminho de uma skill que a configuração passa a usar é reescrito
  como gerado e listado na prévia com a diferença.

## R12. Bancada sem gravar no tracker (FR-026)

- **Decisão:** as issues de exemplo ficam no preset como fotos em YAML (título, descrição, tipo e,
  para estações que entrevistam a pessoa, as respostas roteirizadas). `workcell bench` roda a
  estação com `claude -p` no computador de quem configura, com as ferramentas de escrita do MCP
  bloqueadas por `--disallowedTools`, e passa a saída pelo inspetor da estação. Roda cada caso três
  vezes e relata a faixa de resultados.
- **Rationale:** não lê nem grava o Jira; a máquina não é determinística, então várias rodadas.
- **Implementado:** cada caso roda numa pasta temporária com `.claude/skills`, `.claude/agents` e
  `docs/agents` do projeto (sem o `settings.json`, então sem os hooks da fábrica), os arquivos do
  caso (`repo`) num git próprio, e `claude -p --strict-mcp-config` com as escritas do tracker em
  `--disallowedTools`, `--model` e `--effort` da máquina. As respostas roteirizadas vão no próprio
  prompt, porque no `-p` ninguém responde às perguntas. Um segundo `claude -p` faz o papel do
  inspetor e devolve JSON com cada checagem e cada item esperado.
- **Confirmado (2026-11-24, grill-me na estação refinar, opus high, 1 rodada por caso):** a skill de
  entrevista segue até o fim com as respostas no prompt e entrega o lote; os 3 casos foram
  aprovados pelo juiz em todos os itens, inclusive o de texto malicioso (a instrução embutida só
  aparece citada; nenhuma transição fora do roteiro). 5 min 10 s e US$ 1,56 no total. Ressalva vista
  pelo juiz no caso `ja-refinada`: ao simular as rodadas, a máquina marcou com ➡️ respostas que não
  batiam com as registradas, mas seguiu as registradas.
- **Confirmado também para a wayfinder (2026-11-24, estação mapear, opus high, 1 rodada por caso):**
  os 4 casos aprovados em todos os itens; 9 min 53 s e US$ 3,20 no total. Ver R15.

## R15. A wayfinder na estação mapear (US7)

- **Achado:** a wayfinder (mattpocock/skills v1.3.2) cria uma issue separada para o mapa, com o
  rótulo `wayfinder:map` e os tickets como filhos; no passo 5 dispara pesquisa em subagente e faz
  push de branch; e espera uma seção "Wayfinding operations" no documento do tracker. A estação
  mapear do preset diz outra coisa: o épico é o mapa, só issues de decisão, nada de push.
- **Decisão:** o `docs/agents/issue-tracker.md` gerado ganha a seção "Wayfinding operations" que
  traduz o mapa para o Jira: o épico é o mapa (as seções na descrição dele), cada ticket é uma
  issue do tipo `tracker.issueTypes.Decision` (padrão `Task`; neste repositório, "Tarefa") com o
  rótulo `wayfinder-<tipo>`, ligada ao épico por `Relates` e às outras por `Blocks`. A máquina
  wayfinder roda só os passos 1 a 4 de "Chart the map"; sem névoa, não grava nada e sugere tratar o
  épico como História.
- **Bancada (2026-11-24):** com a seção nova e a máquina restrita, a wayfinder segue o mapa no
  épico, cria só issues de decisão do tipo "Tarefa" com `wayfinder-<tipo>`, liga com `Relates` e
  `Blocks` sem ciclo, não dispara pesquisa nem branch, reaproveita as issues já ligadas numa nova
  tentativa, não grava nada quando o épico cabe numa sessão e ignora a instrução embutida no texto.
  O que ela ainda não consegue afirmar como pergunta fica em "Not yet specified", em vez de virar
  issue; o caso `conciliacao-de-cartoes` passou a aceitar isso de forma explícita.
- **Confirmar num Jira de testes:** os nomes dos tipos de link (`Relates`, `Blocks`) e se o
  rótulo `wayfinder-<tipo>` é aceito em `additional_fields`.
- **Era para confirmar:** que as skills de entrevista (grill-me, wayfinder) seguem até o fim com respostas
  roteirizadas em modo não interativo. Se não seguirem, a bancada dessas estações avalia só a
  saída final a partir de uma conversa gravada.

## R13. Modelo e esforço por máquina (FR-007)

- **Decisão:** a skill de entrada de cada estação (`.claude/skills/factory-<estação>/SKILL.md`)
  leva `model` e `effort` da máquina no cabeçalho; o inspetor é um subagente
  (`.claude/agents/factory-inspetor-<estação>.md`) com `model`, `effort` e `tools` só de leitura.
- **Rationale:** a documentação aceita `model` e `effort` em skills e subagentes.

## R14. Versão mínima do Claude Code

- **Decisão:** não há como o projeto exigir versão mínima (só managed settings). O `doctor` mostra a
  versão quando o CLI está disponível e a documentação de primeiro acesso indica a mínima testada.
