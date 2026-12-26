# Contract: guards generated from the class

What the engine generates, and what the `PreToolUse` hook decides, for a tool of an external
target's MCP server. "Station" is the active station of the session; "board write" is a write of an
item on the board that matches the call ([005/contracts/hooks.md](../../005-board-local/contracts/hooks.md)).

## Generated

| Class | `permissions.allow` | `permissions.ask` | `permissions.deny` | `manifest.json` `writeTools[tool]` | station skill `allowed-tools` |
|---|---|---|---|---|---|
| `read` (in `reads.tools`) | yes | no | no | no | — |
| `read` (by `reads.pattern`, built-in adapters only) | no | no | no | no | — |
| `local` | no | no | no | yes, `class: local` | if the machine `can` |
| `external` | no | no | no | yes (no `class`: the default) | if the machine `can` |
| `irreversible` | no | yes | no | yes, `class: irreversible` | if the machine `can` |

`shellDenied` goes to `permissions.deny` for the adapter as a whole, whatever the classes.

## Hook decision

The argument checks are split in two: the **content** rules (`content`, `contentList`, compared with
the approved batch) and the **other** rules (`issueKey`, `projectKey`, `issueNumber`, `repoOwner`,
`repoName`, `oneOf`, `json`, `free`) plus closed by default (an argument with no rule is refused,
`hooks.arg.unexpected`).

| Class | No station, no board write | Station, machine cannot | Station, machine can, an argument fails an other rule or has no rule | Station, machine can, inspection not approved | Station, approved, a content argument is not in the batch | Station, approved, every argument passes | Board write, approval unused and matching |
|---|---|---|---|---|---|---|---|
| `read` | pass | pass | pass (no rules) | pass | pass | pass | — |
| `local` | deny | deny | deny | allow (the other rules pass) | — (no content rules) | allow | — |
| `external` | deny | deny | deny | deny | deny | `ask` + stamp | `allow` + stamp, approval spent |
| `irreversible` | deny | deny | deny | deny | deny | `ask` + stamp | `ask` + stamp `aval de <person> (conversa)`, approval not reserved, named in the reason |

A tool of the server that is no operation and no read: deny, in every column (closed by default).

**`local` and the arguments:** a `local` operation carries no batch text and needs no inspection, so
the `content` rules do not apply to it (`validate` refuses a `content` or `contentList` rule on a
`local` operation: `content-rule-on-local`). Every other rule applies, and so does closed by default:
an argument with no rule, or one that fails its key rule (`issue_key: OTHER-1`), is denied, inspection
or not. The rules about the item, its commit and the active station are the engine's, in
[spec 009, contracts/guards.md](../../009-repository-forge/contracts/guards.md) (issue #165).

**`local` on a halted station:** a station that stopped because of inspection rejections (`halted`)
does nothing until the person starts it again, so its `local` operations are denied too
(`hooks.verdict.halted`), as in the "Station, machine cannot" column.

**`irreversible` with a board approval:** the hook does **not** reserve the board approval (today's
`reserve`, which spends it before the decision for an `external` write). It names it in the reason,
and the person confirms in the conversation. The stamp is the conversation's,
`aval de <person> (conversa)`, followed by `· aval do board de <by>`: the person who confirms the call
is the one who authorizes it. If the person refuses, the board approval stays unused and the write
stays to push; if the call goes up, `PostToolUse` records it as it records any write today. With no
person name (`factory/local.yaml`), the call is denied, as an external one is today. The board approval
is named only when it covers the whole call: with an argument the hook cannot check (`unpinned`, the
transition id), the reason lists it and the stamp is the conversation's alone.

**`external` with `approval: ask`:** the person confirms every call (FR-007), so it is decided as an
`irreversible` one: `ask` + stamp, and a board approval is named, never reserved.

**Stamp:** every `external` and `irreversible` call gets the stamp in `textField`, as today; an
operation without `textField` goes unstamped, and the batch's comment carries it.

## Invariants

- An `irreversible` operation never gets `allow` from the hook and is always in `permissions.ask`.
- No plant, preset, station or machine key changes a class or lowers an approval
  ([research R6](../research.md#r6-nothing-lowers-the-approval-of-an-irreversible-operation)).
- An error in the hook denies a tool of the target's server, whatever its class (today's rule).
