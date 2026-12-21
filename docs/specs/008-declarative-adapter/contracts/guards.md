# Contract: guards generated from the class

What the engine generates, and what the `PreToolUse` hook decides, for a tool of an external
target's MCP server. "Station" is the active station of the session; "board write" is a write of an
item on the board that matches the call ([005/contracts/hooks.md](../../005-board-local/contracts/hooks.md)).

## Generated

| Class | `permissions.allow` | `permissions.ask` | `permissions.deny` | `manifest.json` `writeTools[tool]` | station skill `allowed-tools` |
|---|---|---|---|---|---|
| `read` (in `reads.tools`) | yes | no | no | no | — |
| `read` (by `reads.pattern`) | no | no | no | no | — |
| `local` | no | no | no | yes, `class: local` | if the machine `can` |
| `external` | no | no | no | yes (no `class`: the default) | if the machine `can` |
| `irreversible` | no | yes | no | yes, `class: irreversible` | if the machine `can` |

`shellDenied` goes to `permissions.deny` for the adapter as a whole, whatever the classes.

## Hook decision

| Class | No station, no board write | Station, machine cannot | Station, machine can, inspection not approved | Station, approved, an argument fails its rule | Station, approved, arguments pass | Board write, approval unused and matching |
|---|---|---|---|---|---|---|
| `read` | pass | pass | pass | pass | pass | — |
| `local` | deny | deny | allow | allow (no batch rules) | allow | — |
| `external` | deny | deny | deny | deny | `ask` + stamp | `allow` + stamp, approval spent |
| `irreversible` | deny | deny | deny | deny | `ask` + stamp | `ask` + stamp, approval spent, named in the reason |

A tool of the server that is no operation and no read: deny, in every column (closed by default).

**`local` and the arguments:** a `local` operation carries no batch text, so the `content` rules do
not apply to it; the key rules (`issueKey`, `repoOwner`...) still do. #76 adds the item-branch rule.

**`irreversible` with a board approval:** the approval is spent (it allowed one call) and shown in the
reason; the person still confirms in the conversation. With no person name (`factory/local.yaml`), the
call is denied, as an external one is today.

**Stamp:** every `external` and `irreversible` call gets the stamp in `textField`, as today; an
operation without `textField` goes unstamped, and the batch's comment carries it.

## Invariants

- An `irreversible` operation never gets `allow` from the hook and is always in `permissions.ask`.
- No plant, preset, station or machine key changes a class or lowers an approval
  ([research R6](../research.md#r6-nothing-lowers-the-approval-of-an-irreversible-operation)).
- An error in the hook denies a tool of the target's server, whatever its class (today's rule).
