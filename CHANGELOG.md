# Changelog

As versões seguem o [versionamento semântico](https://semver.org/lang/pt-BR/). Enquanto o motor
estiver na 0.x, uma MINOR pode trazer mudança incompatível; a configuração muda só com uma
`schemaVersion` nova e o `workcell migrate`.

## Unreleased

- The board's command line no longer approves, marks as synced by hand, uses an approval or records a
  result (#133). `board.mjs reserve` and `board.mjs result` always refuse, and `board.mjs command` runs
  only the "Retiro o aval de" lines. The refusal says why and how to go on in the conversation.
  The generated `permissions.deny` now covers `result` too.
- An "Aprovo subir" line sent in the conversation is now received first, and becomes an approval only
  when the next write finds the person's message in the session's transcript (#135). What you send does
  not change. When the message cannot be confirmed, the write asks, with the reason. A board approval
  given before this update does not say which message gave it, so its write asks again.
- Each "Aprovo subir" line of a message now counts only once: the same message sent to the hook again is
  refused, even after the approval was used or withdrawn (#136). "Retiro o aval de" also removes the lines
  still to be confirmed, and works without your name in `factory/local.yaml`.
- Before using an approval, the hook looks for its message again in the transcript of the session that
  gave it (#136), so one confirmed against an invented conversations folder asks instead. An approval
  whose conversation was deleted asks again.
- An "Aprovo subir" line is also confirmed at the end of the turn, with no station active, and, when the
  turn was interrupted, on the next message you send, before its own lines (#137). A line still not
  confirmed by then is discarded, and the factory says why and how to approve.
- A "Sincronizei à mão" line sent in the conversation now goes through the same two steps (#138): the write
  is closed, with the key, only when your message is confirmed, and each message counts once. While such a
  line waits, the write asks even with a board approval; once it is confirmed, the write is refused, so that
  it is not done twice. Two different keys for the same write in one message are both refused. The
  `mark_synced` tool works as before.
- The board shows a line that is still to be confirmed (#139): `pending`, `open_board` and the screen say when
  it was sent and how to go on, and do not show the write as approved. An approval that does not say which
  message gave it no longer shows as approved either. Both can be withdrawn on the screen.
- When a write discards a line sent for another target of the same item, because its text changed, the person
  is told (#139).
- The guide, in English and in Portuguese, explains the two steps of a board line, why a line may not count, and
  what the board approval guarantees and what it does not; it recommends one key per person at the target (#140).
  The glossary has the new terms.
- A board line typed with different capital letters is refused with the reason, instead of being ignored (#140).
- The adapter format has a new kind, `forge` (#153, spec 009): a preset can describe how the factory opens,
  updates, reviews and merges a pull request, and which answers it reads. The engine brings `github-forge`.
  `preset-check` runs a conformance suite on it and lists, in the new `preset-forge` warning, what only a person
  can check. **No plant can use it yet:** `validate` still refuses a target of a forge, until its guards exist.
- The package has `factory-repo`, the engine's MCP server for git (#159, spec 009): it checks out an item's branch,
  commits only the files asked for and pushes only what the factory committed, never with force. It takes no
  branch, remote or option of git from the agent. **No factory gets it yet**: `apply` does not write it.
- On Windows, the session start check no longer runs a `git.exe` that is in the project's folder (#159). It takes
  the installed git from `PATH`, skipping relative entries and folders inside the project. A git that exists only
  inside the project is not used.
- For preset authors (#155): a loop of a line may have `early: true`, to send the issue back **before** the
  station delivers, with only a comment. `to` does not have to receive the product, and `from` has to list
  `add_comment` in `writes`. The graph and the generated skills say it. A preset without it generates the same texts.
- A line may start at a station that receives only what one of its own loops brings back (#155).
- A bench case may have `change`, a second commit on top of `repo`, and `pullRequest`, given as text (#155). In a
  case with code, the judge now also gets the `git diff` against `repo`, including what the machine changed. This
  also applies to the cases that already had `repo`, so their results may change. A case file inside a `.git`
  folder is refused.
- The engine can now tell what a shell command does to the repository and to the forge (#154): it only reads,
  changes the local repository, may write to the remote, or cannot be understood. It reads Bash and
  PowerShell, chained commands and the ones inside `bash -c` or `sudo`, and a command that only quotes
  `git push` is not a push. Nothing uses it yet: the hook will, in a plant with a forge target (spec 009).
  The generated `permissions.deny` does not change.
- The board knows the writes of a forge (#161, spec 009): a batch may open and update a pull request, publish a
  review with each finding on its line, answer a comment and merge. Each write goes only to the target of its
  kind, and the item shows its branch, its pull request, and the checks with their commit. A review on GitHub is
  published by steps, never touches a draft review of the person's, and goes on from where it stopped. **No plant can
  use it yet:** `validate` still refuses a target of a forge, and the board of such a plant does not open. A
  factory without a forge has nothing to change.
- The files `apply` writes in `.claude/factory/` are smaller: `hooks.mjs` lost about 120 KB and no longer
  carries messages that only the command line uses (#161).
- The plant has a second kind of target, the forge (#165, spec 009): `validate` checks its repository, base, branch
  pattern, impact levels and the places of the products in the pull request, and refuses an operation a machine or a
  station has without a target that can do it. The generators know what to write for such a plant: the forge in the
  manifest, `factory-repo` and the forge's server in `.mcp.json`, the permission rules, `docs/agents/forge.md` and
  the calls in the skills. `doctor` checks git and the address of `origin`. **No plant can use it yet:** outside
  the engine's tests `validate` refuses a target of a forge, with the reason. A factory without a forge generates the
  same files, except for the engine's bundles and the hooks' messages in the manifest.
- **A plant can have a forge** (#168, spec 009): `validate` no longer refuses it, and the hooks guard it. In such
  a plant:
  - a station that uses the repository starts with the key of its item (`/factory-implement SHOP-12`), and only
    works on that item;
  - a push of a commit the factory made goes without asking, except when it changes what the CI runs;
  - a pull request or a review goes out only as the board has it, for the commit that is on the remote. A review
    asks once, with every finding on the screen;
  - in a station, a shell command that writes with git or to the forge is refused, and so is the edit of a file that holds
    the factory's guards. Outside, a `git push` or a write to the forge asks;
  - the variables with the keys are removed from the environment of each command. In PowerShell, outside auto mode, this
    makes Claude Code ask about every command; `hideKeys: false` in the forge target turns it off, and leaves the keys
    visible to any program the agent runs;
  - a merge goes out only under the conditions described below.

  A factory without a forge generates the same files, except for the engine's bundles and the hooks' messages in the
  manifest.
- **A preset that goes up to the pull request,** `presets/sdlc` (#170, spec 009): the lines of the example
  preset plus `implement`, `review` and `merge`. A ticket, or a Bug that `decide` sent by `route: direct`, becomes a draft pull
  request and then a review; `route: rework` takes it back to `implement`, and a change that touches a business rule takes a Bug
  back to `decide`. It needs engine 0.44.0 and a plant with a forge. The guide has a new section, "Pull requests and reviews",
  with the plant, the permissions of the token and what to do when something stops halfway. `presets/example` does not change.
- `factory-repo` has one more read, `branch_diff` (#170): the diff of a commit of the item against the base, in pieces when
  it is long. The inspectors use it, since they have no shell and the pull request may not exist yet.
- **The factory can merge a pull request, and a person confirms each one** (#172, spec 009). The hook refuses it, naming what is
  missing, unless the pull request is open and not a draft, the factory reviewed that commit in a session that did not make the
  change and found nothing above `low`, its checks pass, every changed path has low `impact`, and git has the change. The pull request and the checks
  are read again once the merge is on the board, so the question shows the base of now. No approval goes around a condition; a
  person can still merge in the forge. The new read `merge_check` of `factory-repo` shows the same conditions, and the station
  `merge` of `presets/sdlc` uses both. Where the token cannot read the checks, as may happen in a private repository, the merge
  stays with a person, in the forge.
- `pullRequest: merged` is now a place for a product (#172). The item enters it when the factory merges, or when the board first reads
  a pull request a person merged into the base. In a plant that gives `merged` a status in the tracker, `/factory-merge` after
  that moves only the issue.
- `/factory-review` warns when its session made the change, or is a copy of a conversation: that review does not count for a
  merge (#172).
- For preset authors (#172): `tooling` is optional in a machine that has a text of its own.
- The part of the engine that knows Claude Code can now start a run without a session and read its result (#78, spec 010):
  nobody is asked, only the servers of that run connect, and it refuses to start without the factory's hooks or a spending
  limit. **Only `workcell bench` goes through it today,** with the same call as before; no command runs a line without a
  session yet. In `bench`, an output that does not say it is a success now counts as a failure of the run, with the reason.
- **The preset `presets/sdlc` has a station `handoff`** between `implement` and `review` (#91). It reads the diff and writes the description
  of the pull request, in a part of its text that only this station rewrites, and a brief for QA, in a comment of the pull
  request or, with `qaBrief: issue`, of the issue. The item goes on only when both are out and about the same commit, and a brief for a commit that is no
  longer the head of the pull request is held. `review` now compares the description with the diff: a change it does not
  mention, or a statement the diff contradicts, is a finding that holds the merge. When only the text is wrong, the new loop
  `redescribe` goes back to `handoff`; `rework` goes through it again. The session that described the change does not count
  as another session for the merge.
- `pullRequest: description` is now a place for a product (#91): a part of the text of the pull request, written by
  `update_pull_request` and delivered when a comment about the same commit is out too, if the station writes comments.
- `github-forge` can comment on a pull request (#91). The `mcpUrl` of a GitHub forge now needs `&tools=add_issue_comment`, which
  `validate` asks for and `apply` sends in the `X-MCP-Tools` header.
- **The preset `presets/sdlc` has a station `qa`** between `review` and `merge` (#92). It writes a test plan from the ticket and the brief,
  runs the project's suites and the other items, and publishes one report in the pull request, with evidence. It writes no test: a criterion
  without an automated one goes back to `implement` by the new loop `defect`, and a wrong text goes to `handoff` by `rebrief`. A plant
  that uses this preset declares the new product: `qa-report: { lives: { code: { pullRequest: comment } } }`.
- `pullRequest: comment` is now a place for a product (#92): a comment of the pull request, about its head and about a commit the last review did
  not send back. In a plant with one, the merge has a seventh condition: the last report of the commit exists, came after its review, and sends nothing back.
- **`stations.<id>.environment`** says where a station tests and the only hosts its commands may reach (#92). With `hosts`, `apply` writes
  `.claude/factory/scopes/<station>.json`, and the station only starts in a session opened with that file, whose sandbox refuses any
  other host. `production` and anything wider than an exact host are refused. MCP servers are not covered, and native Windows has no such sandbox.
- For preset authors (#92): `tooling` may be a list of skills, one for each step of the machine, and `{ preset: <name> }` is a skill of the preset's own
  `skills/` folder.

## 0.43.1

A fix for GitHub factories opened in the Claude desktop app (#129). Factories on other trackers have
nothing to change.

### To update an existing factory

These steps start from 0.43.0.

1. Pin the new engine: `"workcell": "0.43.1"` in `devDependencies` (no `^` or `~`), then `npm install`.
2. Run `workcell apply` and commit the generated files with the lockfile. In a GitHub factory,
   `.mcp.json` gains the `X-MCP-Features` header.
3. Open a new session, so that Claude Code reads the new `.mcp.json`.

### GitHub writes in the Claude desktop app

- In a GitHub factory opened in the Claude desktop app, the tools that change the description and the
  status (`update_issue_body`, `update_issue_labels`) were missing, so those writes could not be done.
  The app sends its own `X-MCP-Features` header, and in GitHub's MCP server the header replaces the
  `?features=` of the address. The generated `.mcp.json` now sends the features of `mcpUrl` in that
  header too.
- An adapter in a preset can do the same with the optional `server.urlQueryHeaders`. An adapter without it
  generates the same `.mcp.json` as before. An older engine ignores the field without a warning, so a
  preset that uses it should raise `motor`.

## 0.43.0

Plant `schemaVersion` 4 with targets, origins and products (issue #73), the plant graph with routes and
loops (issues #105 and #106), trackers as data that a preset can bring (issues #111, #112 and #113), the
doctor checking a GitHub target through its MCP server (issue #117), and the `gh` rules that no longer
refuse a text that only quotes the command (issue #125). A factory on `schemaVersion` 3 keeps working as
it is.

### To update an existing factory

These steps start from 0.42.0.

1. If something you automate reads the diagnostic code `unknown-type` for a tracker's type, it is now
   `unknown-tracker`.
2. Pin the new engine: `"workcell": "0.43.0"` in `devDependencies` (no `^` or `~`), then `npm ci`.
3. Run `workcell apply` and commit the generated files with the lockfile. It changes the two bundles
   and `manifest.json` in `.claude/factory/` and, in a GitHub factory, `permissions.deny` in
   `.claude/settings.json`.
4. Optional: move the plant to `schemaVersion` 4 with `workcell migrate` and `workcell apply`, as in
   "Updating a factory to `schemaVersion` 4" below. Until then `validate` shows the `old-schema` warning.
5. Optional: a factory whose `factory/preset` came from `presets/example` 1.2.0 can copy 1.3.0. It needs
   engine 0.43.0. A Bug can now go on to `spec` after `decide`, so in Jira the status of `specified` has
   to exist in the workflow of Bugs too.
6. In a GitHub factory, run `workcell doctor`: it now opens the MCP server with your key and says whether
   the repository can be read.

### A text that quotes `gh issue` is not refused (issue #125)

- In a GitHub factory, the generated `settings.json` refused any shell command with `gh issue` or
  `gh api` in its text: a commit message, a `grep`, a comment in `gh pr comment --body`. The rules now
  start at the program that runs: `gh` itself, by its path, as `gh.exe`, or through a program that runs
  another command (`bash -c`, `cmd /c`, `xargs`, `sudo`, `env`, `find -exec` and others, also by their
  path, and PowerShell's `&`, `iex` and `Invoke-Expression`). A quoted path
  (`"C:\Program Files\GitHub CLI\gh.exe" issue`), which passed before, is refused. A script run by its
  relative path (`./scripts/lint.sh "gh issue"`) only quotes the text and runs.
- A program that runs commands and is not in that list, such as `docker exec`, `ssh`, `node -e` or
  `python -c`, is no longer covered. The rules are still a defense by text, not a boundary.
- Run `workcell apply` after updating: it rewrites `permissions.deny` in `settings.json`.

### The doctor checks the target's MCP server and the access to it (issue #117)

Part of #83. For a GitHub Issues target, `workcell doctor` opens the MCP server a session would open
and reads the configured `repository` through it. Nothing changes at session start, nor for Jira.

- New codes: `target-key-not-sent`, `target-key-refused` and `target-not-readable` (errors), `target-server-unreachable`
  (error for an invalid address or a refused request, warning when nothing answers in MCP) and
  `target-not-checked` (warning, with the reason). What cannot be checked is never reported as fine,
  and the key is never printed.
- The adapter file takes an optional `reads.access`: the test read and the errors that mean the key
  does not reach the target. A preset adapter can have it too, and is then checked the same way.

### Adapters in the preset (issue #113)

Part 2c of #108, on [contracts/preset.md](docs/specs/008-declarative-adapter/contracts/preset.md).
A preset can now bring the tracker the factory writes to, with no new engine version. A Jira or
GitHub factory keeps its files; only the engine's bundles and the manifest's `messages` change.

- **`adapters/<type>/` in the preset:** an `adapter.yaml` in the format of the built-in ones, with
  `doc.en.md` and `doc.pt-BR.md`. A target's `type` is a built-in adapter or one of these. The type,
  `repository`, the `mcpUrl` query and the word for a product's place are checked after the preset is
  loaded, so an unknown type is now `unknown-tracker`, with what the engine and the preset have,
  instead of `unknown-type`. A preset cannot replace a built-in type (`adapter-shadows-builtin`).
- **What an adapter may read is bounded.** Its reads run with no approval, so the engine allows
  exactly the tools it lists: no pattern (`preset-read-pattern`), and no tool of a write
  (`read-tool-is-operation`). `validate`, `plan` and `apply` list them in the warning `preset-reads`.
  A built-in adapter's pattern is checked too (`read-tool-outside-pattern`,
  `read-pattern-matches-operation`).
- **A station's write the target's adapter does not map** is `unmapped-operation`. A plant cannot
  change operations: `targets.<name>.operations` is `plant-operations-reserved`.
- **Generated:** `apply` writes `.claude/factory/adapters/<type>.json`, the copy the board and the
  hooks run on, and the lockfile records the adapter's folder and hash in `adapters`. Both exist only
  for a preset adapter. The board stops with a message when the copy is missing or fails the checks.
- **`preset-check`** checks every adapter, used or not, and runs the conformance suite on it: sample
  writes go through the adapter's own calls and argument rules (`adapter-not-conformant`). With
  `--previous`, an adapter or operation removed, a class lowered, or an `approval: ask` turned back to
  the board's approval, needs a MAJOR (`adapter-removed`, `operation-removed`, `class-lowered`), and a new read is listed in any version
  (`adapter-reads-added`).
- **`migrate`** uses the place word of an adapter in a local preset; for a preset from npm or git with
  its own adapter, it writes `status`, and `validate` says the right word.
- **Fixed:** the board recognizes the stamp in the target's own format when it matches a write with
  its result. It only knew the `----` rule of Jira and GitHub.
- `permissions.allow` of a preset adapter frees the same reads as the hook and `preset-reads`: the
  listed tools and the role tools (issue, transitions, subtasks).
- A plant on `schemaVersion` 1 is read as before: it has no `repository` key, and its address is not
  checked against the adapter; `workcell migrate` brings both.

### The guards come from the operation's class (issue #112)

Part 2b of #108, on [contracts/guards.md](docs/specs/008-declarative-adapter/contracts/guards.md).
Nothing changes for a Jira or GitHub factory: every operation of theirs is `external` with the board
approval, which is what the hook already did.

- **The hook decides by the class** that `writeTools[tool]` carries in the manifest:
  - `local`: allowed when a station is active, its machine can do the operation and every argument
    passes its rule, closed by default; no inspection, stamp or person's approval, and never from the
    board. A station halted by inspection rejections is denied them too.
  - `external`: unchanged.
  - `irreversible`: as `external`, but never `allow`. A board approval is named in the reason and in
    the stamp (`aval de <person> (conversa) · aval do board de <by>`), not reserved, so a refused
    confirmation leaves it unused; with an argument the hook cannot check (the transition id), it is
    not named. An `external` operation with `approval: ask` gets the same.
  - A class the hook does not know is denied, not taken as `external`.
- **Generated:** an `irreversible` operation's tool goes in `permissions.ask` of `settings.json`. The
  manifest writes `class` only when it is not `external`, and `approval` only when it is not the class
  default, so the manifest of a Jira or GitHub factory keeps its `writeTools`.
- **The adapter is refused** with `operation-without-class`, `unknown-operation-class`,
  `class-below-floor` (every tracker write has the floor `external`), `irreversible-needs-approval`,
  `unknown-approval`, `tool-class-conflict` (two operations on one tool with another class, approval,
  `textField`, `jsonContainer` or `args`, whatever the order of their keys) and
  `content-rule-on-local`. The first two were `adapter-schema` before.
- The manifest's `messages` gain the new hook texts, so `apply` rewrites `manifest.json` besides the
  two bundles. Spec 008 (FR-014, SC-001, R9) now lists them as engine text that may change, like the
  bundles.

### Jira and GitHub as declarative adapters (issue #111)

Part 2a of #108, on [spec 008](docs/specs/008-declarative-adapter/spec.md). Nothing changes for a
factory in use.

- **The adapter is data.** Jira and GitHub are now `src/tracker/adapters/<type>/adapter.yaml`, with
  the document templates `doc.en.md` and `doc.pt-BR.md`, in the format of
  [contracts/adapter.md](docs/specs/008-declarative-adapter/contracts/adapter.md)
  (`adapterSchema: 1`): each write is an operation with its tool, argument rules, class, call template
  and refusals; the reads, the created key and the document are declared too. `src/tracker/declarative/`
  reads and checks the file and turns it into the same `TrackerAdapter` the rest of the engine uses.
  What stays code is the converters from the batch's HTML (`jira-markdown`, `jira-wiki`,
  `github-markdown`) and the check of each argument rule
  ([R4](docs/specs/008-declarative-adapter/research.md#r4-what-stays-code-and-the-decision-for-each-case)).
- **The same files.** For Jira and GitHub plants, `apply` writes the same skills, agents, settings,
  manifest and documents as 0.42.0. Only the engine's bundles (`.claude/factory/hooks.mjs`,
  `.claude/factory/board.mjs`) change, and the lockfile in their two hashes.
- The texts of the GitHub refusals and notes, and the two `issue-tracker.md` documents, moved from the
  engine's catalog into the adapters, unchanged.

### The plant graph, part 2: routes and loops (issue #106)

On top of part 1 ([spec 007, research R16 to R19](docs/specs/007-plant-products/research.md#r16-routes-chosen-by-the-route-field-of-the-product)).

- **Routes:** a line of a `presetSchema: 2` preset can split after its last station into
  `routes.<name>: { stations, delivers }`. The station before the split picks one with the `route`
  field of what it delivers: its comment ends with `route: <name>`, which the person approves with
  the rest of the batch, and `/factory` follows it. A route's first station enters through the route,
  so it does not list the product the line splits on in `receives`.
- **Loops:** `loops.<name>: { from, to }` declares a way back to an earlier station, chosen by the same
  field. A way back that is not declared is still `undeclared-cycle`.
- **`validate`:** new codes, in the glossary: `route-delivers-mismatch`, `duplicate-route` and
  `broken-loop` for every preset, and, on a plant on 4, `route-without-final-product` (a route whose
  final product a station of the line takes on). The chain checks of part 1 run on every path.
- **The graph** draws each route as an arrow with its name and each loop as a dotted one; `--json`
  edges of kind `route` and `loop` carry `route`. The `/factory` router, the `CLAUDE.md` block and the
  station that opens a route say which `route` value leads where. A line without routes generates the
  same text as before.
- **Example preset 1.3.0:** the bug line splits after `decide`: `direct` ends the line (implementation
  joins the factory with issue #76) and `spec` goes on to `spec`, which now takes Bugs, and ends in
  `specified`. It does not go on to `tickets` yet: `tickets` delivers `ready`, which `decide` takes.
  `decide` ends its comment with the `route` line; the Story linked to a Bug is no longer needed. No
  loop is declared yet: `implement`, `review` and `qa` come with issues #76 and #92. Still a MINOR of
  1.2.0, and the `compat/` plants validate unchanged.

### The plant graph: the chain in `validate`, the drawing in `plan` (issue #105)

Part 1 of #75, on the `schemaVersion` 4 plant
([spec 007, research R12 to R15](docs/specs/007-plant-products/research.md#r12-the-chain-validate-checks-issue-105)).

- **`workcell plan` draws the plant** after the changes: the origin, each line with its stations and
  the product each one delivers, in Mermaid. `plan --json` (and `plan --check --json`) gains
  `graph: { nodes, edges }`. Plants on any version get it; `plan --check` does not print it.
- **`docs/agents/factory-graph.md`**: from `schemaVersion` 4, `apply` writes the same graph to this
  file, which goes into the lockfile and `plan --check` like every generated file. Plants on 1, 2
  and 3 do not get the file, so their `plan --check` stays green after an engine update; `migrate`
  from 3 + `apply` now changes the lockfile and adds this file.
- **`validate` checks the chain** on a plant on 4, with four new diagnostic codes, in the glossary:
  `product-without-origin` (a line's first station receives a product nothing outside the line
  delivers), `implicit-line-dependency` (it receives the product of another line, which cannot be
  declared yet), `line-without-final-product` (a station takes the line's product back) and
  `undeclared-cycle` (a station takes back what a later station of its line delivers). A station that
  receives what it delivers itself, like the example's `decide`, is not a loop. The example preset
  passes; plants on 1, 2 and 3 keep the `validate` they had.
- The guide shows the graph of the example preset.

### Plant `schemaVersion` 4: targets, origins and products (issue #73)

The plant and the preset speak of products and lines instead of tracker states and routes
([spec 007](docs/specs/007-plant-products/spec.md)). **Nothing in the behaviour changes:** hooks,
batch, stamp, approval, board and the generated files are the same; every product still lives as a
Jira status, a GitHub label or a board column.

- **`schemaVersion: 4`** in `factory/factory.yaml`: `trackers` is called `targets` (same keys, without
  `states`, `statesByType` and `source`); `origins` names where raw material comes from (in this
  version exactly one, the enabled external target, `trigger: manual`); `products.<p>.lives.<target>`
  says where each product lives, in the word the target's adapter offers (`status` for Jira, `label`
  for GitHub, `column` for the local board), with `byType` for today's `statesByType`.
- **`presetSchema: 2`**: `products` (a map with an optional `description`) instead of `states`,
  `lines.<name>: { type, stations, delivers }` instead of `routes`, and `receives` / `delivers` in
  the station front matter instead of `accepts` / `produces`. `presetSchema: 1` is still read, into
  the same model.
- **Every older shape is read into one model:** plants on 1, 2 and 3 and presets on 1 keep working,
  in any combination with the new ones. `schemaVersion` 1, 2 and 3 get the `old-schema` warning.
- **New diagnostic codes:** `unmapped-product` (today's `unmapped-state`, for v4 plants),
  `unknown-product`, `unsupported-place`, `unused-product`, `line-delivers-mismatch`, `duplicate-line`
  and `single-origin`. They are in the glossary.
- **Lockfile:** from `schemaVersion` 4 on it records the plant's `schemaVersion` and the preset's
  `presetSchema`. A plant on 1, 2 or 3 writes the same lockfile as 0.41.0.
- **Example preset 1.3.0** in `presetSchema: 2`, with the same products, lines and stations (a MINOR:
  `preset-check --previous 1.2.0` passes), and a `compat/1.3.0-products.yaml` in `schemaVersion` 4.
  It needs engine 0.43.0 (`motor: ">=0.43.0 <1.0.0"`): 0.42.0 reads only `presetSchema: 1`, so a
  factory on 0.42.0 stays on preset 1.2.0 until it updates the engine.
  The `compat/` plants of 1.0.0 and 1.1.0 stay as they are and still validate.
- **`workcell migrate`** takes a plant from 1, 2 or 3 to 4, keeping comments and key order. It adds
  `locale: pt-BR` only to a plant on 1 or 2 without `locale`; a v3 plant without `locale` is an
  English factory and stays so. `migrate --check` warns (`pending-migration`) on 2 and 3, so a CI
  that runs it stays green when only the engine is updated; it fails only on 1 and on 2 without
  `locale`. A plant on 2 or 3 it cannot migrate by itself (a `trackers` block in flow style) is also
  only a warning with `--check`. States of disabled targets that a local preset no longer has are
  left out of `products` and listed in the summary, since 4 checks every product against the
  preset. It never touches the preset.

#### Updating a factory to `schemaVersion` 4

1. Update the engine (`package.json`) and run `npx workcell migrate`. From 3 it rewrites
   `trackers` as `targets`, writes `origins` with the enabled external target, and moves the states
   (with `statesByType` and the board's column names) into `products`, in the preset's order when the
   preset is a local folder.
2. Run `npx workcell apply`. From 3 only `factory/factory.lock.json` changes (it gains
   `schemaVersion` and `presetSchema`), and the plant graph `docs/agents/factory-graph.md` is created;
   from 1 or 2, also what the move to 3 changes (the English generated names and the installer's
   name).
3. Commit `factory/factory.yaml`, the lockfile and the graph together. `workcell plan --check` passes.

Not migrating is fine until the next MAJOR: `validate` warns, `plan --check` stays green.

A preset author who wants the new vocabulary: rename `states` to `products` (a map), turn each
`routes.<Type>: [...]` into `lines.<name>: { type: <Type>, stations: [...], delivers: <last product> }`,
rename `accepts` / `produces` to `receives` / `delivers` in each station, set `presetSchema: 2` and
bump a MINOR. Keep the `compat/` plants as they are.

## 0.42.0

GitHub Issues as a tracker (issue #83), project skills on stations (issue #84), the `decide` station
in the example preset (issue #90), the `engine-mismatch` warning in `doctor` (issue #85), and the
removals announced in 0.41.0. The Portuguese example preset (`presets/exemplo`) is removed from
the repository. No `schemaVersion` change: a factory on 0.41.0 keeps its `factory/factory.yaml` as
it is.

### To update an existing factory

These steps start from 0.41.0. A factory still on 0.4 follows the 0.41.0 steps first
(`workcell migrate`, then `workcell apply`).

1. If something you automate reads `legacyCode` in the `--json`, or passes the Portuguese statuses
   (`a-subir`, `pendente`...) to the board tools, switch to the English names (see "Removed").
2. Pin the new engine: `"workcell": "0.42.0"` in `devDependencies` (no `^` or `~`), then `npm ci`.
3. Run `workcell apply` and commit the generated files with the lockfile. It regenerates
   `.claude/skills/factory/SKILL.md` (the router fix below) and records the new engine.
4. Optional: a factory whose `factory/preset` came from `presets/example` 1.1.0 can copy 1.2.0 to
   get the `decide` station. The 1.2.0 preset needs engine 0.42.0 and no new tracker status. A
   factory whose preset came from `presets/exemplo` follows "Moving a factory from
   `presets/exemplo` to `presets/example`" below.

### Removed (announced in 0.41.0)

- **`legacyCode` in the `--json`:** diagnostics carry only the English `code`, and an old
  Portuguese code is no longer read as its English name. The glossary keeps the old names as a record.
  A project still running the hooks of 0.4 (`session-start.ps1`) follows the 0.41.0 steps:
  `workcell migrate`, then `workcell apply`.
- **Portuguese statuses in the board tools:** the `filter.status` of `open_board` takes only
  `to-push`, `pushed`, `pending` and `synced-manually`, and the `status` of `pending` only `to-push`
  and `pending`. A board written in format 1 is still read as before.
- **The Portuguese example preset (`presets/exemplo`):** see "Portuguese example preset removed".

### Example preset 1.2.0

- New `decide` station in `presets/example` on the Bug route, after `diagnose`:
  `Bug: [diagnose, decide]` (issue #90, stage 1). It reads the diagnosis comment and writes a
  fix-decision comment: the cause classification, which side is right per the business rule (with
  the source), options with cost, consequences outside the code, the recommended route (`direct`
  to implementation or `spec` first) and a recommendation. The route is a recommendation: the
  issue keeps its `ready` status and the person takes the next step.
- Its inspection refuses a rollback of another system unless that system's change is wrong, asks
  for the source of the business rule, a justified `direct` route and `spec` when in doubt. Three
  bench cases cover a latent bug exposed by a neighboring system, a simple validation bug and a
  business rule implemented wrong.
- Machine `decide`: the `grill-me` skill of the pinned `mattpocock` pack, on opus high.
- MINOR: no new state, so the `compat/` configurations of 1.1.0 stay valid unchanged. The preset
  needs engine 0.42.0 (`motor: ">=0.42.0 <1.0.0"`), for the router fix below.

### Engine

- `/factory`: the stamp of a station whose "enters at" and "ends at" are the same status means it
  finished, so the router does not run it again (needed by `decide`, which keeps `ready`). Run
  `workcell apply` to regenerate `.claude/skills/factory/SKILL.md`.
- `workcell doctor` warns with `engine-mismatch` when the engine running is not the project's
  published engine (issue #85): a working tree (even with the same version), another install than
  `node_modules/workcell`, or a version other than the `motor` in `factory/factory.lock.json`. The
  message says which side to fix: `npm ci` and `npx workcell` (also when `node_modules` is not the
  version pinned in `package.json`), or `workcell apply` when the lockfile is behind. A warning, not an error: `plan --check` already fails on generated files that differ. The
  guide's Distribution section now says how to pin the engine.
- The glossary's "Diagnostic codes" table also lists the codes born in English after 0.4, with no
  legacy code (`engine-mismatch`, `provider-fails-open`, `use-trackers`), and a test checks that
  every code the commands and the session-start hook emit is in it.

### GitHub Issues as a tracker

GitHub Issues as a tracker (issue #83), next to Jira. Nothing changes for a factory that uses Jira.

- **New target type `github`:** `trackers.github` with `repository: owner/name`, through the official
  GitHub MCP server with the `issues_granular` and `issue_dependencies` features. An issue keeps a
  `PROJECT-N` key inside the factory; the factory states are labels. See "GitHub Issues as the
  tracker" in the guide.
- **Batch to GitHub Markdown:** descriptions and comments are converted in code, with the same check
  by the hook as in Jira.
- **What GitHub cannot take in one call stays pending with the reason** instead of being dropped
  (labels on a new issue, a comment in a status change or a link, `Relates` links).
- **Adapters:** reading an issue and the key a creation returns moved from the board into each
  tracker adapter, and an adapter can declare a write with no text (no stamp) and its own key header.

### Added

- Project skills attached to stations by the plant (issue #84): `stations.<id>.projectSkills` in
  `factory/factory.yaml` lists folders of the project's own skills. The station skill loads the
  machine's skill first and then these, in order, and so does `workcell bench`, which copies them
  into the case folder. `validate` checks that each folder has a `SKILL.md` and is not one the
  factory writes (`reserved-name`). The lockfile records a hash per folder (`projectSkills`) over
  the files git tracks or does not ignore, so `plan --check` reports an edited project skill. The
  key is optional: no `schemaVersion` change, and factories without it generate the same files and
  lockfile as before.

### Portuguese example preset removed

- **The Portuguese example preset (`presets/exemplo`) is removed.** Only documentation is translated:
  the example preset is `presets/example`, in English. A factory whose `factory/preset` was copied
  from `presets/exemplo` keeps working as it is. The factory's messages still follow `locale: pt-BR`.

#### Moving a factory from `presets/exemplo` to `presets/example`

1. Copy `presets/example` over `factory/preset`.
2. In `factory/factory.yaml`, rename the station ids wherever they are keys: under `stations:` and
   under `limits.stations:`. `refinar` → `refine`, `mapear` → `map`, `diagnosticar` → `diagnose`;
   `spec` and `tickets` keep their ids.
3. Rename the station parameters under `with:`: `perguntasPorRodada` → `questionsPerRound`
   (`refine`) and `tamanhoMaximo` → `maxSliceSize` (`tickets`, even though its id does not change).
   The default `uma sessão` is now `one session`.
4. The English preset is at 1.2.0, so the Bug route is `diagnose` → `decide`: the `decide` station
   (issue #90) comes with it. It enters and leaves at `ready`, so the tracker needs no new status.
5. Run `workcell validate` and fix what it reports (`unknown-station`, an unknown parameter), then
   `workcell apply`, and commit the plant and the generated files together.

## 0.41.0

Idioma da fábrica (issue #52) e códigos de diagnóstico em inglês (issue #53). Mudança de comportamento: uma fábrica sem `locale` passa a falar
inglês. Para uma fábrica que já existe continuar em português, siga os passos abaixo antes de
qualquer `workcell apply`.

The factory also runs on macOS and Linux now, with the hooks in Node (issue #48). Before updating,
check that every computer has Node 24 or newer and Claude Code 2.1.295 or newer.

### Para atualizar uma fábrica que já existe

1. `workcell migrate`: grava `locale: pt-BR` no `factory/factory.yaml`, na linha depois do `name`
   (e passa para a `schemaVersion` 3, se for o caso). O `workcell migrate --check` aponta o
   `locale` que falta.
2. `workcell apply`: regenera os hooks, o `.claude/factory/manifest.json` (que ganha `locale` e os
   textos dos hooks) e o `board.mjs`. O `CLAUDE.md`, os docs do tracker e o `.gitignore` em português
   saem iguais, byte a byte; nas skills e nos inspetores muda só o nome do inspetor
   (`factory-inspetor-*` → `factory-inspector-*`).
3. Commite os dois juntos. Até o `apply`, o `workcell plan --check` falha.

Rodar o `workcell apply` sem o `migrate` gera os arquivos em inglês.

### O que muda

- `locale: en | pt-BR` no `factory/factory.yaml`; sem ele, vale `en`. Outro valor é o erro
  `invalid-locale`, que não repete um valor com cara de segredo.
- Saem no `locale` da fábrica: as mensagens do CLI (erros, avisos, resumos e o uso); os hooks (as
  recusas, os avisos do início de sessão, a linha de status e o fim da estação); os arquivos
  gerados (as skills das estações, os inspetores, o `/factory`, o bloco do `CLAUDE.md`, o
  `docs/agents/issue-tracker.md`, o cabeçalho do `.gitignore` e o instalador); e o board (as
  descrições das ferramentas, os resultados, os erros, inclusive os do lote recusado, e a tela).
- Uma pessoa pode trocar o idioma só para si com `locale` no `factory/local.yaml`. Isso vale para o
  CLI e para o board, mas não para os hooks nem para os arquivos gerados, que são versionados e os
  mesmos para todos. Por isso o `workcell doctor` mostra as checagens do início de sessão no idioma
  da fábrica e o resto no da pessoa.
- O lockfile registra o idioma dos gerados (`locale`). Um lockfile sem o campo vale como `pt-BR`.
  Depois de trocar o `locale`, rode `workcell apply` e commite.
- Numa fábrica `en`, o instalador padrão passa a se chamar `install-<fábrica>.ps1`.
- O valor em dinheiro segue o idioma: `$1.25` em `en`, `US$ 1.25` em `pt-BR`.
- As mensagens ficam num catálogo por chave em `src/i18n/`, com `en` como base e `pt-BR` completo.
  Um teste confere que toda chave existe nos dois idiomas e que nenhum erro ou diagnóstico tem
  texto escrito fora do catálogo.

### O que não muda com o idioma

- Os códigos de diagnóstico e das checagens (`hook-not-blocking`, `node-missing`...), os nomes das
  ferramentas, os códigos do board (`APPROVED`, `board-busy`...) e as situações (`a-subir`...).
  Os códigos são sempre em inglês (veja abaixo).
- Os textos que um hook reconhece: o carimbo gravado no tracker, as linhas de aval da tela
  ("Aprovo subir…") e o "Lote gravado no board".
- O conteúdo do preset (estações, máquinas e bancada), que é de quem mantém o preset, e os prompts
  do `workcell bench`.

### Antes do `workcell apply`

- Com um manifest antigo, o hook mostra a chave da mensagem no lugar do texto, sem falhar. Com o
  manifest ilegível (um merge ruim, por exemplo), a recusa sai num texto de reserva fixo, em inglês
  e português, que manda rodar o `workcell doctor`.
- Um manifest sem `locale` mantém o board em português.
### Códigos de diagnóstico em inglês (issue #53)

- Glossário em inglês ([docs/glossary.md](docs/glossary.md)), fixado antes de qualquer renome
  (issue #53): estação → station, máquina → machine, roteiro → route, inspeção → inspection,
  lote → batch, aval → approval, carimbo → stamp, bancada → bench.
- Códigos de diagnóstico em inglês: o `code` de cada erro e aviso no `--json` do `validate`, `plan`,
  `apply`, `doctor`, `migrate`, `update`, `bench`, `installer` e `preset check` passou para o inglês
  (`fabrica-nao-instalada` → `factory-not-installed`, `hook-nao-bloqueia` → `hook-not-blocking`,
  `node-ausente` → `node-missing`...). A tabela completa está no glossário. Os códigos de erro do
  `board.mjs` e dos hooks que a pessoa vê (`board-busy`, `invalid-input`, `markup-rejected`,
  `missing-batch`, `node-missing`...) também, assim como o `locale-invalido` da issue #52
  (`invalid-locale`).
- **Obsoleto**: o código antigo, em português, segue aceito como alias nesta versão e sai ao lado do
  novo, como `legacyCode`, no `--json`. Sai na 0.42.0: quem automatiza sobre o `code` deve trocar
  para o novo nesta versão. O `formatVersion` continua 1 (o formato só cresceu).
- O `workcell doctor` aceita o código antigo vindo do `session-start.ps1` de um projeto que ainda
  não rodou `workcell apply` nesta versão. Rode `workcell apply` para gerar os hooks com os códigos
  novos.
- Preset de exemplo em inglês em [`presets/example`](presets/example/README.md) (issue #53): a
  mesma linha de `presets/exemplo`, com as estações `refine`, `map`, `spec`, `tickets` e
  `diagnose`, textos, bancada e `compat/` em inglês. O `presets/exemplo` continua em português; um
  teste confere que os dois seguem iguais.

### Nomes gerados em inglês: `schemaVersion` 3 (issue #53)

- `schemaVersion` 3: os nomes gerados passam para o inglês. Os inspetores
  `factory-inspetor-<estação>` viram `factory-inspector-<estação>` (arquivo em `.claude/agents/`,
  `inspector` no manifest e o matcher do `SubagentStop`), e o instalador passa a ser sempre
  `install-<fábrica>.ps1`, também numa fábrica `pt-BR`. O formato do arquivo é o mesmo da 2; as 1 e
  2 seguem aceitas, com o aviso `old-schema`, e continuam gerando os nomes de antes
  (`instalar-<fábrica>.ps1` numa fábrica `pt-BR`, `install-<fábrica>.ps1` numa `en`).
- O `workcell migrate` leva da 1 ou da 2 para a 3 (da 2 muda só o número), junto com o `locale` da
  issue #52 quando ele falta, e renomeia o `instalar-<fábrica>.ps1` da raiz do projeto, se houver
  (com os dois lá, pede para apagar o antigo). O `migrate --check` numa fábrica na 2 só avisa
  (`pending-migration`, saída 0): o CI de quem atualiza só o motor não quebra. Na 1 continua erro,
  assim como a falta do `locale`. O `workcell plan` mostra cada inspetor como `renomear`, com o
  caminho antigo em `from` no `--json`; o `apply` apaga o antigo, grava o novo e tira o antigo do
  lockfile.
- Board local no formato 2: as situações de cada escrita em inglês (`a-subir` → `to-push`,
  `enviado` → `pushed`, `pendente` → `pending`, `sincronizado-a-mao` → `synced-manually`), também
  no filtro `status` das ferramentas `pending` e `open_board` do board. O resultado do
  `board.mjs result` usa as mesmas palavras (`ignored`, `read`, `pushed`, `pending`). **Isso vale em
  qualquer `schemaVersion`**: é o motor que fala, não os nomes gerados. O nome que a pessoa vê na
  tela segue o idioma da fábrica. Os nomes em português (`a-subir`, `pendente`...) seguem aceitos
  como alias no `status` das ferramentas `pending` e `open_board` na 0.41.x e saem na 0.42.0; as
  ações do `result` não têm alias.
- Uma fábrica na 3 converte o board deste computador para o formato 2 na primeira vez que o abre;
  numa fábrica na 1 ou na 2 um board novo nasce no formato 1. A pasta do board é uma por fábrica no
  computador, não uma por branch: um board já convertido continua no formato 2 numa branch ainda na
  2 com o motor 0.41.0, e só abre só para leitura (`board-outdated`) numa branch com um motor
  anterior, até a migração chegar nela. Na conversão, um arquivo que não é item (nome fora do
  padrão, JSON quebrado) fica como está, sem derrubar o board.
- Para migrar: `workcell migrate`, `workcell apply` e um commit só. Uma inspeção em andamento durante
  a troca precisa passar o lote pelo inspetor de novo, com o nome novo.

### Windows, macOS, and Linux (issue #48)

The factory runs on Windows, macOS, and Linux. Decisions in
[docs/specs/006-multiplataforma/research.md](docs/specs/006-multiplataforma/research.md).

- Requirements: every computer needs Node 24 or newer on the `PATH` (the Windows installer already
  installed it) and Claude Code 2.1.295 or newer.
- `workcell apply` removes `.claude/factory/hooks/*.ps1` and `.claude/factory/statusline.ps1`, writes
  `.claude/factory/hooks.mjs`, and replaces, in `.claude/settings.json`, the factory entries and the
  status line that belonged to the factory. A status line written by whoever configures the project is
  left as it is.
- The hooks and the status line move from Windows PowerShell 5.1 to Node: a single bundle,
  `.claude/factory/hooks.mjs`, called in exec form with `node <bundle> <hook>`, the same on all three
  systems. Each call takes about 75 ms on Windows, against ≈1 s before.
- Failing closed without Node: the PreToolUse hook has `"onFailure": "block"`, and Claude Code refuses
  the tool when the hook cannot start.
- The hooks call the board commands in the same process and use the same text normalization and hash
  as the board. Outside Windows, the hook now finds the board in the same folder as `board.mjs`
  (`XDG_DATA_HOME`).
- `workcell doctor`: runs session start through the `settings.json` command; a `node` that does not
  start is the `node-missing` error, with how to install it; a Claude Code older than 2.1.295 is the
  `provider-fails-open` warning. The doctor no longer needs PowerShell.
- The guide has first-time setup steps for macOS and Linux. `workcell installer` still only generates
  the Windows script.

## 0.4.0

- Veredito determinístico do inspetor (issue #37): o inspetor deixa de escrever `APROVADA` ou
  `REPROVADA` no começo do relatório e passa um código à ferramenta nova do board,
  `mcp__factory-board__verdict` (`code`: `APPROVED` ou `REJECTED`; `reasons`: o relatório). Código
  fora do enum é recusado pela própria ferramenta, e a primeira linha do texto que ela devolve é
  montada num `switch` do board. O hook lê o `code` da chamada; a expressão regular que procurava a
  palavra no texto saiu, e o `SubagentHandback` deixou de ser ouvido.
- Um veredito por inspeção: o `PreToolUse` só aceita o do subagente inspetor da estação ativa e
  recusa o segundo do mesmo subagente. Para mudar o resultado, a estação chama o inspetor de novo.
- O inspetor em segundo plano que termina sem chamar a ferramenta (o `SubagentStop` dele) deixa a
  inspeção sem veredito, em vez de aguardando.
- Os estados internos da inspeção passaram para o inglês: `APPROVED`, `REJECTED`, `NO_VERDICT` e
  `WAITING`. As mensagens para a pessoa seguem em português.
- Mudança de comportamento dos inspetores: rode `workcell apply` para gerar os inspetores com a
  ferramenta nova, os matchers dos hooks e a permissão de `verdict`. Uma estação em andamento
  durante a atualização precisa passar o lote pelo inspetor de novo. Presets com bancada de
  inspeção que esperam a palavra no começo do texto precisam ser conferidos.

## 0.3.2

- Leitura da origem com o `mcp-atlassian` 0.24.x: ele devolve a issue em texto dentro de
  `{ "result": "..." }`, e o board guardava só a chave e a hora da leitura, sem tipo, status e data
  de atualização. Com isso, um estado cujo status depende do tipo da issue (`statesByType`) era
  recusado no `record_batch` com "o board não conhece o tipo", e o aviso de issue mudada na origem
  não disparava. O board agora tira esse envelope antes de ler os campos, e também antes de
  procurar a chave que uma criação devolveu, mesmo com outros campos ao lado do `result` ou com o
  `result` já em objeto.

## 0.3.1

- Inspetor em segundo plano (o padrão no app desktop do Claude Code): o veredito agora é
  registrado. Antes, o `Agent` voltava com `async_launched`, sem o relatório, e a inspeção ficava
  `SEM-VEREDITO`; o `APROVADA` que chegava depois pelo `SubagentStop` ou pelo `SubagentHandback`
  ficava só pendente, e a estação não gravava nada. Agora a inspeção fica `AGUARDANDO`, com o lote
  e o `agentId` do subagente, e o veredito desse mesmo subagente a conclui. Até lá, o `PreToolUse`
  recusa a escrita dizendo que o inspetor ainda não respondeu.
- O relatório que chega antes do registro do lançamento (os hooks não têm ordem garantida) também
  conclui a inspeção: o veredito pendente guarda o id do subagente. O estado da inspeção é lido e
  gravado com uma trava por sessão, para um hook não apagar o que o outro gravou.
- O passo de inspeção das estações diz o que fazer com o inspetor em segundo plano: esperar o aviso
  de que ele terminou, sem gravar nem chamá-lo de novo enquanto isso.

## 0.3.0

- `trackers.<nome>.statesByType`: status próprios por tipo de issue, para tipos cujo workflow no
  tracker tem outros status (ex.: um tipo `Incident` cujo workflow não tem os status da Story). Vale antes de `states`; o board resolve o status
  da transição pelo tipo da issue lida na origem, e as skills, a tabela de roteiros do `/factory` e
  o `docs/agents/issue-tracker.md` mostram o status de cada tipo.
- Um estado que só roteiros indisponíveis produzem (o tipo deles não está em `issueTypes`) não
  precisa mais de tradução em `states`; um estado que só roteiros com status próprio produzem
  também não. Estado de estação fora de roteiro continua precisando de `states`.
- Um tipo com `statesByType` que não traduz um estado do roteiro dele usa o status geral, com aviso
  (`status-geral-no-tipo`); `statesByType` para um tipo cujo nome real em `issueTypes` é de outro
  tipo também dá erro (`tipo-compartilhado`).
- O board recusa o lote quando o status da transição depende do tipo da issue e ele não o conhece
  (leia a issue antes), ou quando não há status para o estado; antes caía no status geral, ou no
  nome do estado. Uma leitura da origem sem algum campo (ex.: sem o tipo) não apaga mais o que a
  anterior trouxe.
- `/factory` avança de estação só quando o status da issue é o que a estação que carimbou por
  último produz; com o status de entrada dela, roda a mesma estação de novo (ela gravou sem concluir).
- Uma estação que abre um roteiro e vem depois de outra em outro roteiro (ex.: `b` abre o roteiro
  X e, no Y, vem depois de `a`, com `accepts: [<estado de a>]`) continua recebendo issue nova no
  roteiro que ela abre: a tabela de roteiros e a skill da estação dizem os dois casos, só com os
  roteiros disponíveis, e cada passo da tabela mostra só o estado que vem do passo anterior.
- Sem `statesByType` e sem estação nesse caso, os arquivos gerados não mudam.

## 0.2.2

- Regras `permissions.deny` geradas cobrem também a ferramenta `PowerShell` e outras grafias: o
  modelo não chama o `board.mjs command`/`reserve` nem cita os arquivos do board ou o estado da
  estação num comando de shell (`Bash(*board.mjs*command*)`, `PowerShell(*workcell\boards*)` etc.).
- Os hooks gerados apontam para as specs do workcell, em vez de um caminho relativo que só existe
  neste repositório.

## 0.2.1

- Sem mudança no motor: é a mesma 0.2.0, agora publicada pelo workflow `release`, em estágio no
  npm (`npm stage publish`, com provenance) e liberada com a aprovação de um mantenedor.

## 0.2.0 (primeira publicação no npm)

- Envelope do lote com HTML restrito, normalização e hash do texto aprovado.
- Interface do adaptador de tracker, conversão do lote para o formato do Jira (`mcp-atlassian`) e
  destino local.
- Board local: itens, armazenamento em JSON por computador, servidor MCP com a tela (MCP App),
  aval pelo board e sincronização à mão quando o tracker está fora.
- Leitura e validação do `factory.yaml` (`schemaVersion` 1 e 2), das máquinas e dos destinos, com a
  chave do servidor MCP por destino (`trackers.<nome>.keyEnv` e `keyHeader`).
- Preset por pasta, feed npm ou git, pacotes de skills externas fixados por tag e hash, e o preset
  de exemplo em `presets/exemplo`.
- Hooks em PowerShell 5.1 para aval, carimbo, inspeção obrigatória, limites de custo e tempo e
  início de sessão.
- Geração determinística dos arquivos do Claude Code com lockfile e plano.
- Comandos `validate`, `plan`, `apply`, `doctor`, `migrate`, `installer`, `update`, `bench` e
  `preset-check`.
