# Contract: `workcell run`, `workcell serve`, `workcell approver`, `doctor --serve`

## Commands

| Command | Does | Exit |
|---|---|---|
| `workcell run <line> [--item KEY] [--version V] [--json]` | one run, until it ends or waits; called again with a run of that item waiting, it goes on if there is an approval | 0 ended or waiting (the state is in the output), 1 `failed`, `expired`, `rejected` or `needs-person`, 2 usage, 3 external |
| `workcell run --close <run id>` | ends a run in `needs-person` as `closed`, with the approver's key ([R20](../research.md#r20-how-a-run-leaves-needs-person)) | 0; 2 when the run is not in that state |
| `workcell run --diff <run id>` | prints the whole diff of the branch that waits for approval (part 13, [R19](../research.md#r19-with-the-repository-target-of-76)); sends nothing | 0; 2 when no branch waits in that run |
| `workcell serve [--port N] [--json]` | the triggers and the queue, until stopped; `--json` logs one object per line | 0 stopped by a signal, 1 does not start |
| `workcell approver` | prints a new key pair: the public one for the plant, the private one for the variable; writes nothing | 0 |
| `workcell doctor --serve` | the checks of `doctor` and the ones below | as `doctor` |

- `run` on a line with `type` needs `--item`; on one that receives a product, `--version` is optional. `run` counts
  as the `manual` trigger, which the line must have.
- `run` has no person in the session either: it refuses a line with a machine that is not `unattended`
  (`station-needs-person`) or without limits, whatever its triggers. The same for a line that can do an external write
  with no `serve.approvers` (`approvers-required`): it would stop at an approval nobody can give.
- While `serve` holds the lock of the data folder, `run` answers `serve-already-running`.
- On a stop signal, `serve` takes no new event, gives the processes 30 seconds and ends them; the restart table
  does the rest.
- Logs carry ids, states, codes and costs. Never the text of an item, an event or a batch, nor a header.

## HTTP

| Route | Authentication | Answers |
|---|---|---|
| `POST /hooks/<origin>` | the origin's `auth` | 202 stored, filtered out or repeated (the body does not say which); 401; 404 unknown origin; 413; 415 not JSON; 429 queue full |
| `GET /health` | none | 200 with the engine's version, nothing about the lines |
| `/board/v1/*` (with `serve.url`) | request signed by an approver or reader | the board's store: read, list, update with the version read. With part 13, also the diff of a branch that waits, read only |

- Listening outside `127.0.0.1` needs `serve.url` with `https`; the TLS is the proxy's.
- A signed board request covers method, path, body hash, time and a one-time number; 5 minutes of tolerance.
- A reader's update is 403. An approver's update may add or remove approvals and refusals, close or resume a run, and record a
  session's batch; it never reaches the ledger; the server checks an approval's signature before it stores it.

## An event, step by step

1. Read up to 1 MiB; check the authentication over those bytes; then parse.
2. Apply the origin's filter. Out: log and 202.
3. Compute the deduplication key. If it is in `dedupe.json` or has an open run: count and 202.
4. Store, in this order: the raw event, under the key's hash; one run as `queued` for each line and watcher that
   listens to the origin and whose own filter passes; the key in `dedupe.json`; then 202. The key comes last, and a
   crash in the middle is completed by the restart table, so no event is lost or run twice.
5. The queue starts runs in order of arrival, within `concurrency`, `runsPerHour` and `usdPerDay`, which it reserves
   before the start. It skips a run whose item has a process, or whose `notBefore` has not come, and starts one push at a
   time ([R1](../research.md#r1-one-process-one-runner-two-commands), [R17](../research.md#r17-cost-and-time)).

## Restart

`serve` reads `runs/` when it starts. A process recorded with a `pid` that is still alive, with the same start
time, is ended first.

| State found | What happens |
|---|---|
| an event stored, its key not in `dedupe.json` | step 4 is completed: a run for each line that has none for that event, then the key |
| `queued` | stays in the queue |
| any, with a reserve in `spend.json` and no cost | the whole reserve counts as spent; then the row of its state |
| `running`, batch not recorded | the station starts again, once (`attempts`); the second time, `needs-person` |
| `running`, batch recorded and inspected | `waiting-approval`; the deadline counts from the batch |
| `waiting-approval` | keeps waiting, or `expired` if the deadline passed |
| `pushing`, no approval of the batch in the ledger | the push starts again |
| `pushing`, an approval in the ledger and its write not recorded as `pushed` | `needs-person`: "may have reached the target; check it there". Never sent again by itself |
| `pushing` the branch (part 13), its approval in the ledger and the remote not at that commit, or not known | `needs-person` |
| `pushing`, every write `pushed` | next station, or `done` |
| `needs-person` | keeps waiting, or `expired` if the deadline passed |
| final states | unchanged |

Schedules due while it was down are not run; the log lists them.

## `doctor`

On the machine that will run `serve`. "Error" stops `serve` too: it runs the same checks at its start.

| Check | Code | Level |
|---|---|---|
| The provider's program exists and its version serves headless runs with hooks | `provider-not-headless` | error |
| A probe run, with the cheapest model and no tools, leaves the proof of the hooks | `hooks-not-running` | error |
| There is a credential for the model that works without a login in a browser | `model-credential-missing` | error |
| Every `secretEnv`, `urlEnv`, `accountsEnv` and target key is set | `webhook-secret-unset`, `key-env-unset` | error |
| The sandbox runs, when some automatic machine has a shell | `sandbox-unavailable` | warn: those runs go without a shell |
| The sandbox runs, when some line has a scope | `scope-not-enforceable` | error |
| The project's settings have no hook, status line or credential helper besides the factory's | `foreign-command-in-run` | error |
| The folder of the checkouts is in no folder closed by the rules of a run, the fixed ones of `settings.json` included, and does not contain the data folder | `checkout-in-denied-folder` | error |
| The ledger can be read, when some run has a push | `ledger-missing` | error |
| The data folder accepts writes and locks; no other `serve` has it | `board-folder-not-writable`, `serve-already-running` | error |
| With `serve.url`, the data folder is not in a temporary or container layer | `data-folder-not-persistent` | warn |
| `serve.ref` can be fetched, and its generated files match the lockfile | `offline`, `generated-mismatch` | error |
| Who can merge to `serve.ref` can change approvers: a reminder, with the branch name | — | note |

The probe spends a little of the model's quota, so it runs in `doctor --serve` and at the start of `serve`, never in
the plain `doctor`. On a **person's** computer, the plain `doctor` gains two checks when the plant has
`serve`: `WORKCELL_APPROVER_KEY` matches the public key of that person (`approver-key-mismatch`, warn), and
`serve.url` answers a signed request (`serve-unreachable`, warn).
