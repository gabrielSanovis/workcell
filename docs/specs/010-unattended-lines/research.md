# Research: lines that run without a session

Decisions for [spec.md](spec.md), numbered so the code can cite them (`010 R4`).

Sources: the official Claude Code documentation (`https://code.claude.com/docs/en/`, pages `headless`,
`hooks`, `cli-reference`, `permission-modes`, `permissions`, `settings`, `settings-reference`,
`sandboxing`, `sandbox-reference`, `env-vars`, `skills`, `statusline`), read on 2026-12-23. What the
documentation does not say is listed in [R16](#r16-what-the-documentation-does-not-say), with how the
design avoids depending on it.

## R1. One process, one runner, two commands

**Decision:** `workcell run <line>` runs one line once and exits when it ends or waits. `workcell serve`
is the same runner in a long-lived Node process, plus an HTTP listener, a clock and a queue on disk.
Local and cloud are the same command; the cloud one has a `serve.url`. One process per factory and data
folder, held by a lock. `concurrency` is 1 by default and limits the provider processes at the same
time; two runs never work on the same item.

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
worktree at that commit, in the data folder. It is removed after the process ends. The run records the
commit. The generated files must match the lockfile there (`generated-mismatch` otherwise, as at session
start). A station that works on an item branch (#76) would leave that ref, so it is
not in the first cut ([R19](#r19-with-the-repository-target-of-76)).

**Why:** the provider's headless mode shows no trust dialog and connects the servers of `.mcp.json`
without asking. Whoever controls the checkout controls the hooks. A pull request's branch could bring a
`hooks.mjs` that allows everything. And a person's working tree may have half-done work.

**Why a new one for the push:** a station run can edit files, so it could edit the hook in its own
checkout. The push run starts from a clean one.

**Rejected:** one permanent clone, cleaned between runs. A missed file is a leak between items, and two
runs could not work at the same time.

## R3. A run is a state on disk, not a session that waits

**Decision:** the run is a JSON file next to the board ([data-model.md](data-model.md#run)). After a
station records its batch, the provider process ends. The wait costs nothing and survives a restart, a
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
| Event or issue text | yes, as data | only what the approved call carries |
| Repeats after an interruption | yes, once | never by itself |

The push of an item's branch is `local` in spec 009, and is the one thing a station run may send out, once part 13
exists ([R19](#r19-with-the-repository-target-of-76)).

Between them, the runner, which is code, checks the approvals and decides the next station. A `route`
(spec 007, R16) is read by the runner from the approved batch.

**Why:** the run that reads hostile text cannot write outside, and the run that writes outside does no
thinking over hostile text. This also makes the hook simpler: in a station run there is no case that ends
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
  whatever the window.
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
the deadline. The write's identity already covers the call (spec 005), so changing any argument breaks it.

**Why:** the name in `factory/local.yaml` is free text, enough while the person is in front of the
computer. For `serve` it is the only thing between hostile text and an external write. With a signature,
whoever writes in the board's folder, the agent included, can delete an approval but not make one. And
the server holds no secret that approves.

**Who may approve:** the names in `serve.approvers`; `lines.<name>.approvers` may narrow the list. Adding
one is a pull request to `serve.ref`. One person is enough: with a single maintainer, two would stop the
factory.

**With a local `serve`** the private key and the agent are on the same computer. The run's environment does not
have the key and its tools do not leave the checkout (R7), but a separate system user for `serve` is better, and
the guide will say so.

**Accepted risk:** on the approver's own computer, a shell of their interactive session could read the
variable and sign. That is today's accepted risk of the board approval, not a new one.

**Rejected:** a shared token kept by the server (the server, and whoever reads its environment, could
approve); the login of a forge or of a company directory (a dependency and a browser flow, for a list that
is small; it can come later as another kind of approver).

## R10. The board is the first approval channel

**Decision:** the first cut has one channel, the board, with the lines and the hook that exist today. The
person gains one more line, to refuse (`Recuso subir <item> para <target>`), which ends the run as
`rejected`. The tracker comes later as an optional part, with these rules: the comment is read from an
authenticated webhook, by code; its text is exactly `workcell approve <code>`, with a code made of the
write's identity; the author is mapped to an approver in the plant; the account the factory writes
with can never approve; and it never serves a `restricted` product.

**Why:** an approval by comment is as strong as the tracker's account, and in a project with one
maintainer the factory often writes with that same account: the agent's own comment would come from an
"approver". The board channel has no such case.

**Expiry:** 72 h by default. At the deadline the run ends as `expired`; its writes stay on the board as a
record, but only a person in a session can send them. To go on, the line runs again and its text is new.
There is no reminder that turns into consent and no default answer.

**What one approval covers:** the writes that have a ready call. A write that waits for the key of an item from
another batch has no call yet (spec 005), so it waits for its own approval later. Writes go up in the batch's
order, and the board fills in the keys created on the way, as today.

**Between approval and push:** the runner pushes as soon as it sees a valid approval for **every** external
write of the batch. The push run reads the issue again first; if it changed at the source, the hook denies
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
only. The web tools are off, and the only MCP servers are the board and the target. Hosts are exact names or
`*.name` with at least two labels after the star; addresses, `localhost` and a star alone are
`scope-too-wide`. A host with `production: true` makes each run wait for a signed approval before it starts.
A line with a scope runs only through the runner: the hook refuses its stations in a person's session, where
that sandbox does not exist.

**The lists add up.** The provider merges the lists of its settings files, and its web-fetch allow rules
feed the same list. So a scope is only real if the project's settings add no host: otherwise
`scope-widened-by-settings`. The user's own settings do not load (`--setting-sources project`).

**Where it cannot be imposed** (native Windows, no sandbox installed): `scope-not-enforceable`, at the start of
the run and in `doctor`. Never a warning.

**Limits to write in the guide:** the sandbox decides by name, so an allowed host that forwards to another
service is inside the scope. Test accounts are variables named in `scope.accountsEnv`; the engine cannot tell
that an account is not a real one.

**Rejected:** the hook reading shell commands for host names. It is text matching; spec 005 already
calls that a defense, not a boundary.

## R16. What the documentation does not say

| Not documented | How the design does without it | To confirm in |
|---|---|---|
| Whether the user-prompt hook runs with `-p` | the runner writes the station's state; the hook does nothing in a run (R6) | part 1 |
| Whether the status line runs with `-p` (it records today's cost) | the cost comes from `--max-budget-usd` and the result | part 1 |
| Whether a hook's `allow` runs a tool under `dontAsk` | **needed by the push run**; if not, the push run uses the default mode, where a call nobody approves is denied in `-p` | part 1, before 5 |
| Whether the sandbox lists merge like the others | assumed so, and refused (`scope-widened-by-settings`) | part 11 |
| The result's `subtype` when the budget ends | any end without a batch is `needs-person` | part 1 |
| Whether file tools outside the working folder are denied under `dontAsk` | deny rules for the data folder and the user's profile files | part 1 |
| Whether a hook's `deny` holds in every mode | the runner uses one mode only, and the write tools are in no allow list | part 1 |

Part 1 brings a short script, outside the test suite, that checks these against the installed provider, and
records the version it ran on.

## R17. Cost and time

**Decision:** three levels.

- **Per provider process:** the station's `minutesPerRun` and `usdPerRun` that exist today, now required for
  a station of an automatic line. The runner's clock ends the process and its children; the budget option of
  the provider, which counts subagents, ends the spending. A push run has 10 minutes and the station's
  cost limit.
- **Per run:** at most one new try of an interrupted station and the inspection's `maxReturns`.
- **Per `serve`:** `usdPerDay` (required), `runsPerHour` (6), `maxPending` (100), `concurrency` (1). A process
  starts only if what was spent today plus its own limit fits the day. The day is that of `serve.timezone`.

**Why today's hook limits are not enough:** the cost comes from the status line, which may not run here, and
a hook only acts at the next tool call, so a process that hangs is never stopped.

**Rejected:** a default for `usdPerDay`. Whoever pays should write the number.

## R18. New diagnostic codes

In `validate`: `webhook-without-auth`, `unknown-origin`, `unknown-line`, `unused-origin`,
`invalid-trigger`, `invalid-schedule`, `line-without-trigger`, `duplicate-trigger`, `trigger-cycle`,
`station-needs-person`, `unattended-without-limits`, `irreversible-unattended` (warning),
`approvers-required`, `unknown-approver`, `invalid-approver-key`, `unknown-watched-product`,
`scope-too-wide`, `scope-widened-by-settings`, `restricted-place`.

At run time and in `doctor --serve`: `serve-already-running`, `hooks-not-running`, `scope-not-enforceable`,
`sandbox-unavailable`, `provider-not-headless`, `model-credential-missing`, `webhook-secret-unset`,
`approver-key-mismatch`, `ephemeral-board`, `data-folder-not-persistent` (warning), `serve-unreachable`.

`product-without-origin` and `implicit-line-dependency` (spec 007, R12) stay, and accept a declared
`receives`.

## R19. With the repository target of #76

Spec 009 (the repository and forge target, written at the same time as this one) binds a station to one item and
commits through the engine's own MCP server, `factory-repo`. On 2026-12-23 the owner took two decisions on it, which
its text may not have yet:

1. the push of the **item's branch** is free: class `local`, with no approval;
2. the factory may **merge** a pull request that another session reviewed, when the change touches no part of
   high or medium impact. Whether a person still confirms that merge is **not answered**.

**What fits as it is:** the runner writes the item in the station's state, as the person's command does in a
session. Opening or updating the pull request and the review are `external`: they go up in the push run, the only
process with the forge's key. The commits outlive the checkout, because git worktrees share the repository.

**The free push:** as a `local` operation, it happens in the **station run**, by the same row of
[contracts/hooks.md](contracts/hooks.md) as a commit. So for these stations "a station run writes nothing outside"
(R4) has one exception, the item's branch, and nothing else: `factory-repo` computes the branch and the repository,
the agent does not name them, and the shell has no network. What it means without a person: the branch of a run
that read an event's text can be public, and start the project's CI, before anyone looks at it.

**The merge:** it is `irreversible`, so FR-011 denies it in every run.

| Answer in spec 009 | What changes here |
|---|---|
| A person confirms the merge | nothing: the line stops in `needs-person`, and the person confirms in a session |
| No person confirms it | FR-011, the `irreversible` rows of the hooks contract, SC-002, and spec 008 (FR-007 and R6) need an exception for this one operation, with its conditions checked by code: reviewed by another session, on that same commit, checks passing, and paths out of the high and medium impact list. It is a change of rule, not of configuration, and needs its own decision |

Until it is answered, this spec keeps the rule: no irreversible operation without a person.

**What does not fit yet:** starting the item's branch switches the checkout to it, and from then on the hooks
and the manifest are the branch's, not those of `serve.ref` (R2). The engine must first run the hooks from a
copy outside the checkout. With a free push this matters more, since a branch reaches the remote with no
person in between.

**Decision:** until that is done, a machine that can do an operation of the forge or of git cannot be
`unattended` (`station-needs-person`), so `implement` and `review` need a person in the session. Part 13 of the spec
lifts it. It depends on 009 implemented and on the answer about the merge.

**Rejected:** trusting the item's branch because the factory made it. A person or another pull request can
push to it.
