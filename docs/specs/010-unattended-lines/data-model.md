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

Everything is in the board's folder of spec 005 (`WORKCELL_DATA_DIR` changes its parent), with the same
atomic writes and locks:

```text
<factory>/
  board.json  keys.json  items/       spec 005
  serve.lock                          the process that owns the runs
  runs/<run id>.json                  one per run
  runs/<run id>/hooks-on              the proof of the hooks
  events/<sha256>.json                the raw event, kept 30 days
  dedupe.json  spend.json  schedule.json
  deliveries/<product>.jsonl          one line per delivery (#80)
  checkouts/<run id>/                 while a process runs
```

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
| `waiting` | `{ since, expiresAt, writes }` |
| `attempts` | of the current station |

```text
queued ─► running ─► waiting-approval ─► pushing ─► (next station) running ─► done
   ▲         │              │                │
   │         ├─► needs-person ◄──────────────┤   irreversible write, changed source, unknown result
   │         └─► failed                      │
   └── waiting-approval (production scope)   │
                            ├─► rejected  the person refused
                            └─► expired   nobody answered
```

`done`, `rejected`, `expired` and `failed` are final. `needs-person` ends when a person closes it on the
board, after acting in a session; the runner never leaves it alone. A batch with only `local` writes skips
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

An approval with no signature keeps working in a person's session, as today.

## Headless run

What the engine asks of `ProviderAdapter` ([R5](research.md#r5-the-provider-adapter-starts-the-run-and-the-hooks-prove-they-are-on)):

| `headlessRun` request | In factory terms |
|---|---|
| `dir`, `session`, `prompt` | checkout, a new id, the engine's fixed text |
| `model`, `effort`, `usd` | from the machine and the limits |
| `tools` | `station` (what the machine may do) or `push` |
| `servers` | the MCP servers of this run |
| `shell` | `none` \| `{ hosts, hidden }` |
| `env` | already filtered |

It returns `{ command, args, env, input }`, or a refusal when this computer cannot give what was asked
(a sandbox, a version). `headlessResult` returns `{ costUsd, denied[], error? }`.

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
