# Contract: CLI

Only `workcell migrate` changes its options. `validate`, `plan`, `apply`, `doctor` and the rest keep
theirs; they accept `schemaVersion` 4 and report the new codes of
[research R11](../research.md#r11-new-diagnostic-codes) and
[R12](../research.md#r12-the-chain-validate-checks-issue-105). `plan` also draws the plant graph
(issue #105), below.

## `workcell migrate`

Takes `factory/factory.yaml` from `schemaVersion` 1, 2 or 3 to 4. It edits the YAML document, keeping
comments and the order of the keys that survive, as it does today from 1 to 3.

| From (v3) | To (v4) |
|---|---|
| `schemaVersion: 3` | `schemaVersion: 4` |
| `trackers:` | `targets:` (same position, same comments) |
| the enabled external target `trackers.<t>` | `origins.<t>: { target: <t>, trigger: manual }`, right after `targets` |
| `trackers.<t>.states.<p>: "S"` | `products.<p>.lives.<t>: { status: "S" }` (the adapter's word: `status` for Jira, `label` for GitHub) |
| `trackers.<t>.statesByType.<type>.<p>: "S"` | `products.<p>.lives.<t>.byType.<type>: "S"` |
| `trackers.local.states.<p>: "C"` | `products.<p>.lives.local: { column: "C" }` |
| `trackers.<t>.source`, explicit or by default, on any block | dropped (the origin comes from the row above, not from `source`) |

- `products` goes right after `origins`, in the order of the preset's products, so the plant reads
  targets → origins → products → stations.
- **Exactly one origin.** Only the enabled external target becomes an origin. In v3 `source` is `true`
  by default on every external block, disabled ones included (`readExternal` in
  `src/config/trackers.ts`), so `source` is never what decides: a disabled target never becomes an
  origin, and `trackers.local`, which has no `source`, never does either. A v3 plant whose enabled
  target has `source: false` is already invalid today (`single-external-target`), and `migrate`
  refuses invalid plants before editing them, as it does now.
- From 1 and 2 it first applies today's steps to 3, unchanged: `tracker` → `trackers`,
  `access.apimKeyEnv` → `keyEnv`, and the rename of the generated installer
  (`instalar-<factory>.ps1` → `install-<factory>.ps1`). Then the table above, in one run.
- `locale` depends on where the plant starts. **From 1 or 2** with no `locale`, `migrate` adds
  `locale: pt-BR`, as today (Portuguese was the only language before the key existed). **From 3** it
  never touches `locale`: v3 and `locale` came together in 0.41.0, and a v3 plant without `locale` is
  an English factory (`DEFAULT_LOCALE` is `en`), so the key stays absent and means `en` in v4 too.
- `migrate --check` keeps the levels of `pendingMigration` in `src/commands/migrate.ts`: an **error**
  for `schemaVersion` 1, and for a missing `locale` only on 1 and 2; a **warning**
  `pending-migration` for 2 and 3, so the CI of a project that only updates the engine stays green
  (SC-005). A v3 plant without `locale` gets only the warning. It says what would change.
- This changes one thing in today's code: `pendingOf` flags a missing `locale` on any version, so
  0.41.0 adds `locale: pt-BR` to a v3 plant without it, and `--check` reports it as an error. In
  this version that applies only to 1 and 2.
- It never touches the preset (R9).

## Exit and output

Unchanged: `--json` lists the changes with codes; the exit status is 0 when the plant is already at 4
or was migrated.

## `workcell plan`: the plant graph (issue #105)

- **Terminal:** after the changes, `plan` prints the plant graph in Mermaid
  ([research R15](../research.md#r15-how-the-graph-is-drawn)), for a plant of any version.
  `plan --check` does not print it.
- **`--json`:** `plan` and `plan --check` add `graph: { nodes, edges }`
  ([research R13](../research.md#r13-the-graph-nodes-and-edges)). `apply` does not.
- **File:** from `schemaVersion` 4, `apply` writes the graph to `docs/agents/factory-graph.md`, a
  generated file in the lockfile and in `plan --check`
  ([research R14](../research.md#r14-the-graph-file-docsagentsfactory-graphmd-from-schemaversion-4)).
- **`validate`:** on a plant on 4, the chain checks of
  [research R12](../research.md#r12-the-chain-validate-checks-issue-105), on every path of a line
  with routes ([R18](../research.md#r18-every-route-ends-in-its-final-product)).
- **Routes and loops (issue #106):** edges of kind `route` and `loop`, and the `ends` of each route,
  carry `route`, the value of the field that chooses them; in Mermaid a route is an arrow labelled
  with its name and a loop a dotted one; a loop that leaves before the delivery has `early: true` in the edge
  and `(early)` in the label (spec 009, R16)
  ([research R19](../research.md#r19-routes-and-loops-in-the-graph-and-the-generated-texts)).
