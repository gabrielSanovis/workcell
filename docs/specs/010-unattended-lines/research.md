# Research: lines that run without a session

Decisions for [spec.md](spec.md), numbered so the code can cite them (`010 R4`).

Sources: the official Claude Code documentation (`https://code.claude.com/docs/en/`, pages `headless`,
`hooks`, `cli-reference`, `permission-modes`, `permissions`, `settings`, `settings-reference`,
`sandboxing`, `sandbox-reference`, `sandbox-setup`, `env-vars`, `skills`, `statusline`), read on 2026-12-23. What the
documentation does not say is listed in [R16](#r16-what-the-documentation-does-not-say), with how the
design avoids depending on it.

## R1. One process, one runner, two commands

**Decision:** `workcell run <line>` runs one line once and exits when it ends or waits. `workcell serve`
is the same runner in a long-lived Node process, plus an HTTP listener, a clock and a queue on disk.
Local and cloud are the same command; the cloud one has a `serve.url`. One process per factory and data
folder, held by a lock. `concurrency` is 2 by default and limits the provider processes at the same time. A run that
waits for a person has no process, so it takes no place.

**What two at the same time need:**

| Shared thing | Rule |
|---|---|
| Working folder | each provider process has its own checkout (R2) |
| Item | one open process for each item. A run whose item is busy stays `queued`, and the queue takes the next one that can start. This covers the item's branch too, since a branch belongs to one item ([spec 009](../009-repository-forge/spec.md)) |
| Target | **one push run at a time** in the whole factory. Two items may write to the same issue (a parent, a link); the second push reads the issue again and stops in `needs-person` if the first one changed it (R10) |
| Repository | the runner fetches and makes or removes worktrees one at a time |
| Board and ledger | the lock of each file, as today (spec 005): a write waits up to 2 seconds for it, and a hook that does not get it denies |
| Queue, spending, schedule, deduplication | written only by the runner, which is one process |
| Limits of the hour and the day | counted together for all lines, and **reserved before** the process starts (R17) |

Two stations share the computer's processor, memory, temporary folder and ports. Tests that open a fixed port may
collide: for those projects, `concurrency: 1`.

**Why:** #80 asks for a line that a CI schedule can start before `serve` exists, and a single-shot
command is also how the runner gets tested. Most of the difficulty is in the states of a run, not in
the server.

**`run` in a CI:** the board must outlive the job, or nobody can approve. With `CI=true` and a local
board, `run` warns with `ephemeral-board`; the way out is a remote board (R11) or a persistent folder.

**Rejected:**

- An external queue or database: out of scope of #72, and one more thing to install (Principle VI).
- Running the lines inside the board's MCP server: it lives as long as a person's session.
- Only a CI schedule: it covers cron, not webhooks nor the wait for an approval.

## R2. Each run gets a fresh checkout of one trusted ref

**Decision:** before each provider process, the runner fetches `serve.ref` and makes a detached git
worktree at that commit, in a folder of its own, `workcell-checkouts`, in the user's cache folder. It must be **outside
every folder that a deny rule closes**, since a deny rule of the provider wins over any narrower allow: the data folder
(R7), and also the folders that the generated `settings.json` closes today, `~/AppData/Local/workcell/**` and
`~/.local/share/workcell/**`. On Windows the cache and the data have the same parent, `%LOCALAPPDATA%\workcell`, so a
folder inside it would not do. It is removed after the process ends. The run records the
commit. The generated files must match the lockfile there (`generated-mismatch` otherwise, as at session
start). A station that works on an item branch (#76) would leave that ref, so it is
not in the first cut ([R19](#r19-with-the-repository-target-of-76)).

**Why:** the provider's headless mode shows no trust dialog and connects the servers of `.mcp.json`
without asking. Whoever controls the checkout controls the hooks. A pull request's branch could bring a
`hooks.mjs` that allows everything. And a person's working tree may have half-done work.

**Why a new one for the push:** a station run can edit files, so what it leaves behind is not trusted. The push run
starts from a clean one. During the station run itself, R7 protects the guards' files.

**Rejected:** narrowing today's rules to `workcell/boards/**`. They also close the cache of skill packs and presets,
which a station has no reason to edit.

**Rejected:** one permanent clone, cleaned between runs. A missed file is a leak between items, and two
runs could not work at the same time.

## R3. A run is a state on disk, not a session that waits

**Decision:** the run is a JSON file next to the board ([data-model.md](data-model.md#run)). After a
station records its batch, the provider process ends. Every open state has an end: a deadline, or its turn in the
queue ([R20](#r20-how-a-run-leaves-needs-person)). The wait costs nothing and survives a restart, a
new engine and a new provider version. The next process starts from the board, never from the old
conversation.

**Why:** a wait can take days. The board already keeps the batch, the converted text and the ready call
(spec 005), and a write from the board already goes up without its station's session.

**Rejected:**

- **The provider's `defer` decision**, which ends the turn and lets the session be resumed with the
  same call. It allows only one pending call per response, a batch has several; it ties the
  approval to a conversation that the provider keeps for 30 days by default; and it exists in one provider.
- **`--permission-prompt-tool`**, an MCP tool that answers permission prompts. The process would stay
  open for the whole wait, and a restart would lose it.
- **Resuming the station's session after the approval.** The model could change the text, which the hook
  would refuse; there is nothing left for that conversation to decide.

## R4. Two kinds of run: the station and the push

**Decision:**

| | Station run | Push run |
|---|---|---|
| Does | the station's work, the inspection, `record_batch` | sends the approved writes of one item to one target |
| Prompt | fixed text with the station and the item's id | fixed text with the item's id and the target |
| External and irreversible writes | denied, always | only a call that matches an approved write on the board; irreversible denied |
| Tools | the machine's, the board, the target's reads | the target's tools, the board's reads; no shell, no file tools, no subagent |
| Event or issue text | yes, as data | the approved call, and the issue read again to see whether it changed ([R10](#r10-the-board-is-the-first-approval-channel)). It is still hostile text, and all this run can do with it is send an approved call, unchanged |
| Repeats after an interruption | yes, once | never by itself |

The push of an item's branch (spec 009) also goes in a push run, with an approval of its own, once part 13 exists
([R19](#r19-with-the-repository-target-of-76)).

Between them, the runner, which is code, checks the approvals and decides the next station. A `route`
(spec 007, R16) is read by the runner from the approved batch.

**Why:** the run that works on hostile text cannot write outside, and the run that writes outside can only
repeat what was approved. This also makes the hook simpler: in a station run there is no case that ends
in an external `allow`.

**Why an agent pushes, and not the engine:** Principle I and spec 005 (FR-021): the write goes through the
agent's MCP server, where the hook checks and stamps it. A client of the target inside the engine would
be a second path around the hook. It would be cheaper, so it is worth its own issue if the cost of the
push shows up in practice.

**Rejected:** one run that writes when the approval is already there. It mixes the two columns above.

## R5. The provider adapter starts the run, and the hooks prove they are on

**Decision:** `ProviderAdapter` gains three members, in factory terms
([data-model.md](data-model.md#headless-run)): `headlessRun(request)` returns the program, the arguments,
the environment and the input; `headlessResult(output)` returns the cost, the end and the error;
`headlessGap(version)` says why an installed version does not serve. `src/serve/` never names a flag. The
arguments that `bench` builds today move there in the same part.

For Claude Code: `-p`, `--output-format json`, `--session-id`, `--model`, `--effort`,
`--max-budget-usd`, `--permission-mode dontAsk`, `--setting-sources project`, `--settings` for what
belongs to one run, `--strict-mcp-config` with only the servers of that run, and never `--bare`, which
skips the hooks.

**The proof:** the run's session-start hook writes a mark in the run's folder. If the first tool result
or 60 seconds pass without it, the runner ends the process: `hooks-not-running`. Even before that,
nothing gets out: under `dontAsk` a write tool that is in no allow list is denied by the provider, and
no generated file puts one there.

**Why:** the documentation says `--bare` will become the default of `-p` in a future release. An update
of the provider would then turn off every guard of the factory without an error.

**Rejected:** `bypassPermissions`. It is the usual way to run headless, and it removes the layer that
still holds when the hook does not run.

**Rejected:** the provider's SDK as a library. It adds a dependency to the engine, and the fake program
used by the tests today already covers the command line.

## R6. Without a person, `ask` becomes `deny`, and the prompt is not a person

**Decision:** the runner starts the provider with `FACTORY_RUN=<run id>` and `FACTORY_RUN_KIND=station|push`.
With them the hooks follow [contracts/hooks.md](contracts/hooks.md): `ask` becomes `deny` with a reason
the run records; the user-prompt hook does nothing; the station comes from the run's file, written by the
runner before the start; the stamp's person is the approver, never `factory/local.yaml`.

**Why the variables are safe:** they only take permissions away. Without them, the hook answers `ask`,
and the headless provider denies it. The agent cannot change the environment of the hook, which is the
provider's child, not the agent's shell's.

**Why the prompt lines are off:** today `Aprovo subir ...` at the start of **any line** of a prompt is an
approval, because only a person writes prompts. In a headless run the engine writes them. FR-007 keeps the
event's text out of the prompt, and this decision makes a mistake there harmless.

**The pinned transition:** the id of a tracker transition is known only by the target, so the hook lists it
as `unpinned` and asks (spec 005, R5). Without a person that would block almost every station. In a
push run, the after-tool hook stores what the adapter's `transitions` read returned for that issue, and
the before-tool hook accepts the id only if it leads to the approved status. No match: denied.

**Rejected:** treating a board approval as covering an `unpinned` argument. The approver saw a status, not
an id; the id could lead elsewhere.

## R7. A shell without a person only in the sandbox

**Decision:** in a station run, shell tools exist only inside the provider's sandbox: turned on, refusing to
start when unavailable, without retries outside it, with no network beyond the line's scope, and unable
to read or write the data folder. Where the sandbox does not run (native Windows), the run has no shell. The
file tools, which the sandbox does not cover, reach only the checkout: under `dontAsk`, a path outside the
working folder that no rule allows is denied, and deny rules name the data folder again. The environment has only the
model's credential and the key variables of the servers of that run (as `benchEnv` does), never a
webhook secret.

**The guards' own files.** The hooks, the manifest and the settings are files of the checkout, and the hooks run
**outside** the sandbox. By default the sandbox lets a command write in the working folder, so a station with a shell
could replace `hooks.mjs` with one that answers `allow`. So in every station run these paths are closed for writing,
in the sandbox (`denyWrite`) and by deny rules for the file tools:

- `.claude/`, `.mcp.json` and `factory/` of the checkout;
- the checkout's `.git` file and the **main repository's `.git` folder**, where a linked worktree keeps its data. A
  command could leave there something that runs at the runner's next `git`. The provider's documentation recommends
  this block for worktrees. A `git commit` from the shell fails; commits go through `factory-repo` (R19).

The provider protects some of these by itself. The design does not count on it: for the shell, its documentation
gives examples, not a full list, and does not name `hooks.mjs`.

**Commands that are not the factory's.** The project's settings may have their own hooks, status line or credential
helper. They too run outside the sandbox, and may call a script that the station can edit. The engine cannot tell
which files they use, so a run does not start with them: `foreign-command-in-run`. Moving them out of the project's
settings, or keeping that line for sessions, is the project's choice.

**Settings that open the sandbox.** The lists of every settings file add up, so the run cannot undo a project's
`excludedCommands`, which takes a command out of the sandbox, nor an extra host or folder. With a shell, the adapter starts
only when the project's `sandbox` has nothing but keys that close it, and no permission rule that the provider adds to the sandbox
(`WebFetch(domain:...)`, an `Edit` outside the folder): `sandbox-widened`. A key it does not know counts as one that opens.
`scope-widened-by-settings` (R15) stays, as the check of the configuration that says it before a run.

**Rejected for now:** running the hooks from a copy outside the checkout already in part 5. It needs a second way to
load the settings, and it is not enough alone: the `.git` folder and the project's own commands stay open. Part 13
does it, because there the files change with the branch.

**Why:** the guide accepts today that a shell command built with care can pass the text rules that
protect the board, because a person is in the session. Here the text comes from outside and nobody
watches.

**Limit:** the sandbox covers shell commands and their children, not MCP servers nor hooks. Those are the
factory's own, and closed by default.

## R8. Webhooks: authenticated, filtered by data, stored before the answer

**Decision:** `POST /hooks/<origin>`. In order: size limit (1 MiB), authentication over the raw body,
JSON parse, filter, deduplication, store, 202. Two forms of `auth`: `hmac-sha256` (header, optional
prefix, optional timestamp header with a tolerance of 5 minutes) and `bearer`, for tools that cannot sign.
Comparisons take constant time. The secret is an environment variable named in the plant. There is no
unauthenticated mode, not even on `127.0.0.1`. The answer to a refusal says nothing about the reason; the
log does.

- **Filter:** path → list of accepted values. Every path must match one of its values; a missing path does
  not match. No expressions.
- **Deduplication:** `dedupe.key` is a header or a path, `sha256` of the body by default, within
  `dedupe.window` (24 h). While a run for that key is open, a repeated event only adds to its count,
  whatever the window. Every open run ends (R3), so it cannot silence an alert forever.
- **Content as data:** `fields` maps the few paths the item needs to names. They become the item's
  text, cut at 4,000 characters each. The rest stays in the event's file, which the agent does not read.

**Why no expression language:** the same reason as spec 008, R8: a closed set can be checked and tested.

**Rejected:** polling the tools' APIs. It needs a client and a credential for each tool. A tool without
webhooks can be read by a scheduled line, through its MCP server.

## R9. An approval is signed by the approver

**Decision:** `serve.approvers.<name>.publicKey` is an Ed25519 public key, in the plant. The person's
computer has the private key in an environment variable (`WORKCELL_APPROVER_KEY`); `workcell approver`
prints a new pair once and writes no file. When the person sends the approval line in the chat, today's
hook records the approval and, if the plant has approvers, signs it. In a push run the hook verifies the
signature with the manifest's public keys before it spends the approval.

The signature covers: factory, item, target, the write's identity, its text hashes, the person, the time and
the deadline. The write's identity (`withIds`, spec 005) is a hash that covers the call's arguments.

**What a signature alone does not stop**, and what does, in the hook of the push run:

- **A changed call.** The identity is stored next to the call, so a changed call could keep the old identity. The hook
  computes the identity and the text hashes again, from the stored write that the call matches, and compares them
  with the signed ones. It never trusts the stored value.
- **A changed key.** A call may carry the mark of an item that gets its key in the same batch, and today the hook
  takes that key from the board. In a push run it takes it only from the ledger below, where the after-tool hook
  writes what the target answered.
- **A repeated call.** `approval.used` is in the board's file and is not signed, so setting it back to `false` would
  send the same write again until the deadline. The spent approvals are in a **ledger**, `ledger.jsonl`, which only
  the hooks of a push run and the runner write. An entry has the SHA-256 of the **signed text**, the run and the time,
  and is on disk before the `allow`. An approval whose signed text is there is spent, whatever the board says. The hash
  is not of the signature: the same signature can be written in base64 in more than one way, and the board's file holds
  it as text, so a rewritten one would still verify and look new. The signed text is what the hook builds itself, byte
  by byte, to verify the signature, so any other text fails the check.

The ledger is in the data folder, which the tools of a run do not reach, and is not part of the board's API, so a
remote board cannot change it. If it is missing or cannot be read while some run already has a push, every push
is denied: `ledger-missing`. To send again on purpose, the person approves again: a new time, so a new signed text.

**Why:** the name in `factory/local.yaml` is free text, enough while the person is in front of the
computer. For `serve` it is the only thing between hostile text and an external write. With a signature,
whoever writes in the board's files can delete an approval, but not make one, change one or use one twice. And
the server holds no secret that approves.

**Who may approve:** the names in `serve.approvers`; `lines.<name>.approvers` may narrow the list. Adding
one is a pull request to `serve.ref`. One person is enough: with a single maintainer, two would stop the
factory.

**With a local `serve`** the private key and the agent are on the same computer. The run's environment does not
have the key and its tools do not leave the checkout (R7), but a separate system user for `serve` is better, and
the guide will say so.

**Accepted risk:** on the approver's own computer, a shell of their interactive session could read the
variable and sign, and with a local `serve` it could also edit the ledger. The first is today's accepted risk of the
board approval; the separate system user closes the second.

**Rejected:** a shared token kept by the server (the server, and whoever reads its environment, could
approve); the login of a forge or of a company directory (a dependency and a browser flow, for a list that
is small; it can come later as another kind of approver).

## R10. The board is the first approval channel

**Decision:** the first cut has one channel, the board, with the lines and the hook that exist today. The
person gains a line to refuse (`Recuso subir <item> para <target>`), which ends the run as `rejected`, and two for a
run that needs a person ([R20](#r20-how-a-run-leaves-needs-person)). The tracker comes later as an optional part, with these rules: the comment is read from an
authenticated webhook, by code; its text is exactly `workcell approve <code>`, with a code made of the
write's identity; the author is mapped to an approver in the plant; the account the factory writes
with can never approve; and it never serves a `restricted` product.

**Why:** an approval by comment is as strong as the tracker's account, and in a project with one
maintainer the factory often writes with that same account: the agent's own comment would come from an
"approver". The board channel has no such case.

**Expiry:** 72 h by default (Q6a). At the deadline the run ends as `expired`; its writes stay on the board as a
record, but only a person in a session can send them. To go on, the line runs again and its text is new.
There is no reminder that turns into consent and no default answer.

**What one approval covers:** the writes that have a ready call. A write that waits for the key of an item from
another batch has no call yet (spec 005), so it waits for its own approval later. Writes go up in the batch's
order, and the board fills in the keys created on the way, as today.

**Between approval and push:** the runner pushes as soon as it sees a valid approval for **every** external
write of the batch and, with part 13, of the branch. The push run reads the issue again first; if it changed at the source, the hook denies
and the run is `needs-person`. Today the same case is a note in the question a person sees.

## R11. In the cloud, the board lives with `serve`

**Decision:** the board of a factory with `serve.url` is the folder of that `serve`, on a persistent volume
(`WORKCELL_DATA_DIR`). It is the only copy. A person's board server and hooks use it through the API of
`serve`, over HTTPS, with requests signed by the same approver key. `serve.readers` lists who can read and
not approve. The API is the store's interface (read, list, update under a lock), so the board's screen,
batch and commands do not change. If it does not answer: `board-unavailable`, and nothing is written.

**Why:** the board is where the wait lives. With two copies, an approval could count on one for a text that
changed on the other.

**Rejected:**

- **In the repository:** it would put issue text and restricted findings in git history, and each step would be
  a commit.
- **In the tracker:** products that live nowhere else would have to be published to be approved.
- **Local boards that sync:** two writers for one approval.
- **A managed database:** possible later behind the same store interface; today one process writes.

**When `serve` is local** nothing changes: same folder, same computer, no API.

## R12. A notice with no content

**Decision:** `serve.notify: { urlEnv }`, optional. When a run starts to wait, or needs a person, `serve`
posts a fixed text in the factory's language with the factory, line, station, item id and deadline. No
text of the item, of the batch or of the event. The address is a secret in many tools, so the plant
names a variable.

**Why:** a wait that expires because nobody knew is a line that does not work.

**Why it needs no approval:** the text is the engine's, the address was approved in the pull request that
declared it, and no agent touches either.

**Rejected:** a comment on the issue. It is an external write by the factory, without approval.

## R13. Event origins bring a product, not an issue

**Decision:** an event origin has `delivers: <product>`, and a line that starts from it `receives` that
product. The preset owns `receives` (products are its words); the plant owns `when` (times, origins and
hosts are the project's). So `lines.<name>.when` and `lines.<name>.origin` stay refused **in the
preset**, now with a message that points to the plant; `origin` is not needed anywhere: a line with
`type` takes the one manual origin, and `when: [{ event: <origin> }]` names the others.

A line has either `type` or `receives`. `receives: []` is a line that starts from nothing, by schedule.

**There is no schedule origin.** A schedule brings no raw material. `origins.<name>.trigger: schedule`,
reserved by spec 007, stays refused and its message points to `when`.

**`single-origin`** becomes: exactly one `manual` origin, on the external target, and any number of event
origins.

**Why the versions do not change:** spec 007 reserved these keys in `schemaVersion` 4 and `presetSchema` 2
and refuses them, so no valid file changes meaning, and an older engine refuses a plant that uses them
instead of ignoring it. The preset says which engine it needs in `motor`.

**Reserved:** an event origin with a `target`, whose event is an issue of the tracker. It is useful for
`triage` in #88, but it needs the adapter to say how to read a webhook of its tool.

## R14. Watchers and links between lines

**Decision:** a watcher is `{ observes, signals: { origin, filter }, triggers }`. It adds to `when: event`
the product it observes: the item records product and version, from the origin's `version` field or,
without one, the last delivery (marked as assumed). A version the factory never delivered is marked
`unknown`; the line still runs.

A line that receives another line's product takes the **last delivery**, or `--version` in
`workcell run`. A delivery is logged when the last push of a line ends, never at the approval.

**Cycles:** `delivered` triggers that come back to the same line are `trigger-cycle`. A cycle through a
watcher is allowed: product → signal → fix → product is what #79 asks for. `runsPerHour` and the
approval in the middle bound it.

**Products that live only on the board:** spec 007 (R5) refused a delivered product with no place. A station
now may deliver one with `lives: { local: ... }` alone if it declares `writes: [record_product]`, a write of
class `local` that goes to the board and to no target. It is inspected like any batch and waits for nobody.

**`visibility: restricted`** on a product: its text goes to no log, notice or tracker approval, and a write
to an external target needs `restricted: true` on that place, so that a public issue is a declared choice.

## R15. The scope of a line is the sandbox of its runs

**Decision:** `lines.<name>.scope.hosts` becomes the sandbox's allowed domains, in the settings of that run
only. The web tools are off, and the only MCP servers are the board and the target. Hosts are exact names;
addresses, `localhost` and any star are `scope-too-wide`.
A line with a scope runs only through the runner: the hook refuses its stations in a person's session, where
that sandbox does not exist.

**The lists add up.** The provider merges the lists of its settings files, and its web-fetch allow rules
feed the same list. So a scope is only real if the project's settings add no host: otherwise
`scope-widened-by-settings`. The user's own settings do not load (`--setting-sources project`).

**Where it cannot be imposed** (native Windows, no sandbox installed): `scope-not-enforceable`, at the start of
the run and in `doctor`. Never a warning.

**The stamp** says what was tested and where, as #80 asks: the product with its version, and the scope's hosts
([contracts/hooks.md](contracts/hooks.md#decisions-factory_run_kindpush)).

**A change of #80's criterion.** #80 asks for a test that shows a host out of the scope being refused. The automated
tests cannot show it: they run without the real provider (Principle VII), and the refusal is the sandbox's. So the
criterion becomes two: a test that the settings of the run list exactly the scope's hosts, and a manual check of the
refusal by the real sandbox on Linux, recorded in the pull request of part 11 with the provider's version (SC-010).

**No production, for now** (Q7). The scope takes only hosts that are not production. The engine cannot find that out:
**the plant declares it**. To list a host in `scope.hosts` is to say that it is a test environment, in a file that
changes only by a reviewed pull request. That is also why a star is refused: `*.shop.example` would bring
`www.shop.example` along without anyone writing it. `production: true` on a host is reserved, and refused with
`production-scope`. #80 proposed production with an approval, so this is a change of that proposal, left as a later
step ([spec.md](spec.md#out-of-scope)).

**What this does not guarantee:** that the declaration is true; that a staging host does not use the production's
database, accounts or queues; that its name will not point to another place tomorrow; or that it does not forward to a
production service. The guide says to check these before listing a host.

**Limits to write in the guide:** the sandbox decides by name, so an allowed host that forwards to another
service is inside the scope. Test accounts are variables named in `scope.accountsEnv`; the engine cannot tell
that an account is not a real one.

**Rejected:** the hook reading shell commands for host names. It is text matching; spec 005 already
calls that a defense, not a boundary.

## R16. What the documentation does not say

| Not documented | How the design does without it | To confirm in |
|---|---|---|
| Whether the user-prompt hook runs with `-p` | it does (seen, below); the runner writes the station's state, and the hook does nothing in a run (R6) | seen |
| Whether the status line runs with `-p` (it records today's cost) | the cost comes from `--max-budget-usd` and the result | part 1 |
| Whether the sandbox lists merge like the others | assumed so, and refused (`scope-widened-by-settings`) | part 11 |
| The result's `subtype` when the budget ends | documented by 2026-12-30: `error_max_budget_usd`; any end without a batch is `needs-person` | the script below |
| How the final result of `-p` says that the plan's usage limit ended, and when it resets | the adapter reads the documented messages and the status 429 (`api_error_status`), since the result has no category; it gives no reset time, so a new try in one hour (R17) | the script below |
| Whether a hook's `deny` holds in every mode | the runner uses one mode only, and the write tools are in no allow list. Seen under `dontAsk`: the hook's `deny` wins over an allow rule | seen |

**Documented, and still checked in part 1**, because the push run and R7 stand on them (page `permission-modes`):

- under `dontAsk`, most calls that a before-tool hook approves run. One of the listed exceptions matters here: an MCP
  tool that its server marks as needing the person's interaction is always denied. A target with such a write tool
  cannot be used without a person;
- under `dontAsk`, every call that would ask is denied, which includes a file tool writing outside the working folder;
  writes to protected paths (`.claude`, `.git`, `.mcp.json`) are denied even with an allow rule.

A short script, outside the test suite, checks these and the rows of part 1 against the installed provider, and
records the version it ran on. It calls a real model, so it did not come with the adapter: it is still to be written and run,
and part 5 does not start before it.

**Seen on 2026-12-30**, on Windows, with Claude Code 2.1.332, the arguments of the adapter and a fake API on the same computer, which
costs nothing: `--mcp-config` fills in `${VAR}` in a header; the session-start, prompt and before-tool hooks run with `-p`; under
`dontAsk` a hook's `allow` lets a write of an MCP server run, and without it the write is denied; the closed paths are closed
for the file tools, also by another case, a relative path or a junction; a project's `allow` is ignored in a folder that is not
trusted; the end of the budget is `error_max_budget_usd`, with exit code 1. Not seen: the sandbox, the status line and the
plan's usage limit.

## R17. Cost and time

**Decision:** three levels.

- **Per provider process:** the station's `minutesPerRun` and `usdPerRun` that exist today, now required for
  a station of an automatic line. The runner's clock ends the process and its children; the budget option of
  the provider, which counts subagents, ends the spending. A push run has 10 minutes and US$ 1.
- **Per run:** at most one new try of an interrupted station and the inspection's `maxReturns`.
- **Per `serve`:** `usdPerDay`, `runsPerHour`, `maxPending` and `concurrency`, with the defaults of
  [contracts/configuration.md](contracts/configuration.md#serve). The day is that of `serve.timezone`.

**Reserved before the start.** The runner writes the station's whole `usdPerRun` in `spend.json` before it starts the
process, and changes it to the real cost at the end. A station starts only if what was spent today, plus what is
reserved, plus its own limit fits the day; so two stations never pass the limit together. If the runner stops in the
middle and the cost is not known, the whole reserve counts as spent. The start counts for `runsPerHour` at the same
moment. A push run counts in the day's spending, but the day's limit does not hold it: a person already approved it,
and waiting for the next day could let the approval expire.

**The number is an estimate, not a bill.** The provider computes it on the computer, from the tokens and the list price.
On a monthly plan nothing is charged by it: it is a brake against a line that got out of control. It can go a little
over, because the provider checks it between calls.

**`usdPerDay` has a default** (Q6c), US$ 10, so a project on a monthly plan does not have to guess a number. With
`usdPerRun: 5`, the value of the guide, the day holds two runs at their limit, which is what `concurrency: 2` needs:

| Spent today | Reserved | A station of US$ 5 wants to start | |
|---|---|---|---|
| 0 | 0 | 0 + 0 + 5 ≤ 10 | starts |
| 0 | 5 | 0 + 5 + 5 ≤ 10 | starts: two at the same time |
| 2 (each one cost 1) | 0 | 2 + 0 + 5 ≤ 10 | starts |
| 2 | 5 | 2 + 5 + 5 > 10 | waits for the other one to end, not for the next day |
| 6 | 0 | 6 + 0 + 5 > 10 | waits for the next day |

So two run together only while nothing was spent, and the last part of the day's limit, smaller than one `usdPerRun`, is
not used by stations. A project that wants more raises `usdPerDay`, or lowers the `usdPerRun` of its stations.
A station whose `usdPerRun` is greater than `usdPerDay` would wait forever: `budget-never-fits`.

**When the usage limit of the plan itself ends** in the middle of a run (the session's or the week's), the provider
refuses every request until a reset time, and the process ends with an error. This is not a failure of the line:

- a **station** goes back to `queued` with `notBefore` set to the reset time, or to one hour later if it is not known.
  It starts again from the beginning in a new checkout, and this does not count as an attempt. What it spent counts;
- a **push** follows the restart table: what was already sent is not sent again, and a write whose result is not known
  goes to `needs-person`;
- the **whole queue** waits until the same time, since every process would get the same refusal. Events are still
  stored, and the approvals' deadlines still run. `serve` sends the notice of R12 once.

The plan's allowance is the same one that the person uses in their own sessions, so a busy night of `serve` may leave
less for the morning. And if the person turned on the paid extra usage of the plan, the provider goes on past the
limit and **charges** for it; the guide says so. The runner never turns on the provider's option of waiting inside the
process, because it would hold a place and the station's clock.

**Why today's hook limits are not enough:** the cost comes from the status line, which may not run here, and
a hook only acts at the next tool call, so a process that hangs is never stopped.

**Rejected:** no limit for the day. On a monthly plan a burst of events costs no money, but it uses up the allowance.

## R18. New diagnostic codes

In `validate`: `webhook-without-auth`, `unknown-origin`, `unknown-line`, `unused-origin`,
`invalid-trigger`, `invalid-schedule`, `line-without-trigger`, `duplicate-trigger`, `trigger-cycle`,
`station-needs-person`, `unattended-without-limits`, `budget-never-fits`, `irreversible-unattended` (warning),
`approvers-required`, `unknown-approver`, `invalid-approver-key`, `unknown-watched-product`,
`scope-too-wide`, `production-scope`, `scope-widened-by-settings`, `restricted-place`.

At run time and in `doctor --serve`: `serve-already-running`, `hooks-not-running`,
`foreign-command-in-run`, `ledger-missing`, `checkout-in-denied-folder`, `scope-not-enforceable`,
`sandbox-unavailable`, `provider-not-headless`, `model-credential-missing`, `webhook-secret-unset`,
`approver-key-mismatch`, `ephemeral-board`, `data-folder-not-persistent` (warning), `serve-unreachable`.

`product-without-origin` and `implicit-line-dependency` (spec 007, R12) stay, and accept a declared
`receives`.

## R19. With the repository target of #76

[Spec 009](../009-repository-forge/spec.md) (the repository and forge target) binds a station to one item
([009 R7](../009-repository-forge/research.md#r7-the-station-is-bound-to-one-item)) and commits through the engine's own MCP server,
[`factory-repo`](../009-repository-forge/contracts/repository-server.md). On 2026-12-23 the owner decided:

1. with a person in the session, the push of the **item's branch** is free: class `local`, with no approval, except
   that a push that changes the files the CI runs asks that person ([009 FR-033](../009-repository-forge/contracts/repository-server.md#files-of-the-ci));
2. with **no person in the session**, the push of the item's branch needs an approval, for the branch with its commit
   (Q8, recorded in [a comment of PR 123](https://github.com/gabrielSanovis/workcell/pull/123#issuecomment-7979867908));
3. the factory may merge a pull request, and a person **always** confirms that merge ([009 merge](../009-repository-forge/contracts/merge.md)).

**The merge** changes nothing here. It is `irreversible`, so every run denies it (FR-011, with no exception): the
line stops in `needs-person`, and the person confirms it in a session.

**What fits as it is:** the runner writes the item in the station's state, as the person's command does in a
session. Opening or updating the pull request and the review are `external`: they go up in a push run. The commits
outlive the checkout, because git worktrees share the repository, and `factory-repo` makes them outside the sandbox,
which cannot write to `.git` (R7).

**The push of the branch goes in a push run, never in the station run.** So a station run still writes nothing outside
(FR-010 has no exception), and the credential that writes to the repository is only in the environment of a process that
has no shell and no file tools. On a computer with a person it may be their git credential; in the cloud it is a
variable named in the plant, limited to that repository, and never given to a station run.

**The approval of the branch.** When a station ends with commits that the remote does not have, the run waits for an
approval of the branch, together with the one of the batch, if there is a batch:

- **What the person sees** on the board: the branch, the commit, the commits to send and **the diff that goes up**. A
  list of names is not enough: the case that justifies this approval, a script that a workflow calls, looks there like
  any other file. And the commit is not on the remote yet, so with `serve` in the cloud there is nowhere else to open it.
  - The engine computes the diff with git when the screen asks for it, never from text that the station wrote. It goes
    from what the remote has (or, on the first push, from where the branch leaves the base, as in
    [009](../009-repository-forge/contracts/repository-server.md#files-of-the-ci)) to the commit.
  - The files that the forge's adapter lists in `ci` come first, marked: "the CI runs this file". Above the diff there is
    a fixed notice: the CI may also run scripts of any other file, such as the ones of a package.
  - It is **data**: shown as text, never as HTML or Markdown, with control and invisible characters made visible, so a
    line cannot hide or pass for a part of the screen. It is in no prompt, log or notice.
  - A diff that does not fit is cut by file, never in silence: the screen says how many files and lines are missing, and
    gives the command that prints the rest, `workcell run --diff <run id>`. With a remote `serve` the command
    reads it through the board's API. A binary file shows its name, sizes and hashes.
- **The line they send:** `Aprovo enviar a branch de <item> (commit <full hash>)`. It is signed like the others, with a
  text of its own ([data-model.md](data-model.md#approval-of-a-branch)), so it never serves as an approval of a write.
- **The line to refuse:** `Recuso enviar a branch de <item> (commit <full hash>)`. `Recuso subir` stays for the batch.
- **Who checks:** the hook of the push run. It takes the branch and the commit from `factory-repo`'s rules and from the
  call, not from the board. Another commit needs another approval, and so does the same commit if the remote's branch
  moved, since the diff is no longer the one that was seen. It is spent in the ledger (R9), and expires as any other.
- **Together or not at all:** with a batch, the runner waits for **both** approvals before it sends anything. Refusing
  either one ends the run as `rejected`, so no branch is left on the remote and no CI starts for a batch that was refused.
- **Order:** then the branch goes first and the batch after it, because a pull request names a commit that must be on the
  remote.

**The CI's files** need no second question here. With a person in the session, 009 asks only when the push changes them,
and leaves the case with no person to this spec. In a run every push waits for a person, who sees those files marked, and that approval is the confirmation.

**Why, when it is free with a person present:** a push to the project's own repository starts its CI with the workflow
files **of that branch**, and possibly the project's secrets. A station that read a hostile text could change a
workflow, or a script that a workflow calls, and have it run outside the sandbox, with network, before anyone looked.

**Rejected:** a free push that only refuses changes to the CI's files. The scripts those files call would stay open.

**What does not fit yet:** starting the item's branch switches the checkout to it, and from then on the hooks
and the manifest are the branch's, not those of `serve.ref` (R2). Blocking writes (R7) does not help, because the
files change with the branch. The engine must first run the hooks from a copy outside the checkout. And the project's own
git hooks run at each commit of `factory-repo`, outside the sandbox: a script they call could have been edited by the
station. Spec 009 lets them run, because a person is there. `pre-push` is the worse case: it would run in the push run, next to the credential that writes to the
repository. Without a person no git hook of the project runs, neither at the commit nor at the push, and the CI is the
one that checks.

**Decision:** until that is done, a machine that can do an operation of the forge or of git cannot be
`unattended` (`station-needs-person`), so `implement` and `review` need a person in the session. Part 13 of the spec
lifts it, after 009 is implemented.

**Rejected:** trusting the item's branch because the factory made it. A person or another pull request can
push to it.

## R20. How a run leaves `needs-person`

**Decision:** a run in `needs-person` is on the board's screen, with its reason, how many events and schedules it
held back, and two lines to copy, sent in the chat like today's approval lines:

| Line | Effect |
|---|---|
| `Encerro a execução <run id>` | the run ends as `closed` |
| `Retomo a execução <run id>` | accepted only when every write of the run's last batch is `pushed` or `synced-manually`: the run goes on to the next station, or to `done`. Otherwise it is refused, with the open writes in the answer |

The hook records them from the prompt of a person's session, and in no run (R6). With `serve.approvers`, the line is
signed like an approval, and the runner checks the signature. `workcell run --close <run id>` does the same as the
first line from a terminal, with the same key.

**If nobody does either**, the run ends as `expired` after the same time as an approval, counted from its entry in
`needs-person`, and keeps its reason. So a forgotten run holds a line for a limited time, and the next event or
schedule starts a new one.

**Why it is safe to expire:** expiring sends nothing and approves nothing. A new run can only write after a new
approval, and the board shows the person the write whose result is not known.

**Rejected:** an automatic new try. The state exists because code could not decide.
