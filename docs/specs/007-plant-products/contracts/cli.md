# Contract: CLI

Only `workcell migrate` changes. `validate`, `plan`, `apply`, `doctor` and the rest keep their
options; they accept `schemaVersion` 4 and report the new codes of
[research R11](../research.md#r11-new-diagnostic-codes).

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
- As today, when the plant has no `locale`, `migrate` adds `locale: pt-BR` (the only language before
  the key existed), whatever version it starts from.
- `migrate --check`, as `pendingMigration` in `src/commands/migrate.ts` does today: an **error** only
  for `schemaVersion` 1 and for a missing `locale`; a **warning** `pending-migration` for 2 and 3, so
  the CI of a project that only updates the engine stays green (SC-005). It says what would change.
- It never touches the preset (R9).

## Exit and output

Unchanged: `--json` lists the changes with codes; the exit status is 0 when the plant is already at 4
or was migrated.
