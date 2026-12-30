# Data model: lines that run without a session

What is added to the models of specs [005](../005-board-local/data-model.md),
[007](../007-plant-products/data-model.md) and [008](../008-declarative-adapter/data-model.md).

## Configuration

### Origin

| Field | Type | Notes |
|---|---|---|
| `trigger` | `manual` \| `event` | `schedule` stays refused ([R13](research.md#r13-event-origins-bring-a-product-not-an-issue)) |
| `target` | target name | only with `manual` |
| `adapter` | `webhook` | only with `event` |
| `auth` | `{ scheme, secretEnv, header?, prefix?, timestampHeader? }` | required with `event` |
| `delivers` | product | required with `event` |
| `filter` | path → values | optional |
| `dedupe` | `{ key, window }` | optional; `sha256` of the body, 24 h |
| `fields` | name → path | `summary` is required; `version` is used by watchers |

### Line

| Field | From | Type |
|---|---|---|
| `type` | preset | issue type; excludes `receives` |
| `receives` | preset | product, or `[]` for a line that starts from nothing |
| `stations`, `delivers`, `routes`, `loops` | preset | unchanged |
| `when` | plant | list of [triggers](#trigger); a line with `type` has `[manual]` by default |
| `approvers` | plant | names of `serve.approvers`, optional |
| `scope` | plant | `{ hosts, accountsEnv? }`, optional |

### Trigger

`manual` · `{ event: <origin> }` · `{ schedule: <cron>, timezone? }` · `{ delivered: <product> }`. A
[watcher](#watcher) is also a trigger of the line it names. Every trigger but `manual` is **automatic**.

### Watcher

`observes` (a product some line delivers), `signals.origin` (an event origin), `signals.filter` (optional,
on top of the origin's), `triggers` (a line that receives the origin's product).

### Machine

`unattended: true` (default `false`): its skill waits for no answer of a person. The preset's author
declares it, and the bench runs that machine with no `answers` in its cases.

### Serve

See [contracts/configuration.md](contracts/configuration.md#serve). From it only the approvers' public keys go
into the manifest, for the hook.

## On disk

Everything but the checkouts is in the board's folder of spec 005 (`WORKCELL_DATA_DIR` changes its parent), with the
same atomic writes and locks:

```text
<factory>/
  board.json  keys.json  items/       spec 005
  serve.lock                          the process that owns the runs
  runs/<run id>.json                  one per run
  runs/<run id>/hooks-on              the proof of the hooks
  events/<dedupe key hash>.json       the raw event, kept 30 days
  ledger.jsonl                        spent approvals and keys the target returned; append only
  dedupe.json  spend.json  schedule.json
  deliveries/<product>.jsonl          one line per delivery (#80)
```

```text
<user's cache folder>/workcell-checkouts/<factory>/<run id>/     while a process runs
```

The user's cache folder is the engine's of today: `%LOCALAPPDATA%` on Windows, `$XDG_CACHE_HOME` or `~/.cache` on the
others. The checkouts have a folder of their own because a run's tools are denied the whole data folder
([R7](research.md#r7-a-shell-without-a-person-only-in-the-sandbox)) and `workcell/**` next to it
([R2](research.md#r2-each-run-gets-a-fresh-checkout-of-one-trusted-ref)). `serve` and `run` do not start if the checkout
is inside a folder that a rule of the run closes, or the data folder is inside the checkouts':
`checkout-in-denied-folder`. Nothing in a checkout needs to survive a restart. The ledger
([R9](research.md#r9-an-approval-is-signed-by-the-approver)) is no part of the board's API nor of its tools.

A board without `runs/` is a board of today: the board's format does not change.

### Run

| Field | Notes |
|---|---|
| `id` | `<line>-<time>-<random>`, made by the engine |
| `line`, `item`, `station` | the current station |
| `trigger` | `{ kind, origin?, event?, watcher?, product?, version? }` |
| `state` | below |
| `reason` | code and text for `needs-person`, `failed`, `expired` |
| `commit` | the checkout of the last process |
| `processes[]` | `{ kind, session, pid, startedAt, endedAt, costUsd, end }` |
| `waiting` | `{ kind: batch \| person, since, expiresAt, writes?, branch?, held }`; `branch` is `{ name, from, commit }`, with part 13; `held` counts the events and schedules it held back |
| `attempts` | of the current station |
| `notBefore` | when a `queued` run may start: the reset of the plan's usage limit ([R17](research.md#r17-cost-and-time)) |

```text
queued ─► running ─► waiting-approval ─► pushing ─► (next station) running ─► done
   ▲         │              │                │
   │         ├─► needs-person ◄──────────────┤   irreversible write, changed source, unknown result
   │         └─► failed                      │
   └── the plan's usage limit ended          │
                            ├─► rejected  the person refused
                            └─► expired   nobody answered

needs-person ─► closed | (next station) running | done | expired
```

`done`, `rejected`, `expired`, `closed` and `failed` are final. A person closes or resumes a run in `needs-person`, and
without an answer it expires ([R20](research.md#r20-how-a-run-leaves-needs-person)). The runner never sends anything
from that state by itself. A batch with only `local` writes skips
the wait.

### Item from an event

An item of the board with `source: { name: <origin>, key: <dedupe key hash>, type: <product> }`, the
event's `fields` as its text and, from a watcher, `observed: { product, version, from: event | assumed |
unknown }`. Its id is `<origin>-<first 12 of the hash>`: nothing from the event is in a name.

### Approval

The approval of spec 005 (`by`, `at`, `hashes`, `used`) gains `expiresAt` and `signature`. The signed text, one
value per line, in this order:

```text
workcell-approval/1
<factory> <item> <target> <write id> <hashes, sorted> <by> <at> <expiresAt>
```

`write id` and `hashes` are what the hook computes again, never the stored values. The approval is spent when the
SHA-256 of this signed text, not of the signature, is in `ledger.jsonl`
([R9](research.md#r9-an-approval-is-signed-by-the-approver)); `used` on the board is only what the screen shows.

An approval with no signature keeps working in a person's session, as today.

### Approval of a branch

With part 13 ([R19](research.md#r19-with-the-repository-target-of-76)). It is in the run's file, and follows the rules above
for the signature, the ledger and the deadline:

```text
workcell-branch/1
<factory> <item> <target> <branch> <from> <commit> <by> <at> <expiresAt>
```

`from` is the commit where the diff that the person saw starts. The hook computes it again from the remote.

## Headless run

What the engine asks of `ProviderAdapter` ([R5](research.md#r5-the-provider-adapter-starts-the-run-and-the-hooks-prove-they-are-on)):

| `headlessRun` request | In factory terms |
|---|---|
| `dir`, `session`, `prompt` | checkout, a new id, the engine's fixed text |
| `model`, `effort`, `usd` | from the machine and the limits |
| `tools` | `station` (what the machine may do), `push`, or `bench` (a throwaway folder, with no server and no factory hook), which takes only `dir`, `prompt`, `model`, `effort`, `allow`, `deny` and `env` |
| `allow`, `deny` | the provider's permission rules of this run. The project's `allow` is not to be counted on: the provider ignores it in a folder nobody said is trusted, as a new checkout |
| `servers` | the names, in the checkout's configuration, of the MCP servers of this run |
| `shell` | `none` \| `{ hosts }` |
| `hidden`, `readOnly` | for the shell and the file tools: the data folder, and the guards' files ([R7](research.md#r7-a-shell-without-a-person-only-in-the-sandbox)) |
| `env` | already filtered |

It returns `{ command, args, env, input }`, or a refusal with a code when the checkout or this computer cannot give what
was asked (the factory's hooks over the tools they guard, a sandbox that the project's settings do not open); the version is `headlessGap`'s. `headlessResult` returns
`{ text, costUsd?, denied[], error?: { reason, detail } }`. `reason` is `budget`, `usage-limit`, `failed` or `unreadable`, and a
`costUsd` that is absent is not known, which is not zero ([R17](research.md#r17-cost-and-time)).

## Graph

New in `plan --json` (spec 007, R13), only when the plant uses them:

| Node `kind` | Fields | | Edge `kind` | From → to |
|---|---|---|---|---|
| `trigger` | `line`, `schedule` or `delivered` | | `wakes` | trigger → line |
| `watcher` | `name` | | `observes` | product → watcher |
| | | | `signals` | origin → watcher |
| | | | `triggers` | watcher → line |
| | | | `supplies` | product → line that receives it |

An event origin uses today's `origin` node (`trigger: event`) and `feeds`. A line with a scope shows a lock and
the number of hosts, never their names.
