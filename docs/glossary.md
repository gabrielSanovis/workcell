# Glossary

The English names workcell uses in code, docs, messages and contracts, next to the Portuguese ones
the project started with. Fix the term here before renaming anything (issue #53): code, docs and
messages use the same word for the same thing.

New code is born in English. Existing folders, types and comments move to English when a file is
touched for another reason, never in a sweep PR (the same rule as the `adaptador-de-provedor` skill).
Contracts that people automate on (diagnostic codes, generated names, lockfile fields) change only
with an alias or a new `schemaVersion` and `workcell migrate`.

## Terms

| English | Português | What it is |
|---|---|---|
| factory | fábrica | the project's configured line: preset, stations, machines, trackers, hooks |
| line | linha, esteira | the order of stations an issue goes through; in the preset, `lines.<name>`: the stations that take one issue type to a final product |
| station | estação | one step of the line: what it receives, what it delivers, its inspection |
| machine | máquina | how a station does its work: the skill, model and effort it runs with |
| route | roteiro | a line in `presetSchema` 1, keyed by the issue type (`routes.Story`) |
| product | produto | a kind of work output a station delivers (`refined`, `ready`): `products` in the preset, `products.<name>.lives` in the plant |
| place | lugar | where a product lives in a target, in the adapter's word: a Jira `status`, a GitHub `label`, a board `column` |
| state | estado | a product, as `presetSchema` 1 and `schemaVersion` 1 to 3 call it (`states`) |
| status | status | the tracker's own name for a state (`states`, `statesByType`; `lives.<target>.status` in `schemaVersion` 4) |
| inspection | inspeção | the check of a station's batch before anything is written |
| inspector | inspetor | the subagent that runs the inspection and returns the verdict |
| verdict | veredito | the inspector's result: `APPROVED` or `REJECTED` |
| batch | lote | the writes a station records on the board for approval |
| approval | aval | a person's explicit OK before a write reaches an external target |
| request to confirm | pedido a confirmar | a board line the person sent ("Aprovo subir…" or "Sincronizei à mão…") that has no effect yet: it waits for the confirmation |
| confirmation | confirmação | the factory finds the person's message in the transcript, and the request takes effect: an approval, or a write synced by hand |
| transcript | transcript | the file where the provider keeps the conversation of a session |
| stamp | carimbo | the mark of which station, machine and person produced a write |
| bench | bancada | the preset's test cases for each station (`bench/<station>/*.yaml`) |
| board | board | the local board where batches wait for approval and are pushed |
| preset | preset | the versioned package with stations, machines, routes and bench |
| pack | pacote | an external skill package a machine uses (`packs.<name>`) |
| engine | motor | the workcell version a preset or factory requires |
| tracker | tracker | where issues live (Jira, the local board) |
| target | destino | where products live and writes go (`targets.<name>`; `trackers.<name>` before `schemaVersion` 4) |
| forge | forge | where the branches, the pull requests and the reviews of the project live (GitHub): the kind of a target, next to `tracker` |
| block | bloco | the part of a pull request's body that one station writes, between its two marks; the rest is of people and of other stations |
| finding | achado | one point of a review, with its severity and, when it has one, its line of the diff |
| held write | escrita retida | a write of a forge that is open on the board and may not go out now, with the reason (`hold`): the pull request changed, or the person has a draft review there |
| origin | origem | where raw material comes from and what wakes the factory (`origins.<name>`) |
| source | origem | the tracker issues are read from (the origin's target); also where a preset comes from |
| lockfile | lockfile | `factory/factory.lock`: the exact versions and hashes generated |
| generated files | gerados | what `workcell apply` writes into the project |
| provider | provedor | the agent runtime the factory generates for (Claude Code today) |
| limits | limites | time and cost caps per station run |
| shell guard | guarda do shell | reads the text of a shell command and answers `read`, `local`, `remote` or `unknown` (`src/hooks/shell-guard.ts`) |
| runner | executor | a program that runs the command it gets as arguments (`bash -c`, `xargs`): the list the provider's rules and the shell guard share |

## Generated names

From `schemaVersion` 3 on (`src/config/names.ts`); a project on 1 or 2 keeps the Portuguese names until
it runs `workcell migrate` and `workcell apply`.

| English (`schemaVersion` 3) | Portuguese (1 and 2) |
|---|---|
| `factory-inspector-<station>` | `factory-inspetor-<station>` |
| `install-<factory>.ps1` | `instalar-<factory>.ps1` |

The status of a write on each target, in the local board (board format 2; format 1 has the Portuguese
ones and is read too):

| English (format 2) | Portuguese (format 1) | What it is |
|---|---|---|
| `to-push` | `a-subir` | waiting for the push to the target |
| `pushed` | `enviado` | the target took it (final) |
| `pending` | `pendente` | the target refused it or does not cover the markup; `reason` says why |
| `synced-manually` | `sincronizado-a-mao` | a person wrote it on the target by hand and gave the key (final) |

## Diagnostic codes

The `code` of each error and warning in the `--json` of the commands. Up to 0.4 the codes were in
Portuguese; in 0.41.x the old code was still accepted and went out next to the new one as
`legacyCode`. 0.42.0 removed both: the old code below is only a record. A code born in English after 0.4 has no legacy code (—). Keep
this table in step with `src/config/codes.ts` (a test checks it).

| Code | Legacy code (0.4) |
|---|---|
| `adapter-not-conformant` | — |
| `adapter-reads-added` | — |
| `adapter-removed` | — |
| `adapter-schema` | — |
| `adapter-shadows-builtin` | — |
| `broken-block` | — |
| `pending-review-changed` | — |
| `pending-review-exists` | — |
| `push-failed` | — |
| `stale-pull-request` | — |
| `approval-required` | `aval-obrigatorio` |
| `board-busy` | `board-ocupado` |
| `board-failed` | `board-falhou` |
| `board-folder-not-writable` | `board-pasta` |
| `board-not-starting` | `board-nao-abre` |
| `board-outdated` | `board-desatualizado` |
| `board-read-only` | `board-so-leitura` |
| `board-unavailable` | `board-indisponivel` |
| `broken-loop` | — |
| `broken-route` | `roteiro-quebrado` |
| `class-below-floor` | — |
| `class-lowered` | — |
| `conflicts-with-manual-file` | `conflito-com-arquivo-manual` |
| `content-rule-on-local` | — |
| `conversion-mismatch` | `conversao-falha` |
| `cost-not-measured` | `custo-sem-medida` |
| `credential-in-remote` | — |
| `deprecated-station` | `estacao-depreciada` |
| `duplicate-file` | `arquivo-repetido` |
| `duplicate-line` | — |
| `duplicate-machine` | `maquina-duplicada` |
| `duplicate-route` | — |
| `duplicate-server` | `servidor-repetido` |
| `empty-bench` | `bancada-vazia` |
| `empty-compat` | `compat-vazio` |
| `empty-inspection` | `inspecao-vazia` |
| `empty-route` | `roteiro-vazio` |
| `engine-mismatch` | — |
| `engine-operation` | — |
| `expected-variable-name` | `nome-de-variavel` |
| `external-dependency` | `dependencia-externa` |
| `factory-not-installed` | `fabrica-nao-instalada` |
| `factory-outdated` | `fabrica-desatualizada` |
| `field-moved` | `campo-movido` |
| `general-status-for-type` | `status-geral-no-tipo` |
| `generated-mismatch` | `gerado-diferente` |
| `git-missing` | — |
| `git-not-logged-in` | `sem-login` |
| `hook-not-blocking` | `hook-nao-bloqueia` |
| `hooks-windows-only` | `hooks-so-windows` |
| `impact-all-low` | — |
| `implicit-line-dependency` | — |
| `incompatible-contract` | `contrato-incompativel` |
| `incompatible-engine` | `motor-incompativel` |
| `incomplete-review-steps` | — |
| `internal-error` | `erro-interno` |
| `invalid-branch-template` | — |
| `invalid-id` | `id-invalido` |
| `invalid-impact` | — |
| `invalid-input` | `entrada-invalida` |
| `invalid-locale` | `locale-invalido` |
| `invalid-lockfile` | `lockfile-invalido` |
| `invalid-migration` | `migracao-invalida` |
| `invalid-name` | `nome-invalido` |
| `invalid-operator` | `operador-invalido` |
| `invalid-path` | `caminho-invalido` |
| `invalid-pattern` | — |
| `invalid-place-value` | — |
| `invalid-range` | `faixa-invalida` |
| `invalid-shared-file` | `arquivo-compartilhado-invalido` |
| `invalid-source` | `origem-invalida` |
| `invalid-type` | `tipo-invalido` |
| `invalid-url` | `url-invalida` |
| `invalid-value` | `valor-invalido` |
| `invalid-version` | `versao-invalida` |
| `invariant` | `invariante` |
| `irreversible-needs-approval` | — |
| `key-env-unset` | `chave-ausente` |
| `key-header-without-key-env` | `sem-chave` |
| `key-visible-to-shell` | — |
| `limits-disabled` | `limites-desligados` |
| `line-delivers-mismatch` | — |
| `line-without-final-product` | — |
| `local-board-required` | `local-obrigatorio` |
| `local-changes` | `mudanca-local` |
| `machine-changed-station` | `maquina-mudou-de-estacao` |
| `machine-of-other-station` | `maquina-de-outra-estacao` |
| `machine-removed` | `maquina-removida` |
| `manual-migration` | `migracao-manual` |
| `markup-rejected` | `marcacao-recusada` |
| `merge-without-head` | — |
| `missing-hosts` | — |
| `missing-batch` | `lote-ausente` |
| `missing-config` | `configuracao-ausente` |
| `missing-engine` | `motor-ausente` |
| `missing-lockfile` | `lockfile-ausente` |
| `missing-name` | `sem-nome` |
| `missing-operation` | — |
| `missing-preset` | `preset-ausente` |
| `missing-read-role` | — |
| `missing-skill` | `skill-ausente` |
| `missing-version` | `sem-versao` |
| `node-missing` | `node-ausente` |
| `node-outdated` | `node-antigo` |
| `offline` | `sem-rede` |
| `old-schema` | `schema-antiga` |
| `operation-removed` | — |
| `operation-without-class` | — |
| `operation-without-target` | — |
| `other-forge-server` | — |
| `other-tracker-server` | `outro-servidor-do-tracker` |
| `outdated-lockfile` | `lockfile-desatualizado` |
| `pack-changed` | `pacote-mudou` |
| `parameter-without-default` | `parametro-sem-padrao` |
| `path-outside-project` | `caminho-fora-do-projeto` |
| `pending-migration` | `migracao-pendente` |
| `permission-outside-station` | `permissao-fora-da-estacao` |
| `place-without-write` | — |
| `plant-operations-reserved` | — |
| `preset-forge` | — |
| `preset-pack` | `pacote-do-preset` |
| `preset-read-pattern` | — |
| `preset-reads` | — |
| `preset-structure` | `estrutura-do-preset` |
| `preset-without-version` | `preset-sem-versao` |
| `product-without-origin` | — |
| `production-scope` | — |
| `provider-fails-open` | — |
| `read-pattern-matches-operation` | — |
| `read-tool-is-operation` | — |
| `read-tool-outside-pattern` | — |
| `remote-mismatch` | — |
| `review-in-progress` | — |
| `removal-without-deprecation` | `remocao-sem-depreciacao` |
| `repository-without-https` | `repositorio-sem-https` |
| `required-field` | `campo-obrigatorio` |
| `reserved-name` | `nome-reservado` |
| `route-delivers-mismatch` | — |
| `route-lost-station` | `roteiro-perdeu-estacao` |
| `route-without-final-product` | — |
| `scope-too-wide` | — |
| `route-without-type` | `roteiro-sem-tipo` |
| `secret` | `segredo` |
| `secret-in-generated` | `segredo-no-gerado` |
| `shared-type` | `tipo-compartilhado` |
| `single-external-target` | `destino-externo` |
| `single-forge-target` | — |
| `single-origin` | — |
| `skill-missing-from-pack` | `skill-ausente-no-pacote` |
| `skill-not-installed` | `skill-nao-instalada` |
| `state-removed` | `estado-removido` |
| `station-outside-route` | `estacao-fora-de-roteiro` |
| `station-removed` | `estacao-removida` |
| `syntax-error` | `sintaxe` |
| `target-key-not-sent` | — |
| `target-key-refused` | — |
| `target-not-checked` | — |
| `target-not-readable` | — |
| `target-server-unreachable` | — |
| `target-without-server` | `destino-sem-servidor` |
| `template-arg-without-rule` | — |
| `tool-class-conflict` | — |
| `type-not-accepted` | `tipo-nao-aceito` |
| `undeclared-cycle` | — |
| `unknown-approval` | — |
| `unknown-arg-rule` | — |
| `unknown-converter` | — |
| `unknown-expression` | — |
| `unknown-extractor` | — |
| `unknown-field` | `campo-desconhecido` |
| `unknown-kind` | — |
| `unknown-machine` | `maquina-desconhecida` |
| `unknown-operation` | — |
| `unknown-operation-class` | — |
| `unknown-pack` | `pacote-desconhecido` |
| `unknown-parameter` | `parametro-desconhecido` |
| `unknown-product` | — |
| `unknown-schema` | `schema-desconhecida` |
| `unknown-state` | `estado-desconhecido` |
| `unknown-station` | `estacao-desconhecida` |
| `unknown-tracker` | `tracker-desconhecido` |
| `unknown-type` | `tipo-desconhecido` |
| `unknown-write` | `escrita-desconhecida` |
| `unmapped-operation` | — |
| `unmapped-product` | — |
| `unmapped-state` | `estado-sem-traducao` |
| `unsupported-place` | — |
| `unused-product` | — |
| `update-failed` | `atualizacao-falhou` |
| `update-reverted` | `atualizacao-desfeita` |
| `use-trackers` | — |
| `version-mismatch` | `versao-divergente` |
| `version-not-bumped` | `versao-nao-subiu` |
