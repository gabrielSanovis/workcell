# Data model: declarative adapter with operation classes

The engine's in-memory model of an adapter after reading its folder, and where today's
`TrackerAdapter` fields go. The plant and preset model of
[spec 007](../007-plant-products/data-model.md) does not change, except that `Target.type` now names
an adapter.

## Entities

### Adapter

| Field | Type | From | Today (`TrackerAdapter`) |
|---|---|---|---|
| `type` | string | `type` | `type` |
| `origin` | `builtin` \| `preset` | where the folder was found | (always built-in) |
| `kind` | `tracker` | `kind` | (implicit) |
| `displayName` | string | `displayName` | `displayName` |
| `place` | string | `place` | `place` (spec 007 R4) |
| `keyPattern` | regex | `keyPattern` | `keyPattern` |
| `server` | Server | `server` | `keyScheme`, `keyHeader`, `requiredKeys`, `mcpUrlProblem`, `otherServerPattern` |
| `shellDenied` | string[] | `shellDenied` | `shellDenied` |
| `text` | Text | `text` | `renderHtml`, `formatStamp`, `textFormat` |
| `operations` | op name → Operation | `operations` | `writeTool`, `buildCall` |
| `reads` | Reads | `reads` | `readTools`, `readToolPattern`, `getIssueTool`, `getTransitionsTool`, `listSubtasks`, `readIssue`, `askedKey`, `issueUpdatedField` |
| `createdKey` | CreatedKey | `createdKey` | `createdKey` |
| `messages` | key → locale → text | `messages` | strings in `src/i18n` (`generated.github.*`, the Jira transition note) |
| `doc` | locale → template, plus `rows` | `doc.<locale>.md`, `doc.rows` | `issueTrackerDoc` with `generated.<type>.issueTrackerDoc`, and the row format each adapter writes |

### Operation

| Field | Type | Notes |
|---|---|---|
| `name` | operation of the kind | `unknown-operation` otherwise |
| `tool` | string | tool of the adapter's MCP server, without `mcp__<server>__` |
| `class` | `read` \| `local` \| `external` \| `irreversible` | required (`operation-without-class`); not below the kind's floor |
| `approval` | `board` \| `ask` | default `board` for `external`, `ask` for `irreversible`; none for `read` and `local` |
| `textField` | string, optional | where the stamp goes, `a.b` for a field inside `a` (today's) |
| `jsonContainer` | boolean | the part of `textField` before the dot arrives as JSON text (today's) |
| `args` | argument → ArgRule | today's `ArgRule`, closed by default |
| `call` | template | the call's arguments ([contracts/adapter.md](contracts/adapter.md#call)) |
| `refuse` | Refusal[] | what the target cannot take in this call (today's `UnsupportedWrite`) |
| `converters` | field → converter | per-field override of `text.converter` |
| `note` | message key, optional | what the station completes in the call (today's `BuiltCall.note`) |

### Class

| Class | Order | Guard ([contracts/guards.md](contracts/guards.md)) |
|---|---|---|
| `read` | 0 | `permissions.allow`; the hook lets it through |
| `local` | 1 | the hook allows it if the active station's machine can do it |
| `external` | 2 | inspection, argument rules, stamp, approval (`ask`, or `allow` with a board approval) |
| `irreversible` | 3 | as `external`, never `allow`, plus `permissions.ask` |

### Kind

Engine code, not data ([research R3](research.md#r3-kinds-the-operation-vocabulary-stays-in-the-engine)).

| Kind | Operations (floor) | Read roles |
|---|---|---|
| `tracker` | `update_issue`, `create_issue`, `create_subtask`, `link_issues`, `transition_issue`, `add_comment` (all `external`) | `issue` (required), `transitions` (required), `listSubtasks` (required), `search` |
| `forge` | the ones of [spec 009](../009-repository-forge/data-model.md#kind-forge), which wins over what was reserved here: `open_pull_request`, `update_pull_request`, `submit_review`, `reply_review_comment`, `pull_request_comment` (`external`); `merge` (`irreversible`). `start_branch`, `commit` and `push_branch` (`local`) are the engine's, and no adapter maps them | `pullRequest`, `checks`, `reviews` (required), `statuses`, `threads`, `diff` |
| `release` (#77, reserved) | `deploy` (`irreversible`) | decided in #77 |

The floors of `release`, still reserved, are fixed by this spec; its other details are not.

### Reads

| Field | Today |
|---|---|
| `tools` | `readTools` (each one in `permissions.allow`) |
| `pattern` | `readToolPattern` (passes the hook, not in `permissions.allow`) |
| `issue` | `getIssueTool` + `readIssue` + `issueUpdatedField` |
| `transitions` | `getTransitionsTool` |
| `listSubtasks` | `listSubtasks` (`tool` + the `how` text as a message) |
| `askedKey` | `askedKey` |

Every tool in `reads` is class `read`.

## Rules `validate` checks

For every adapter a plant target uses (built-in ones are checked by the engine's tests and again at
load):

1. The file parses and has `adapterSchema: 1` (`adapter-schema`); `kind` is known (`unknown-kind`).
2. Every operation has a class (`operation-without-class`) that exists (`unknown-operation-class`)
   and is not below the kind's floor (`class-below-floor`).
3. An `irreversible` operation has `approval: ask` (`irreversible-needs-approval`); `approval` is
   `board` or `ask` (`unknown-approval`).
4. Operations sharing a tool agree on class, approval, `textField`, `jsonContainer` and `args`
   (`tool-class-conflict`).
5. No tool in `reads.tools`, nor a role tool (`reads.issue.tool`, `reads.transitions.tool`,
   `reads.listSubtasks.tool`), is an operation's tool (`read-tool-is-operation`); `reads.pattern`
   matches no operation's tool (`read-pattern-matches-operation`); every tool in `reads.tools` and
   every role tool matches `reads.pattern`, case ignored as in the hook (`read-tool-outside-pattern`).
   A preset adapter has no `reads.pattern` (`preset-read-pattern`): the engine writes it as the exact
   list of its reads, and `validate` and `plan` list them (warning `preset-reads`)
   ([research R7](research.md#r7-floors-are-the-engines-the-adapter-can-only-raise)).
6. Every argument rule, converter, extractor and template expression is one the engine has
   (`unknown-arg-rule`, `unknown-converter`, `unknown-extractor`, `unknown-expression`); every
   argument a `call` writes has a rule in `args` (`template-arg-without-rule`).
7. Every regular expression compiles, and `createdKey` patterns have exactly one group
   (`invalid-pattern`).
8. Every operation a station `writes`, or a machine `can`, is mapped by the adapter of every enabled
   external target (`unmapped-operation`).
9. A preset adapter does not take a built-in type (`adapter-shadows-builtin`); a target type is a
   known adapter (`unknown-tracker`, today's code, checked after the preset is loaded; see
   [contracts/adapter.md](contracts/adapter.md#load-order)).
10. The plant has no `targets.<name>.operations` (`plant-operations-reserved`).

## Where the generators and the hooks read

| Generated / reader | Reads | Before |
|---|---|---|
| `settings.json` `permissions.allow` | `reads.tools` | `adapter.readTools` |
| `settings.json` `permissions.ask` | operations with class `irreversible` | (none) |
| `settings.json` `permissions.deny` | `shellDenied` | `adapter.shellDenied` |
| `.mcp.json` | `server.keyScheme`, `server.keyHeader` | same fields |
| `manifest.json` `targets.<n>.writeTools` | operations except `read`, with `class` and `approval` when not the default | `adapter.writeTool()` for the six writes |
| `manifest.json` `targets.<n>.readToolPattern`, `getIssueTool`, `issueUpdatedField`, `stampFormat` | `reads`, `text.stamp` | same fields |
| `manifest.json` `stations.<id>.tools` | the machine's `can`, through `operations.<op>.tool` | same, through `writeTool()` |
| station skills, inspectors, `CLAUDE.md` | `displayName`, `text.format`, tool names | same fields |
| `docs/agents/issue-tracker.md` | `doc.<locale>.md` | `issueTrackerDoc()` |
| board `record_batch` | `operations.<op>.call`, `refuse`, `note`, `text.converter` | `buildCall()`, `renderHtml()` |
| `PreToolUse` hook | `writeTools[tool].class`, `approval`, `args` | `writeTools[tool].args` |
| board, recording a read or a creation (`src/board/result.ts`) | `reads.issue`, `reads.askedKey`, `createdKey` | `readIssue()`, `askedKey()`, `createdKey()` through `getAdapter()` |
| `.claude/factory/adapters/<type>.json` (new, only for a preset adapter) | the adapter's run-time part | (none: the board bundle had the code) |

The board server and the hooks run from bundles that cannot read the preset. Built-in adapters go
inside the bundles, as today's code does; a preset adapter is copied by `apply` as JSON next to the
manifest ([research R12](research.md#r12-the-run-time-copy-of-a-preset-adapter)), so a factory that
uses only built-ins gets no new file.
