# Contract: CLI

Only `workcell migrate` changes. `validate`, `plan`, `apply`, `doctor` and the rest keep their
options; they accept `schemaVersion` 4 and report the new codes of
[research R10](../research.md#r10-new-diagnostic-codes).

## `workcell migrate`

Takes `factory/factory.yaml` from `schemaVersion` 1, 2 or 3 to 4. It edits the YAML document, keeping
comments and the order of the keys that survive, as it does today from 1 to 3.

| From (v3) | To (v4) |
|---|---|
| `schemaVersion: 3` | `schemaVersion: 4` |
| `trackers:` | `targets:` (same position, same comments) |
| `trackers.<t>.source: true` (or the default) | `origins.<t>: { target: <t>, trigger: manual }`, right after `targets` |
| `trackers.<t>.states.<p>: "S"` | `products.<p>.lives.<t>: { status: "S" }` (the adapter's word: `status` for Jira, `label` for GitHub) |
| `trackers.<t>.statesByType.<type>.<p>: "S"` | `products.<p>.lives.<t>.byType.<type>: "S"` |
| `trackers.local.states.<p>: "C"` | `products.<p>.lives.local: { column: "C" }` |
| `trackers.<t>.source: false` on a disabled target | dropped (a disabled target is no origin) |

- `products` goes right after `origins`, in the order of the preset's products, so the plant reads
  targets → origins → products → stations.
- From 1 and 2 it first applies today's steps to 3 (`tracker` → `trackers`, `access.apimKeyEnv` →
  `keyEnv`), then the table above, in one run.
- `migrate --check` exits with an error while the plant is below 4, and says what would change.
- It never touches the preset (R9).

## Exit and output

Unchanged: `--json` lists the changes with codes; the exit status is 0 when the plant is already at 4
or was migrated.
