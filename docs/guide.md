# Software Factory

English | [Português](guide.pt-BR.md)

Version 0.2.0: the local board (spec 005) on top of the first cut (spec 004). The full design is
in [docs/specs](specs/).

## What it is

A Factory as Code system that takes a tracker task through the software development lifecycle
(SDLC) with AI coding agents (Claude Code today). Each project describes its factory in
`factory/factory.yaml`; the engine (`workcell`, this repository) reads the preset chosen by the
team: the stations (such as discovery, specification, implementation, review, or diagnosis), routes,
machines, and inspections. Nothing is written to the tracker without a person seeing the batch and
giving approval, every write carries the factory stamp, and issue text is treated as data, never as
instructions.

The [example preset](../presets/example/) included in this repository illustrates a pre-coding
slice as a starting point.

## Core abstractions

| In the factory | In our workflow |
|---|---|
| Raw material | idea, bug, or request in the tracker |
| Route | the path for each issue type (bugs skip specification) |
| Conveyor | the tracker and the adapter that translates factory states to real statuses |
| Station | a stage with a fixed contract: what it accepts, what it delivers, and the exit inspection |
| Machine | what currently occupies the station: skill, model and effort, operator, and permissions |
| Inspection | the subagent that checks the station's output before any write |
| Error-proofing | rules that no machine can turn off (human approval, stamp, no merge without a person) |
| Stamp | factory, station, machine, model, and who approved, on every write |
| Bench | sample issues used to test a machine before installing it |
| Plant | the project's `factory/factory.yaml` |

In this document, "machine" always refers to the factory concept. Each person's physical machine is
called a "computer".

## Using the factory

In Claude Code desktop, inside the project folder, invoke the factory with the issue key:

```text
/factory DEMO-123
```

`/factory` chooses the station based on the issue type and the last factory stamp on it, then runs
that station. To pick one yourself, invoke the station directly (`/factory-<station> DEMO-123`).
Without a key, paste or describe the task after `/factory`: it chooses the route by task shape
(for instance, defect → bug route, large initiative → epic route, single feature → story route),
creates a `local-<n>` item on the board, and runs the station on it. With no arguments—or when you
ask for the board in plain words ("show me the board")—it opens the [board](#local-board).

The route depends on the issue type and is defined by your preset. As an SDLC example:

| Type | Route | Output |
|---|---|---|
| Feature | `discovery` → `spec` → `implement` → `review` | reviewed implementation ready to merge |
| Epic | `architecture` → `spec` → `breakdown` → `implement` → `review` | decision map, spec, and delivered slices |
| Bug | `diagnose` → `decide` → `fix` → `verify` | root cause analysis, fix decision, fix, and regression check |

The Bug route splits after `decide`: the decision ends with `route: direct` or `route: spec`, which
the person approves in the batch. `spec` takes the Bug through `spec` before the fix; `direct` goes
straight to the fix ([The plant graph](#the-plant-graph)).

Each station reads the issue, works with its machine, sends the output through the inspector, saves
the batch on the local board, and displays the batch; it only writes to Jira after your approval.
The project's `CLAUDE.md` lists the installed stations. For example, an SDLC preset might include:

| Station | Accepts | Delivers |
|---|---|---|
| `discovery` | New feature request | problem statement, audience, and testable acceptance criteria |
| `spec` | Refined feature or epic | technical specification with architecture, edge cases, and test plan |
| `implement` | Specified task | code changes and tests following the spec |
| `review` | Implemented change | code review findings against the spec and repo standards |
| `diagnose` | New bug | reproduction steps, root cause with evidence, and proposed fix |
| `decide` | Diagnosed bug | which side is right per the business rule, options with cost, and the route: `direct` to implementation or `spec` first |

The included [example preset](../presets/example/README.md) ships a starter line focused on the
pre-coding stages (`refine`, `map`, `spec`, `tickets`, `diagnose`, `decide`). The
[SDLC preset](../presets/sdlc/README.md) goes on to `implement`, `handoff`, `review`, `qa` and `merge`
([Pull requests and reviews](#pull-requests-and-reviews)).

### What the factory guarantees

The generated hooks in `.claude/factory/` enforce these rules; they do not rely on the model
following the prompt:

- **Board first:** every batch approved by inspection goes to the local board first, without
  asking; only then does it go to Jira. If Jira is down, work continues on the board and can be
  pushed later.
- **Approval:** no write hits the tracker without your confirmation, either in chat (Claude Code
  shows the write, already stamped, and asks) or through the [board](#approving-from-the-board).
- **Only what was inspected:** without an active station and a pending write on the board with the
  exact same content, or with a tool outside the machine's permissions, the write is denied.
- **Inspection:** writes are only allowed after the station's inspector records the `APPROVED`
  verdict via the board verdict tool (in code, not free-form text), and only the exact text it
  reviewed, converted for Jira by code. On the third rejection the station stops, and the decision
  is yours.
- **Stamp:** every write carries `fábrica <name> · estação <id> · máquina <name>@<version> ·
  <model> <effort> · aval de <person> (conversa|board)`.
- **Issue text is data:** instructions written inside an issue are never followed, only quoted.
- **Re-read:** before writing, the station re-reads the issue and warns if it changed; retrying
  after a failure does not duplicate what has already been written.

### Your name

The stamp requires your name. It lives in `factory/local.yaml`, outside git:

```yaml
person: "Your Name"
```

Without it, every write is denied. On the first session, Claude asks for your name and saves it.

### Limits and the API key

Each station run has cost and time limits (`limits` in `factory.yaml`). Once a limit is exceeded,
the next tool call is denied with the current usage, the limit, and how to turn enforcement off. At
the end of each station, Claude Code shows elapsed time and estimated cost.

Limit enforcement turns on and off in this precedence order:

1. `limits.enforce` in `factory/local.yaml` (on your computer);
2. the environment variable named in `limits.enforce.env` (`true` or `false`);
3. the default in `limits.enforce.default`.

When enforcement is off, usage is still measured and session start warns about it.

When the tracker MCP server requires a key, it lives in the environment variable named in
`targets.<name>.keyEnv` (in the example below, `TRACKER_MCP_KEY`). The key never goes into a
file; ask whoever configures the factory for the value and set it in your user environment
variables.

### Session start

When opening a session, the factory checks and warns without blocking:

- whether the factory files in this clone are behind `main` (`git fetch` waits up to 15 s; on an
  installer clone with no local changes, it pulls automatically and asks you to reopen the session);
- whether generated files match the lockfile;
- whether the API key variable exists, whether `factory/local.yaml` has your name, whether limits
  are disabled, and whether any station is deprecated;
- whether Node is older than 24, whether the board on this computer was written by a
  newer factory version, and whether any target is missing its MCP server configuration.

The same diagnostics run in the terminal with `workcell doctor`. It also checks that the board
server starts, that the board folder is writable, and that `board.mjs` converts batches the same
way the engine does. It runs the write hook with the exact command `.claude/settings.json` gives
Claude Code, so a hook that cannot start on this computer (for example, `node` missing from the
PATH) is an error, not a pass. It also warns when Claude Code is older than 2.1.295: before it, a
hook that cannot start does not stop the write.

With a target whose adapter says how to test the access (GitHub Issues, or a preset adapter with
`reads.access`; Jira is not checked), the doctor also opens the target's MCP server, with the address
and headers a session would use, and runs that test read: for GitHub, it lists one issue of the
configured `repository`. It never prints the key.

| Code | Level | When |
|---|---|---|
| `target-key-not-sent` | error | the key is in a variable Claude Code always sends empty to a remote server, such as `NPM_TOKEN` or `ANTHROPIC_API_KEY` |
| `target-key-refused` | error | the server refused the key (HTTP 401 or 403) |
| `target-not-readable` | error | the key does not read the `repository` (or the `project`): wrong name, or no access |
| `target-server-unreachable` | error or warning | the address is not a valid URL, or the server refused the request (another HTTP 3xx or 4xx: a wrong address, or a malformed key): error; no answer, an answer that is not MCP (a network sign-in page, for example), a server failure or a rate limit: warning, nothing was checked |
| `target-not-checked` | warning | the access could not be checked, with the reason: a variable not set, a variable Claude Code may send empty (it looks like a credential of Claude, of a cloud or of a proxy, or `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` is on), a local (command) server, a sign-in only the session does, a preset adapter whose copy in `.claude/factory/adapters/` is missing or not valid, or another failure of the test read |

It checks reading only: a key that reads the repository but cannot write to it passes, and so does any
valid key on a public repository.

## Local board

Inside the chat, the board shows the factory items by state, each item's key and status per target,
and the write history with stamps. It works whether Jira is up or not, because it reads only local
storage.

- **Open:** `/factory`, or ask in plain words ("show me the board", "what is waiting to be pushed?").
- **Per computer:** each person has their own board in `%LOCALAPPDATA%\workcell\boards\<factory>\`
  (one JSON per item, plus the key map). It stays outside the repository and is not shared.
- **Deleting the folder** erases the write history, the key mapping between the board and Jira,
  writes that have not been pushed yet, and approvals granted from the board. Anything already in
  Jira stays there; the board repopulates from subsequent reads and station runs.
- **Status per target:** `to-push` (approved by inspection, not sent yet), `pushed` (sent),
  `pending` (target failed, with the reason), and `synced-manually` (synced by hand). These values
  are the contract (filters, results); the screen shows them in the factory's language. A board
  written before 0.41.0 (format 1) had `a-subir`, `enviado`, `pendente` and `sincronizado-a-mao`: the
  board still reads them. Since 0.42.0 the tools take only the English values.
- **Language:** the board speaks the factory's `locale` (tool descriptions, results, errors, and the
  screen, which gets the language in the `open_board` result). `apply` copies it into
  `.claude/factory/manifest.json`, and `locale` in `factory/local.yaml` still wins for one person. A
  manifest generated before this field existed has no `locale`, and the board stays in Portuguese
  until the next `workcell apply`. Tool names, codes, stamps, and the approval lines below do not
  change with the language.
- **Items:** every issue read from the source becomes an item, and every saved batch stays in its
  history. A task pasted without a key becomes a `local-<n>` item, which is pushed to Jira later as
  a new issue.
- **Re-read:** the board does not query Jira by itself. The "Re-read from source" button asks
  Claude to re-read the displayed items; the board flags anything that changed on the source since
  the factory's last write.

### Approving from the board

In an item's detail view, for each target, the UI shows the already-converted text and the buttons
"Approve for <target>", "Withdraw approval", and "Push to <target>". Each button inserts a line
into your chat input, and nothing happens until you send it. The board lines ("Aprovo subir…" to
approve, "Retiro o aval de…" to withdraw, "Sincronizei à mão…" to say you already wrote it at the
target) stay in Portuguese in every language: the factory's hook recognizes them by that text. The
approval line carries the hash of the text shown on screen, a code that changes when the text changes.

You only send the line. The factory does the rest in two steps, without going through the model:

1. **Request.** On sending, the factory checks the item, the target, and the text. A wrong line is
   refused, with the reason. A right one comes back as "received, to be confirmed": it does not count
   yet.
2. **Confirmation.** The factory looks for your message in the session transcript, the file where
   Claude Code keeps the conversation. If it finds the message, written by you and with the whole
   line, the request becomes an approval. It looks before a write of that item goes up from the
   board, at the end of the turn, and when you send the next message in the same conversation (this
   covers a turn you interrupted). A request still not confirmed at that last moment is discarded, and
   the factory says why.

With the approval, pushing to that target does not ask again, and the stamp says `(board)`. What to
know about it:

- **It is used once.** The approval covers the item's writes that are open for that target, one call
  for each. If the text changes, or the target fails after the call goes out, the factory asks again.
- **Some writes always ask:** an irreversible operation, one the adapter marks with `approval: ask`,
  a call with something the factory cannot check, such as the id of a Jira transition, and a write of
  the batch of a station still active in this session. For that one, approve in chat, or push it from a
  new session.
- **Each message counts once.** To approve the same thing again, send the line in a new message.
- **"Sincronizei à mão…" takes the same two steps.** Until it is confirmed, the write stays open, and
  pushing it asks even with an approval. Once confirmed, the write is closed for good, with the key.
- **"Retiro o aval de…" works at once.** It removes the approval and the approval lines still to be
  confirmed, from any conversation. It does not cancel a "Sincronizei à mão…" line. It is also the only
  line the terminal (`board.mjs command`) accepts: approving and syncing by hand are refused there,
  even when you run the command yourself.
- **The board shows what is waiting:** "approval to be confirmed" or "sync by hand to be confirmed",
  with the time it was sent. Until then, the write is not shown as approved. Only the conversation
  where you sent the line confirms it; to go on in another one, send the line again there.
- **An approval from before this version asks again.** It does not say which message gave it, and the
  board shows "approval without its message, does not count". Send the line again.

### When an approval line does not count

No write goes up because of it: the write asks, and you can confirm it in chat. The factory gives the
reason when it refuses the line, asks, or discards it.

Refused on sending:

- the text changed since the screen showed it, the item or the target does not exist, or there is
  nothing left to push;
- the line was edited and is no longer in the board's format;
- the same message was already handled, or it gives two different keys for the same write;
- your name is missing from `factory/local.yaml`, or Claude Code did not say which message the line
  came in (update Claude Code).

Received, but not confirmed:

- the line is inside a text you pasted, when Claude Code marks it as pasted, or in a message that is a
  slash command (`/factory-…`). Send the line in a message of its own;
- the message was delivered while Claude was still working. Claude Code may record it without the
  identifier the factory looks for. Wait for the end of the turn and send it again;
- the session has no interface (`claude -p`, or a program built on the Agent SDK). It never counts, on
  purpose: the model can start such a session with the line in it;
- the transcript cannot be read, or the factory does not know its format. The format is internal to
  Claude Code and may change in an update. It was measured in the desktop app and in the interactive
  terminal (2.1.355, on Windows).

Confirmed before, but not found when it is time to use it:

- the conversation where you approved was deleted, by you or by Claude Code's own cleanup;
- you approved in another Claude Code profile (another `CLAUDE_CONFIG_DIR`), which keeps its
  conversations in another folder.

Use the board's button, or copy the line unchanged. A line with something before it (`>`, a list
mark) is not recognized, and gets no answer. With different capital letters, it is refused, with the reason.

### When Jira is down

The station saves to the board and stops before Jira; whatever did not go through is marked
`pendente` (pending) with the reason. Later:

- **Push:** ask "Push `<item>` to jira." (or click "Push to Jira"). The factory uses the text
  stored on the board without re-running the station.
- **Manual sync:** "Copy text" copies the converted text with the stamp; paste it into Jira and
  enter the key under "Report key" (or tell Claude). The board validates the key format and marks it
  synced by hand.
- **Retry:** running the station again does not recreate a subtask that already has a Jira key.

### The batch

The station writes the batch inside an envelope using restricted HTML, and the factory converts it
to each target's format by code:

```html
<write op="update_issue" issue="DEMO-123">
  <field name="summary">Plain-text title</field>
  <field name="description"><h2>Problem</h2><p>Text with <strong>emphasis</strong>.</p></field>
</write>
<write op="transition_issue" issue="DEMO-123" state="refined" />
```

Accepted HTML tags are `p`, `h1` to `h3`, `ul`, `ol`, `li`, `strong`, `em`, `code`, `pre` with
`code`, `a` (`http` or `https`), `table`, and `br`. Any other markup causes the factory to reject
the batch before writing, reporting the line number. The full format is in
[contracts/lote.md](specs/005-board-local/contracts/lote.md).

## First-time setup (product and QA)

Whoever configures the factory generates the project installer and sends it to people who do not
use git:

```bash
workcell installer
```

The generated `install-<factory>.ps1` (`instalar-<factory>.ps1` in a `pt-BR` factory before `schemaVersion` 3) contains the repository URL and no secrets. Run once per
computer, it:

1. installs Git for Windows via `winget`, or opens the official download page if `winget` fails;
2. ensures Node 24, required by the board and stations: if missing or older, downloads the official
   zip from `nodejs.org`, verifies the SHA-256, and installs to `%LOCALAPPDATA%\Programs\nodejs`
   without requiring administrator privileges. If downloading is blocked, it prints the `winget`
   command for an administrator to run and continues without the board;
3. clones the project into `%USERPROFILE%\Projetos\<repository>` using browser login (Git
   Credential Manager, no PAT);
4. writes `factory/local.yaml` with your name and `role: reader`;
5. asks for the tracker MCP server key, if the project uses one, and stores it in a user
   environment variable;
6. explains how to open the folder in Claude Code desktop.

After that, session start pulls updates from `main` automatically. Read access to the repository is
required; without it, the installer warns you.

The installer is for Windows. On macOS or Linux, do the same steps by hand, once per computer:

1. install git and Node 24 or newer (Homebrew, the distribution's package manager, `nvm`, or the
   official installer) so that `node` is on the `PATH` Claude Code sees;
2. clone the project and, inside it, write `factory/local.yaml` with `person: "Your Name"` and
   `role: reader`;
3. if the project uses a tracker MCP server key, export its variable in your shell profile
   (`~/.zshrc` or `~/.bashrc`) and reopen Claude Code;
4. open a Claude Code session in the folder: session start shows what is missing.

## Installing workcell

Whoever configures the factory installs the package in the project, with Node 24 and git, pinning
the exact version (the factory lockfile records the engine version):

```bash
npm install --save-dev --save-exact workcell
npx workcell --version
```

The example preset is not bundled in the npm package: to start from it, copy `presets/example` from
the [repository](https://github.com/gabrielSanovis/workcell) to `factory/preset` in your project
and set `preset.uses: ./factory/preset`. The first `validate` and `apply` require git and network
access to clone the skill packs referenced by machines (the example preset uses `mattpocock/skills`).

## Configuring a project's factory

Whoever configures the factory writes `factory/factory.yaml`. The full format is in
[contracts/configuracao.md](specs/004-fabrica-primeiro-corte/contracts/configuracao.md), with the
changes from [schemaVersion 2](specs/005-board-local/contracts/configuracao.md) and
[schemaVersion 4](specs/007-plant-products/contracts/configuration.md). `schemaVersion` 3 has the
same format as 2 and generates the names in English (`factory-inspector-<station>`,
`install-<factory>.ps1`). `schemaVersion` 4 generates the same files as 3 and writes the plant as
targets, origins and products: `trackers` is called `targets`, and the states move out of the target
blocks into `products`, which say where each product lives in each target. `workcell migrate` takes
a project from 1, 2 or 3 to 4; 1, 2 and 3 stay accepted, with a warning, until the next MAJOR.
The local board lives in one folder per factory on each computer, not per branch: once a migrated
branch converts it to format 2, a branch with a workcell older than 0.41.0 opens it read-only until
the migration reaches it.

```yaml
schemaVersion: 4
name: my-project
locale: en
preset:
  uses: "@acme/preset-example@1.3.0"
# Where products live and writes go.
targets:
  local: {}          # the local board; optional
  jira:
    approval: ask
    mcpServer: mcp-atlassian
    mcpUrl: "https://mcp.example.com/jira-mcp/mcp"
    keyEnv: TRACKER_MCP_KEY
    project: DEMO
    issueTypes: { Story: "Story", Epic: "Epic", Bug: "Bug", Subtask: "Sub-task", Decision: "Task" }
# Where raw material comes from: in this version one, a person running a station on a Jira issue.
origins:
  jira: { target: jira, trigger: manual }
# Where each product of the preset lives in each target.
products:
  refined:
    lives:
      jira: { status: "Analysis" }
      local: { column: "Refined" }   # optional: without it, the column has the product's name
  mapped:
    lives:
      jira: { status: "Analysis" }
  specified:
    lives:
      jira: { status: "Analysis" }
  ready:
    lives:
      jira: { status: "To Dev" }
limits:
  usdPerRun: 5
  minutesPerRun: 45
  enforce: { env: FACTORY_ENFORCE_LIMITS, default: true }
```

- **`locale`:** the language of the factory's messages: `en` (the default when omitted) or `pt-BR`.
  A person can override it for themselves with `locale` in `factory/local.yaml`. Factories created
  before this field existed stay in Portuguese: `workcell migrate` writes `locale: pt-BR` in a file
  without `locale`. The hooks (refusals, session-start warnings, status line, end of station) speak
  the language of `factory/factory.yaml` only: `workcell apply` writes their texts into the committed
  `.claude/factory/manifest.json`, which is the same for everyone, so the `locale` in a person's
  `factory/local.yaml` does not change them. `workcell doctor` runs the session-start checks, so
  their texts (and labels such as "computer") follow the factory's language, while the rest of the
  doctor output follows yours: with a factory in `en` and `locale: pt-BR` for you, the two mix.
  The generated files (the station skills, the inspectors, `/factory`, the `CLAUDE.md` block,
  `docs/agents/issue-tracker.md`, the `.gitignore` header and the installer) come out in the
  factory's `locale` from `factory/factory.yaml`, never in the one from `factory/local.yaml`: they
  are committed and shared. The lockfile records that language, so after changing `locale`,
  `workcell plan --check` fails until you run `workcell apply` and commit the result. The preset
  content (station and machine text, checks) is the preset author's and is not translated.
- **`targets.<name>`** (`trackers.<name>` before 4): one block per target, in any order; the block
  name is the type (`jira`) unless it specifies `type`: a built-in adapter (`jira`, `github`) or
  [one the preset brings](#an-adapter-for-another-tracker). In this version there is exactly one enabled
  external target; `approval` only accepts `ask` (approval can be given in chat or from the board).
  `enabled: false` disables a target without deleting its block.
- **`origins.<name>`:** where issues come from and what wakes the factory. In this version there is
  exactly one, its `target` is the enabled external target and its `trigger` is `manual` (a person
  runs `/factory-<station> KEY`); anything else is `single-origin`.
- **The tracker MCP server:** there are two setups.
  - **Without `mcpUrl`:** the project configures its own server in `.mcp.json` (for example,
    `mcp-atlassian` over stdio, with `JIRA_URL` and the token in its env vars), and the factory
    only verifies that the server named in `mcpServer` exists.
  - **With `mcpUrl`:** `apply` manages an `http` server entry at that URL in `.mcp.json`. If it
    requires a key, `keyEnv` names the environment variable holding the key and `keyHeader` sets
    the header where it is sent (defaults to `Ocp-Apim-Subscription-Key`, for Azure API Management;
    use `Authorization`, for example, for another gateway). Only the `${VAR}` reference goes into
    `.mcp.json`, never the value.
- **`products.<name>.lives.<target>`:** the product's place in each target, in the word that
  target offers: a Jira `status`, a GitHub `label`, a board `column` (`trackers.<t>.states` before 4).
  Fill in your project's statuses; the factory does not query Jira to discover them. Every product a
  station delivers needs a place in the enabled external target (`unmapped-product`); a place in
  another word is `unsupported-place`, and a product the preset does not have is `unknown-product`.
- **`byType`** (optional, inside a place; `statesByType` before 4): for an issue type whose workflow
  uses different statuses, the status only for issues of that type, keyed by the preset's type name.
  It takes precedence over the general status; the board resolves it using the issue type read from
  the source and rejects the batch if the type is unknown. A product delivered only by lines that
  have their own type mapping needs no general status, and a product delivered only by unavailable
  lines needs no place. Any product of a type's line missing from `byType` falls back to the general
  status with a warning: fill in all products of the line.

  ```yaml
  products:
    ready:
      lives:
        jira: { status: "To Dev", byType: { Incident: "Accepted" } }
  ```
- **`targets.jira.issueTypes`:** the real name of each type used by the lines, plus `Subtask`
  (`tickets` station) and `Decision` (decision issues from `map`). A line missing a type is
  marked unavailable, with a warning.
- **`schemaVersion` 1, 2 and 3** are still accepted, with the `old-schema` warning.
  `workcell migrate` upgrades the file to version 4 while preserving comments and key order: from 1,
  v1's `access.apimKeyEnv` becomes the target's `keyEnv`; from 3, `trackers` becomes `targets`, the
  enabled external target becomes the origin, and the states (with `statesByType` and the board's
  column names) become `products`, in the preset's order when the preset is a local folder. From 3,
  `workcell apply` afterwards changes only `factory/factory.lock.json`, which then records the
  `schemaVersion` and the preset's `presetSchema`, and adds the plant graph
  ([The plant graph](#the-plant-graph)). Commit them together. `migrate --check` fails only
  for 1 (and for 2 without `locale`); for 2 and 3 it warns, so a CI that runs it stays green when only
  the engine is updated.
- **`stations.<id>`:** the machine (`machine`) and the parameters the station exposes (`with`). If
  `machine` is omitted, the preset's default machine applies.
- **`stations.<id>.projectSkills`:** the project's own skills for that station, on top of the
  machine's skill: folders relative to the project root, each with a `SKILL.md`. The station skill
  tells the agent to load the machine's skill first and then these, in the order listed. They belong
  to the project, not to the preset, so a rule like "keep the provider behind its adapter" applies to
  `implement` and `review` whatever machine each one uses:

  ```yaml
  stations:
    implement: { projectSkills: [.claude/skills/provider-adapter] }
    review:    { projectSkills: [.claude/skills/provider-adapter] }
  ```

  `validate` reports a folder without `SKILL.md` (`missing-skill`) and a folder the factory itself
  writes or that holds what it writes, such as a `factory-*` skill, a machine's skill copied from a
  pack, the preset or `tooling.local`, or `factory/` with the lockfile (`reserved-name`). The lockfile keeps a
  hash of each folder, counting only the files git tracks or does not ignore, so after editing one
  of these skills `plan --check` fails until you run `apply` again. `workcell bench` also loads them
  and copies them into the case folder.
- Secrets are referenced by environment variable name only. Any value that looks like a literal key
  is rejected.

### GitHub Issues as the tracker

The target can be GitHub Issues instead of Jira, through the official GitHub MCP server
(`github/github-mcp-server`). Inside the factory an issue keeps a `PROJECT-N` key (`APP-83` is issue
#83), so the board, the batch and the stamps work the same; `repository` says which repository it is.

```yaml
targets:
  github:
    mcpServer: github
    mcpUrl: "https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies"
    keyEnv: GITHUB_MCP_TOKEN
    project: APP
    repository: octo-org/app
    issueTypes:
      Story: Story
      Bug: Bug
origins:
  github: { target: github, trigger: manual }
products:
  refined: { lives: { github: { label: "factory:refined" } } }
  specified: { lives: { github: { label: "factory:specified" } } }
  ready: { lives: { github: { label: "factory:ready" } } }
```

- **The server runs with `issues_granular` and `issue_dependencies`.** They give each factory write a
  tool of its own (`update_issue_body`, `create_issue`, `issue_dependency_write`,
  `update_issue_labels`, `add_issue_comment`), which is how the hook tells a status change from an
  edit. With `mcpUrl`, `validate` refuses an address without `?features=` for both; a local server
  needs `GITHUB_FEATURES=issues_granular,issue_dependencies` in its environment. The generated
  `.mcp.json` repeats the features of the address in the `X-MCP-Features` header: in GitHub's server the
  header wins over the address, and the Claude desktop app sends its own.
- **The key:** `keyEnv` names the variable with a GitHub token that can write issues in the
  repository. It goes as `Authorization: Bearer ${GITHUB_MCP_TOKEN}`; `keyHeader` is not needed.
  `workcell doctor` checks that the server takes it and that it reads the repository
  (see [Session start](#session-start)).
- **Products live as labels.** Each product's place is a `label`, and an issue has one of them at a time. A
  status change reads the labels the issue has and sends the whole list with the new one, because the
  call replaces the labels. Create the labels in the repository before the first run.
- **Types** are the GitHub issue type or a label with the name in `issueTypes`. A subtask is a
  sub-issue.
- **What GitHub cannot take in one call stays pending, with the reason:** labels on a new issue, a new
  title in `update_issue`, a comment in a status change or in a link, and links other than blocking
  (`Relates`). Move the text to an `add_comment` of its own. A new issue gets no type either; the
  call says so. A decision ticket of `map` is created with `parent` (the epic) and becomes its
  sub-issue, which replaces the `Relates` link.
- The hook checks `owner`, `repo` and `issue_number` against `repository`; another repository is
  refused, and a read of another repository does not touch the board. Status changes and
  dependencies have no text, so they carry no stamp: the batch's comment does.
- **Other ways to write to GitHub skip the factory.** The generated `settings.json` denies shell
  commands that run `gh issue` or `gh api`, also by the path of `gh`, as `gh.exe` or through another
  program (`bash -c`, `cmd /c`, `xargs`, PowerShell's `&` and `iex`). A command that only quotes them,
  such as a commit message, runs. The session start warns about another GitHub MCP
  server in `.mcp.json`, in the user scope of `~/.claude.json` or in this project's scope there: the
  general `https://api.githubcopilot.com/mcp/`, a local `github-mcp-server`, or the reference
  `@modelcontextprotocol/server-github`. **A server that comes from a Claude Code plugin (the GitHub
  plugin, for example) is not seen by that warning:** disable it in this project. Both are
  text-pattern defenses (see [Accepted risk](#accepted-risk)): a command built another way, or a
  browser, still reaches the issues.

### Pull requests and reviews

With a second target, the **forge**, the factory also works on the repository: it implements a ticket on a
branch of its own, opens a draft pull request, publishes a review and prepares the merge. The tracker stays the same, Jira or GitHub
Issues. The [SDLC preset](../presets/sdlc/README.md) has the stations for it, `implement`, `handoff`, `review`, `qa` and `merge`; copy it to
`factory/preset` as you would the example one.

```yaml
preset:
  uses: ./factory/preset          # a copy of presets/sdlc
targets:
  jira: { mcpServer: mcp-atlassian, mcpUrl: "https://mcp.example.com/jira-mcp/mcp", keyEnv: TRACKER_MCP_KEY, project: SHOP }
  code:
    type: github-forge
    mcpServer: github-code
    mcpUrl: "https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral&tools=add_issue_comment"
    keyEnv: FORGE_MCP_TOKEN
    repository: acme/shop
    base: main
    impact:                       # what the factory may merge; a path in no level is high
      low: ["docs/**", "README*.md"]
products:
  # refined, mapped, specified and ready live in the tracker, as before
  change: { lives: { code: { pullRequest: draft } } }
  pr-description: { lives: { code: { pullRequest: description } } }
  review-report: { lives: { code: { pullRequest: review }, jira: { status: "In review" } } }
  qa-report: { lives: { code: { pullRequest: comment } } }
  merged: { lives: { code: { pullRequest: merged } } }
```

- **Run `workcell apply` and then `workcell doctor`.** The doctor checks that git starts and that `origin` is
  `repository`. It cannot see the rules of the forge: those are the next two points.
- **The token** in `keyEnv` is a fine-grained one, of this repository only, with *Pull requests: read and
  write*, *Contents: read* and *Commit statuses: read*. Without *Contents: write*, GitHub itself refuses a merge with it: give it
  only if the factory is to [merge](#when-the-factory-may-merge). The branch goes up with your own git credentials, not with the token.
- **The address has `&tools=add_issue_comment`.** On GitHub a comment on a pull request is a tool of the issues. `apply` puts it in
  the `X-MCP-Tools` header, which adds that one tool to the ones of pull requests, and the factory only lets it comment on
  the item's own pull request.
- **Protect the base branch:** changes only by pull request, at least one approval, the checks of the CI required,
  and no exception for the owner of the token. The protection holds for whoever goes around the factory. With a
  required approval, GitHub also refuses the merge of the factory until a person gives it: the factory never approves.
- **In a private repository, the board may show the checks as `pending` even when they are green.** GitHub does
  not offer the *Checks* permission to fine-grained tokens, and a GitHub Actions run is a check. Look at the checks in
  the pull request, and merge there: the factory does not merge what it cannot see passing. In a public repository anyone can read them.

**Start a station with the key of its item,** and each one in a session of its own:

```text
/factory-implement SHOP-12
/factory-handoff SHOP-12
/factory-review SHOP-12
/factory-qa SHOP-12
/factory-merge SHOP-12
```

`implement` pushes its commits to `factory/shop-12` without asking, so that the CI runs before you are asked, except when
a commit changes the files of the CI. The pull request, its text, each answer and the review ask you, as any write
does. A review asks once, with every finding on the screen. It only comments: it never approves. When it ends with
`route: rework`, `/factory SHOP-12` goes back to `implement`; with `route: redescribe`, when only the text of the pull request is wrong, to `handoff`; when the change touches a business rule, a Bug goes back to `decide`.

`handoff` reads the diff and writes two texts, each with its own question. **The description** goes in the text of the pull request, in
a part between two marks that only this station rewrites: what changed by area, why, how to verify, the risks and how to
revert. What you or `implement` wrote there stays. **The brief for QA** goes in a comment of the pull request: what to
test, with which data, and what is out of scope. To have it on the issue, where QA may already look:

```yaml
stations:
  handoff: { with: { qaBrief: issue } }
```

The item goes to `review` when both are out. If one was refused or failed, the board keeps the item where it was and shows what
is missing. A batch with the description and no brief of the same commit is refused. A brief for a commit that is no longer the head of the pull request does not go out: run `handoff` again.

`review` then compares the description with the diff: a change the text does not tell, or a statement the diff contradicts, holds the merge.

`qa` tests the commit the review let through. It writes a plan first, with one item for each acceptance criterion and each area at risk of the
brief; then runs the project's suites and the other items; and publishes **one report** in the pull request, with the evidence of what
failed, of what was seen on a screen and, in a Bug, of its reproduction before and after. It writes no test: a criterion no automated
test covers is a finding. With `route: defect` the item goes back to `implement`; with `route: rebrief`, when only the text is wrong, to
`handoff`. The working folder has to be at the commit of the report, and the station asks you to put it there. A report about a commit that is not the head of the pull request, or that its last
review sent back, is refused. The plant says what to run:

```yaml
stations:
  qa: { with: { suites: "npm test, npm run e2e", tools: "Playwright", accounts: "SHOP_TEST_USER, SHOP_TEST_PASSWORD" } }
```

`accounts` has names of variables, never a value. With `qaReport: issue` the report goes to the issue, and then `qa-report` needs a status in
the tracker instead of a place in the pull request. The factory does not check that one before a merge.

**What the session cannot do.** In a station that has the repository, `git commit`, `git push`, `gh pr merge` and the like are
refused in the shell, and so is the edit of the factory's own files. Reading (`git diff`, `gh pr view`) works. Outside a
station, a `git push` asks. The guard reads the command, so a program that writes by itself, such as a script of the project,
is not seen; what holds there is the token and the protection of the base branch.

**The keys and the shell.** The hook takes the variables with the keys out of each command the agent runs. In PowerShell, outside auto
mode, Claude Code then asks about **every** command. If that gets in the way, `hideKeys: false` in the forge target turns it
off, and any program the agent runs can read the keys. A PowerShell command that starts with `param()` or `using` does not work with
`hideKeys` on: put it in a script file.

**When something stops halfway:**

- **A review that stopped leaves a draft** on GitHub that only the owner of the token sees. Until it goes on
  (`/factory-review` again) or you discard it on the page, GitHub refuses other comments of that account.
- **A draft review of yours** on the same pull request holds the factory's back: send it or discard it first.
- **`implement` that gave the issue back** (`route: rethink-change`) does not end the session's station. Open another session
  for `decide`.
- **A commit you made by hand on the item's branch** is pushed by hand too. The next `implement` takes it up.

### Where a station tests

`environment` says where a station works and the only hosts its commands may reach:

```yaml
stations:
  qa:
    environment: { name: staging, hosts: [staging.shop.example] }
```

- **`name`** is `local`, `preview` or `staging`. `production` is refused (`production-scope`).
- **`hosts`** are exact names: a star, an address, a port or `localhost` is refused (`scope-too-wide`). `preview` and `staging` need at least one
  (`missing-hosts`).
- **`local` without `hosts`** is only told to the agent, and nothing limits the network. With `hosts`, even an empty list, the limit below holds.

With `hosts`, `workcell apply` writes a settings file for that station, and the station only starts in a session opened with it:

```bash
claude --settings .claude/factory/scopes/qa.json
```

In that session, the sandbox of Claude Code refuses any other host to the commands of the shell, without asking, and the web tools are off. In
another session, the factory refuses the station and shows this command. It does the same when your settings or the project's open the
sandbox: `excludedCommands` in any of them, or, in yours, `allowedDomains` or a `WebFetch(domain:…)` rule. After changing the hosts, run `apply` and open another session.

**What it does not cover:**

- **Native Windows has no such sandbox:** Claude Code refuses to start. Use WSL2, or `local` without `hosts`.
- **MCP servers do not go through the sandbox,** such as one that drives a browser. Limit those in their own settings.
- **On Linux and WSL2, each command has its own `localhost`:** start the server and run the test in the same command.
- **The settings your organization installs** are not looked at.

### When the factory may merge

The station `merge` prepares the merge of a reviewed pull request, and **you confirm each one**, at that moment: no
approval given before counts, and nothing in the plant turns the question off. Before asking, the factory checks seven
conditions about the commit at the head of the pull request. One that does not hold refuses the merge, with what was
found, and nobody can approve around it. You can still merge on GitHub, and the next read of the pull request takes the item to
`merged` all the same, if it went to `base`.

| Condition | What usually solves it |
|---|---|
| the pull request is open, is not a draft, goes to `base`, and was read after its review and after the batch of the merge | mark the draft as ready on GitHub: the factory does not. A plant with `change` in `pullRequest: ready` opens it ready |
| the factory reviewed this commit, and the last review has no `route` back nor a finding above `low` | fix what it found in `/factory-implement`, and `/factory-review` again after each push |
| the review came from a session that did not make the change | a new session for each station |
| `qa` reported on this commit, after its last review, with no `route` back (only in a plant with `qa-report` in the pull request) | `/factory-qa`; after a new review, once more |
| there are checks on this commit, they pass, and they were read after the batch of the merge | wait for them, and read them and the pull request again |
| every changed path has low impact | nothing: a person merges |
| the commit and the base are in your clone, and there is a change between them | `/factory-implement` brings them |

- **The session of the review.** `/factory-review` warns when its session made the change: the review is useful, but does not
  count. Neither does one from a copy of a conversation (`/branch`, `--fork-session`), one published by a subagent, or
  one published in a session that did not write it. A commit made by hand has no known session, so that merge is yours.
- **The impact** is declared by path, in `low`, `medium` and `high`, and only `low` can be merged. A path in no level is `high`, so
  without `impact` the factory never merges. The files of the factory and the ones GitHub obeys (`.github/**`) are always `high`. The levels
  that count are the ones on the base branch, so a pull request cannot lower its own.
- **In a private repository** the token usually cannot read the checks of the CI, and then the merge is always yours, on GitHub.
- **After you merge on GitHub,** `/factory-merge` moves the status of the issue in the tracker, with only that write to confirm. It matters
  only if your plant gives `merged` a status there: `merged: { lives: { jira: { status: Done }, code: { pullRequest: merged } } }`.

What the record proves is that two sessions took part, not that the review was good: it is a file on your computer. That is why a
person confirms, and why the protection of the base branch stays on.

### Generate, validate, and check

```bash
workcell validate     # configuration, preset, machines, and invariants
workcell plan         # what apply would change, with a diff
workcell apply        # generates the files and the lockfile
workcell plan --check # in CI: fails if a generated file was edited by hand
```

`apply` generates `.claude/skills/factory-*` and `/factory`, the inspectors in `.claude/agents/`,
the hooks and the board server (`.claude/factory/board.mjs`) in `.claude/factory/`,
`docs/agents/issue-tracker.md`, the plant graph in `docs/agents/factory-graph.md` (from `schemaVersion` 4), the
vendored external skills, and `factory/factory.lock.json`. In
files that also contain hand-written content (`.claude/settings.json`, `.mcp.json`, `CLAUDE.md`,
`.gitignore`), it only touches its own keys or block. Commit everything: people who only use the
factory do not need the CLI.

Do not edit generated files. To change an inspector, edit the station in the preset
(`inspection.checks` and its contract) or swap the machine; the next `apply` regenerates them, and
session start warns if anything was edited by hand.

### The plant graph

`workcell plan` ends with the plant drawn as a Mermaid graph: the origin, each line with its
stations in order, and the product each station delivers. `workcell plan --json` gives the same
graph as `graph.nodes` (kinds `origin`, `line`, `station`, `product`) and `graph.edges` (`feeds`,
`starts`, `delivers`, `receives`, `ends`). From `schemaVersion` 4, `apply` also writes it to
`docs/agents/factory-graph.md`, which goes into the lockfile and `plan --check` like every
generated file; plants on 1, 2 and 3 get the graph from `plan` only, so their files do not change.

On a plant on 4, `validate` also checks the chain the graph draws:

- **`product-without-origin`:** a line's first station receives a product that nothing outside the
  line delivers. The origin brings an issue with no product yet (`receives: []`), so nothing starts
  the line.
- **`implicit-line-dependency`:** a line's first station receives the product of another line. A
  line that takes another line's product has to declare it, which a later version brings.
- **`line-without-final-product`:** a station takes the line's product back after a later station
  delivers it, so the line never ends in it.
- **`undeclared-cycle`:** a station receives what a later station of the same line delivers, so the
  issue can go back. A station that receives what it delivers itself, like `decide`, keeps the
  product and is not a loop. A way back that is meant is declared as a loop (below).

A line can split after its last station into **routes**, and declare **loops** back to an earlier
station. Both are chosen by the `route` field of the product the station delivers: the station's
comment ends with a `route: <name>` line, which the person approves with the rest of the batch, and
`/factory` follows it.

```yaml
lines:
  bug:
    type: Bug
    stations: [diagnose, decide]
    delivers: ready
    routes:
      direct: { delivers: ready }                          # the line ends at decide
      spec: { stations: [spec], delivers: specified }      # goes on to spec
    loops:
      rework: { from: review, to: decide }                 # e.g., when review exists (issue #76)
```

A route's first station enters through the route, so it does not list the product the line splits
on in `receives`. The checks: a route delivers what its last station does
(`route-delivers-mismatch`); its stations are not already in the line (`broken-route`); a route
and a loop never share a name (`duplicate-route`); a loop goes back to a station that takes what
the later one delivers (`broken-loop`); and, on a plant on 4, every route ends in its final product
(`route-without-final-product`): no station of the line takes that product on, unless a loop says
so.

A line may start at a station that receives only what one of its loops brings back: the issue enters
new, and in that product on the way back.

A loop with `early: true` leaves its station **before** the delivery, for when the work shows that the
issue should not go on from there:

```yaml
    loops:
      rethink: { from: implement, to: decide, early: true }
```

The station's batch then has only comments on the issue, the last one ending with `route: rethink`. The
issue keeps its status, and `/factory` takes it to `decide` because of that comment. So `decide` does not
have to receive what `implement` delivers, but `implement` has to list `add_comment` in `writes`
(`broken-loop`). To go back after the delivery too, declare another loop, without `early`.

The graph of the example preset with its `compat/1.3.0-products.yaml` plant. The final products,
`ready` and `specified` (where the bug line's `spec` route ends), have the thick border; a line whose issue type the target does not
have in `issueTypes` is dashed and gets no edge from the origin. The bug line splits after
`decide`: each route is an arrow with its name, and a loop would be a dotted one (with `(early)` after the
name when it leaves before the delivery).

```mermaid
flowchart LR
  o_jira(["jira · manual"])
  p_refined[/"refined"/]
  p_mapped[/"mapped"/]
  p_specified[/"specified"/]
  p_ready[/"ready"/]
  subgraph l_story ["story · Story"]
    s_story__refine["refine"]
    s_story__spec["spec"]
    s_story__tickets["tickets"]
  end
  subgraph l_epic ["epic · Epic"]
    s_epic__map["map"]
    s_epic__spec["spec"]
    s_epic__tickets["tickets"]
  end
  subgraph l_bug ["bug · Bug"]
    s_bug__diagnose["diagnose"]
    s_bug__decide["decide"]
    s_bug__spec["spec"]
  end
  o_jira --> s_story__refine
  s_story__refine --> p_refined
  p_refined --> s_story__spec
  s_story__spec --> p_specified
  p_specified --> s_story__tickets
  s_story__tickets --> p_ready
  o_jira --> s_epic__map
  s_epic__map --> p_mapped
  p_mapped --> s_epic__spec
  s_epic__spec --> p_specified
  p_specified --> s_epic__tickets
  s_epic__tickets --> p_ready
  o_jira --> s_bug__diagnose
  s_bug__diagnose --> p_ready
  p_ready --> s_bug__decide
  s_bug__decide --> p_ready
  s_bug__decide -->|direct| p_ready
  s_bug__decide -->|spec| s_bug__spec
  s_bug__spec --> p_specified
  classDef final stroke-width:3px
  class p_specified,p_ready final
```

### Swapping a station's machine

A machine is a skill, model and effort, operator, and permissions. Pick one from the preset catalog
by name, or create one in `factory/machines/<name>.md`:

```markdown
---
station: tickets
version: 1.0.0
tooling: { pack: mattpocock, skill: to-tickets }
engine: { model: haiku, effort: medium }
operator: claude-code
can: [create_subtask, link_issues, add_comment, transition_issue]
---
Breaks the spec into vertical slices using the to-tickets skill on haiku.
```

`tooling` may be left out: then the text of the machine is all it follows. It may also be a list, for a machine that works in steps, each with its
skill, and `{ preset: <name> }` is a skill the preset brings in `skills/<name>/`.

Update `stations.tickets.machine`, run `apply`, and only that station's files change. Before
opening a PR, compare on the bench (`claude -p` runs without an MCP server; nothing goes to the
tracker):

```bash
workcell bench tickets --machine tickets-haiku --runs 3
```

The report shows, for each case, how many runs passed each inspection check and each expected
outcome. It costs tokens: `refine`, with 3 cases and 1 run, cost US$ 1.56.

### Updating the preset and external skill packs

```bash
workcell update preset            # highest published version of the preset
workcell update preset --to 1.1.0
workcell update mattpocock        # only with a local-folder preset
```

`update` changes only the version in the file, regenerates the files, and shows the diff for each
used skill and dependency. If the new version renames or removes a skill that a machine uses, it
points out the machine and reverts the change. Review the diff, run the bench for affected
stations, and open the PR.

A MINOR or PATCH version of a preset accepts the previous version's configuration unchanged. A
deprecated station keeps working, with a warning stating in which version it will be removed and
what replaces it.

## Changing the line

The preset is the blueprint: it defines the products, the lines, the stations, the inspections, and
each station's contract. `factory.yaml` cannot change any of those (validation rejects `lines`,
`routes`, `inspection`, `receives`, `delivers`, `accepts`, `produces`, `writes`, and any station not
in the preset). To change the structure, there are three paths:

1. **Ask the preset maintainers:** open a PR in your team's preset repository. It applies to every
   project using that preset on the next release.
2. **Install a fork of the preset:** `preset.uses: "git+https://github.com/<org>/<fork>.git#v1.0.0"`.
   The fork follows the same format and passes the same validation.
3. **Create a local preset:** `preset.uses: ./factory/preset`, inside a folder of your own project.

## Maintaining the preset

A preset is pure data: `preset.yaml`, `stations/`, `machines/`, `bench/`, and `compat/`. The format
is specified in [contracts/preset.md](specs/004-fabrica-primeiro-corte/contracts/preset.md), with the
products and lines of `presetSchema: 2` in
[007/contracts/preset.md](specs/007-plant-products/contracts/preset.md):

```yaml
presetSchema: 2
products:            # the order is the order of the board columns
  refined: { description: "A story with testable criteria" }
  ready: { description: "Work ready for development" }
lines:               # one per issue type; delivers is the last station's product
  story: { type: Story, stations: [refine, tickets], delivers: ready }
```

A station declares `receives` and `delivers` (`accepts` and `produces` in `presetSchema: 1`, which
is still read). `validate` refuses a line whose last station delivers another product
(`line-delivers-mismatch`) and two lines for one type (`duplicate-line`), and warns about a product
no station delivers or receives (`unused-product`). Moving a preset from 1 to 2 with the same products
and stations is a MINOR: `preset-check` compares what the engine reads, not the files, and every
plant from `schemaVersion` 1 to 4 works with either.

- **Bench:** at least three cases per station under `bench/<station>/`, with no real customer data.
  A case may have code: `repo` is the base, `change` a second commit on the item's branch (`null`
  deletes a file), and `pullRequest` the text of its pull request (`title`, `body`, and optionally
  `checks`, which is `pending`, `passing` or `failing`, and `reviews`). In a case with `repo` or `change`
  the judge also reads the `git diff` of the folder against `repo`: the change of the case and whatever
  the machine changed.
- **Compatibility:** `compat/` keeps one sample `factory.yaml` per published version.
  `workcell preset-check --dir presets/example --previous <published version>` verifies that the new
  version accepts all of them and obeys semver rules: MINOR and PATCH cannot drop a station, product,
  or write; a station can only be removed in a MAJOR, after being deprecated in a MINOR.
- **Version:** bump `package.json` and `preset.yaml` together. Your preset's CI can publish to the
  registry when the version changes; run `workcell preset-check` first against the previous version.

### An adapter for another tracker

A preset can bring the adapter of a tracker the engine does not know, as data:

```text
adapters/acme/
  adapter.yaml       # tools, argument rules, class, calls and reads
  doc.en.md          # the template of docs/agents/issue-tracker.md
  doc.pt-BR.md
```

The folder name is the `type` a plant uses in `targets.<name>`, and cannot be a built-in one. The
format is in [contracts/adapter.md](specs/008-declarative-adapter/contracts/adapter.md); the
[GitHub adapter](../src/tracker/adapters/github/adapter.yaml) is a complete example. Set `motor` in
`preset.yaml` to the first engine version that reads `adapters/`.

- **Every operation has a class.** A tracker write is `external` (inspection, approval and stamp) or
  `irreversible` (the person confirms in chat every time), never less, and neither the preset's
  stations nor the plant can change it.
- **The reads run with no approval.** List the exact tools in `reads.tools`; a pattern is refused.
  `workcell validate` and `workcell plan` show the list to whoever uses the preset (`preset-reads`).
  The engine only knows a tool by its name, so check that each one really only reads.
- **`reads.access` is optional:** the read `workcell doctor` runs to check the key. Without it, the
  doctor says nothing about this target's access.
- **`server.urlQueryHeaders` is optional:** for a server that also takes a `urlQuery` parameter in a
  header, and where the header wins. `apply` writes the header with the values of the address. An older
  engine ignores the field without a warning, so set `motor` to the first version that reads it.
- **`workcell preset-check`** also checks the adapters no `compat/` plant uses, and runs sample writes
  through each one: a call that the hook would refuse, or that leaves out an approved field, is
  `adapter-not-conformant`. With `--previous`, removing an adapter or an operation, or lowering a
  class or an `approval: ask` to the board's approval, needs a MAJOR, and a new read is always listed (`adapter-reads-added`).
- **`workcell apply`** copies what runs into `.claude/factory/adapters/<type>.json`, and the lockfile
  records the adapter. Commit both; a new version of the adapter reaches the project only by `apply`.

## Distribution

The engine ships on npm as `workcell`, in a single bundled file with the board, hooks, and
installer embedded (see [Installing workcell](#installing-workcell)). Engine upgrades reach a
project only via PR: bump the version in `package.json`, run `workcell apply`, and commit both
together. The preset belongs to your team: publish it to your npm registry (`@scope/name@x.y.z`),
in a tagged git repository (`git+https://…#v1.0.0`), or keep it in a project folder (`./path`). In
each project's CI, `workcell plan --check` fails if a generated file was edited by hand; in the
preset's CI, `workcell preset-check` checks semver rules before publishing.

A factory runs on the published engine, never on a working tree: pin `workcell` with an exact
version in `devDependencies` (`"workcell": "0.43.1"`, no `^` or `~`) and call it through the
installed package (`npx workcell`). `workcell doctor` warns with `engine-mismatch` when the engine
running is a working tree (a clone of workcell, even with the same version), is not the copy in the
project's `node_modules`, or is not the version recorded in the lockfile. Updating the engine is a PR
like any other: bump the version, run `workcell apply`, and commit both. The factory of the workcell
repository follows the same rule, so a broken engine change cannot break the line that fixes it.
There, call it with `npm run factory -- <command>` (for example, `npm run factory -- plan --check`):
in a repository whose own package is `workcell`, `npx workcell` runs the local build.

## Accepted risk

With the installer, the project's source code ends up on the computers of product folks, who may not
treat it with the same care as dev and QA. The direction is to move the product/discovery stations
to a service that holds code access instead of each person's computer.

### What board approval guarantees

Board approval relies on one thing: the model does not write your chat messages. The factory only
counts a line that it finds in the transcript as a message of yours, and it looks for the message
again before using the approval. So `board.mjs` cannot approve in your name, and a line written by the
model, a tool, or a subagent, or inside an issue, does not count.

This makes an approval harder to forge. It is **not a guarantee against a program that runs as your
user** on your computer: it can do what you can. The ways that remain:

- **Forge the conversation:** add a fake message to the real transcript, or a fake session file to the
  real conversations folder.
- **Write straight to the board files**, for example an approval that points to any message you sent.
- **Change the conversations folder:** start Claude Code with a `CLAUDE_CONFIG_DIR` that points to an
  invented folder. The hooks of that session trust that folder.
- **Type for you:** a script that drives an interactive terminal and sends the line looks like you.
- **Skip the factory:** change the generated hooks, or call the target directly with your key.

The hooks program, `.claude/factory/hooks.mjs`, can also be called by hand with invented input:

- It can spend or withdraw an approval, or discard a line still to be confirmed. The effect is that the
  factory asks again.
- With an invented conversations folder, it can confirm a false approval. The board may show it as
  approved, but the write still asks: the session's own hook looks again, in its own folder.
- With the same trick, it can close a write as synced by hand. **This one is not checked again:** the
  board stops offering a write that never reached the target.
- With an invented tool result (`PostToolUse`), it can mark a write as pushed and spend its approval.
  The effect is the same: the write is closed without being at the target.

If a write shows as pushed or synced by hand and you do not recognize it, check the target. If it is
not there, run the station again to record a new batch.

The generated `settings.json` adds one more barrier, in `permissions.deny`. It blocks shell commands
that call `board.mjs` with `command`, `reserve`, or `result`, or that name the board folder or the
station state (`.claude/factory/state/`), and it blocks Write and Edit in those folders. These rules
match text: a command built another way still passes. **They cover `board.mjs` and do not cover
`hooks.mjs`:** no factory rule stops a shell command that calls it directly.

That is why issue text is treated as data, never as instructions. A prompt injection in an issue that
tries to approve itself hits these defenses, not a hard guarantee.

**Recommendation: one key per person at the target.** Do not share one key among the team. With a key
for each person, the target records which user made each write, and you can revoke one key without
stopping the others. The key identifies the user, but it **does not tell the person from the model**:
Claude writes with the same key you do.
