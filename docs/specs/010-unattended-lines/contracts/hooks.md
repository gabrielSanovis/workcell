# Contract: guards in a run without a person

What each guard does when the engine started the provider (`FACTORY_RUN` and `FACTORY_RUN_KIND` in the
environment). Without those variables nothing here applies: the contracts of
[005](../../005-board-local/contracts/hooks.md) and
[008](../../008-declarative-adapter/contracts/guards.md) hold as they are.

## What holds, what depends on a person

| Guard today | Depends on a person? | In a run |
|---|---|---|
| Closed by default: unknown tool, argument without a rule | no | the same |
| The machine can use the tool | no | the same |
| Inspection: verdict by the inspector's tool, batch equal to the approved one, `maxReturns` | no | the same; a halted station ends the run in `needs-person` |
| `record_batch` only with the inspected batch | no | the same |
| Issue text as data | no | the same, and the event's text too |
| Station started by `/factory-<station>` | yes: typed | the runner writes the station's state before the start; the prompt starts nothing, and the `Skill` tool cannot start another station |
| `ask` on an external write | yes | `deny` in a station run; a signed approval on the board in a push run |
| `ask` on an irreversible write | yes | `deny`, always: `hooks.run.needsSession` |
| Lines in the prompt (approve a write or a branch, refuse, close, resume) | yes: typed | ignored |
| `person` of `factory/local.yaml`, in the stamp | yes | not read; the approver's name from the signed approval |
| Halted station restarted by typing | yes | only a person, in a session |
| Limits: `enforce` turned off by a person | yes | always on; kept by the runner and by the provider |
| `mark_synced`, asked by the settings | yes | `deny` |
| A station of a line with a `scope` | — | runs only here; in a person's session the hook refuses to start it, since that session has no scope ([R15](../research.md#r15-the-scope-of-a-line-is-the-sandbox-of-its-runs)) |
| Session start: updates the clone, asks the name, warns | partly | checks the lockfile and writes the proof of the hooks; no update, no question |

## Decisions, `FACTORY_RUN_KIND=station`

| Class | Decision |
|---|---|
| `read` | pass |
| `local` | as in 008: `allow` when the machine can and the arguments pass |
| `external` | `deny`: `hooks.run.batchOnly` ("record the batch; it goes up after a person approves it") |
| `irreversible` | `deny`: `hooks.run.needsSession` |

## Decisions, `FACTORY_RUN_KIND=push`

"Match" is today's match of the call with an open write of the board, limited to the item and target of the
run's file.

| Case, `external` with `approval: board` | Decision |
|---|---|
| No match | `deny` |
| Match, no approval | `deny` |
| Match, the write's identity or text hashes, computed again by the hook, are not the signed ones | `deny` |
| Match, the hash of the approval's signed text is already in the ledger, whatever `used` says on the board | `deny` |
| Match, the ledger is missing or cannot be read, and some run already has a push | `deny`: `ledger-missing` |
| Match, approval without a signature, by someone not listed for the line, for another write, or that does not verify | `deny` |
| Match, valid signature, past `expiresAt` | `deny` |
| Match, valid, the issue changed at the source since the batch | `deny` |
| Match, valid, an argument still `unpinned`, or the mark of an item whose key is not in the ledger | `deny` |
| Match, valid, everything pinned | reserve, then `allow` + stamp |

| Other cases | Decision |
|---|---|
| `external` with `approval: ask`, any approval | `deny`: `hooks.run.needsSession` |
| `irreversible`, any approval | `deny`: `hooks.run.needsSession`; the approval is not spent |
| `local` | `deny`: a push run has no station. With part 13, `push_branch` is the one exception, in the next row |
| `push_branch` (part 13) | `allow` only for the run's item, with a signed approval of that branch **and commit**, over what the remote has now, valid, not expired and not in the ledger; reserve first. Otherwise `deny`. It gets no stamp, as in [009](../../009-repository-forge/contracts/repository-server.md#push_branch). A push that changes the CI's files follows this row too: the approval showed them ([R19](../research.md#r19-with-the-repository-target-of-76)) |
| `read` of the target, board's reads | pass |
| Shell, file tools, subagents | not given to the process; the hook's matcher does not change |

**Stamp:** `fábrica <f> · estação <s> · máquina <m> · aval de <approver> (board) · execução <run id>`. The new part
is only in a run. A run that receives a product adds `· sobre <product> <version>`, and one with a scope adds
`· escopo <hosts>`: `sobre release 1.4.2 · escopo staging.shop.example`. With more than three hosts, the first three and
`+N`; the run on the board has them all.

**Pinned transition:** the after-tool hook stores the answer of the adapter's `transitions` read for the
issue (id → status). The transition's id is pinned when that map leads to the status of the approved call. A map
older than the run does not count.

**Reserve:** before the `allow`, in the ledger first and then on the board as today. The after-tool hook adds to the ledger
the key that the target returned for a created item. A push that dies after it leaves the write open with its approval
spent, so no later run can repeat it.

## Invariants

- `ask` is never an answer in a run.
- With the variables, no decision is weaker than without them, with two exceptions, both in a push run:
  - **the pinned transition**: in a session the hook asks about its id; here it answers `allow`, because it checked the id
    against the target's own list, which the session's hook does not do;
  - **a push of the branch that changes the CI's files** (part 13): in a session it is `ask`
    ([009 FR-033](../../009-repository-forge/contracts/repository-server.md#files-of-the-ci)); here it is `allow`, because the signed approval
    of that commit, given over its diff, is already a person's confirmation.
- No tool of a station run can write the files that decide: the hooks, the manifest, the settings, the ledger and the
  repository's `.git` ([R7](../research.md#r7-a-shell-without-a-person-only-in-the-sandbox)).
- An error in the hook denies, as today; without the proof of the hooks, the runner ends the process.
- Text that came from an event or an issue is never compared with an approval line, a command or an approver.
