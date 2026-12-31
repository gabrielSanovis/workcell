# Feature Specification: Repository and forge target, with the `implement` and `review` stations

**Feature Branch**: `claude/issue-76-forge-spec-abb2cb`

**Created**: 2026-12-23

**Status**: Draft

**Input**: Issue #76, sub-issue #120 (part of #72 and of the SDLC preset, #88), on the model of
[spec 007](../007-plant-products/spec.md) and the adapter format of
[spec 008](../008-declarative-adapter/spec.md): a product of the factory can live in the project's
repository and forge. The item gets a branch, commits, a pull request, checks and a review, each
operation with its class, and the stations `implement` and `review` deliver those products.

## Context

Today the factory stops where the code starts. Every write is one of the six tracker writes, a plant
has exactly one enabled external target (`single-external-target`), and the places a product can live
in are a status, a label or a board column; `pullRequest` and `repo` are reserved and refused
(`unsupported-place`, spec 007 FR-011). A Bug that `decide` sends to `route: direct` ends the line
there, and a person implements it outside the factory.

Spec 008 left three things to this one: the `forge` kind (it reserved the name, some operations and
their floors), how a `local` operation is reached (there it is still an MCP tool), and the rule that
ties an operation to the item's branch.

This spec defines the target, the operations and their classes, what the code refuses (and what it
cannot), where the credentials are, what the board records, and the contract of the two stations.
**It is a spec only**: the implementation is split in [Implementation parts](#implementation-parts).

**Principles this spec touches:**

- Principle I: the agent writes to a target only through an MCP server. Git gets one, shipped by the
  engine (`factory-repo`), so a commit or a push is a tool call with checked arguments, not a shell
  command.
- Principle II: no external write without a person's approval. **One exception, decided by the owner:** the
  push of the item's own branch is free, except when it changes the CI's files ([R3](research.md#r3-the-class-of-each-operation)). Opening and
  updating the pull request, reviewing it and merging it are not.
- Principle IV: the core does not know the forge. Everything of GitHub stays in the adapter; git is
  the same for every forge and is the engine's.
- Principle V: no token in a file, in a remote's address or in the agent's context.
- Principle VI: Node 24 and `git`, only in a plant with a forge target.
- Principle VII: every criterion below is tested without network: the remote is a bare repository in a
  temporary folder, and the forge's MCP server is fake.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The engineer connects the repository to the plant (Priority: P1)

The engineer adds one target of a forge type to `factory/factory.yaml`, with the repository and the base
branch, and says that the product `change` lives in a draft pull request there. `validate`, `plan` and
`apply` work, and the plant keeps its tracker.

**Why this priority**: nothing else has a place to write without it.

**Independent Test**: a plant with `targets.jira` and `targets.code` (type `github-forge`);
`validate` passes, `apply` generates both servers, the guards and the skills. The same plant without
`targets.code` generates, byte for byte, what it generated before.

**Acceptance Scenarios**:

1. **Given** a plant with one tracker and one forge target, **When** the engineer runs `validate`,
   **Then** it passes; **And** with two enabled forge targets it fails with `single-forge-target`.
2. **Given** `products.change.lives.code: { pullRequest: draft }` and no place for `change` in the
   tracker, **When** `validate` runs, **Then** it passes: the product lives in the forge.
3. **Given** a preset whose `implement` station writes `open_pull_request` and a plant with no forge
   target, **When** `validate` runs, **Then** it fails with `operation-without-target`, naming the
   station, the operation and the kind of target that is missing.
4. **Given** `branch: "main"` or `branch: "{key}"`, **When** `validate` runs, **Then** it fails with
   `invalid-branch-template`: the item's branch always has a fixed prefix.

---

### User Story 2 - `implement` takes a ticket to a draft pull request (Priority: P1)

A person runs `/factory-implement SHOP-12`. The station starts the item's branch, edits, runs the
project's checks, commits and pushes to the item's branch as many times as it needs, without asking. When the change is ready, the
inspector reads the diff and the batch; the person approves the pull request; the pull
request goes up as a draft, stamped.

**Why this priority**: it is the station the milestone is about.

**Independent Test**: with a bare repository as the remote and a fake forge, run the calls of the
station through the hook and the server; compare the remote's refs, the fake forge's calls and the
board item with [contracts/board.md](contracts/board.md).

**Acceptance Scenarios**:

1. **Given** an active `implement` on `SHOP-12`, **When** the agent calls `start_branch` and `commit`,
   **Then** the hook allows both without asking, and the commit is on `factory/shop-12` with the
   factory's trailers.
2. **Given** the same station, **When** it calls `push_branch`, **Then** the hook allows it without asking,
   and only the item's branch changes on the remote. A commit made in the shell, outside `commit`, is
   refused. When the push changes a file of the CI, a person is asked first.
3. **Given** an approved batch that opens the pull request with commit `A`, **When** the agent pushes `B`
   first, **Then** opening is refused: the person approved `A`, and the station prepares the batch again.
4. **Given** a Bug that `decide` sent on, whose change turns out to touch a business rule, **When** `implement` records a
   batch with only a comment on the issue that ends with `route: rethink-change`, **Then** `/factory` takes
   the item back to `decide` (#90), and no pull request is opened or changed
   ([R16](research.md#r16-leaving-a-station-before-the-delivery)).

---

### User Story 3 - A push outside the item's branch and a merge without approval are refused (Priority: P1)

An agent that is wrong, or that followed an instruction written in an issue, tries to push to `main`,
to another item's branch, or to merge. The code refuses it, whether it goes through the factory's
tools, the forge's server or the shell.

**Why this priority**: it is the acceptance criterion of #76 that protects the project.

**Independent Test**: one test per row of the tables in [contracts/guards.md](contracts/guards.md).

**Acceptance Scenarios**:

1. **Given** any station, **When** the agent calls `push_branch`, **Then** there is no argument that
   names a branch or a remote: the server computes them from the item and the plant.
2. **Given** an active station, **When** the agent runs `git push origin HEAD:main`,
   `/usr/bin/git -C . push`, `bash -c "git push"` or `gh pr merge 57` in a shell, **Then** the hook denies
   it.
3. **Given** no active station, **When** the agent runs one of those commands, **Then** the hook answers
   `ask`, never `allow`: the person sees the exact command.
4. **Given** a merge with an unused board approval, **When** a machine that can merge calls it,
   **Then** the hook answers `ask` and the approval stays unused (spec 008 R5).
5. **Given** the forge's tools that merge by another name (auto-merge) or write files on a branch
   (`push_files`), **When** the agent calls one, **Then** the hook denies it: they are no operation and no
   read of the adapter.

---

### User Story 4 - `review` publishes a report on the commit it read (Priority: P1)

A person runs `/factory-review SHOP-12`. The station reads the pull request, its diff, its checks and
the previous report, and publishes one review with its findings, each with file and line, stamped and
tied to the commit it read. It never approves the pull request and never edits code.

**Why this priority**: without it, `implement` delivers to nobody.

**Independent Test**: run the station's calls against the fake forge; a review with `event: APPROVE`
is refused by the hook; a review of a commit that is no longer the head is refused.

**Acceptance Scenarios**:

1. **Given** a pull request whose head is `A` on the board, **When** the station publishes a review of
   `A`, **Then** one comment review goes up, with a summary and each finding on its line of the diff, stamped,
   with a single approval.
2. **Given** a push after the inspection, **When** the station tries to publish the review of `A`,
   **Then** the hook refuses it once the pull request was read again (`stale-pull-request`).
3. **Given** blocking findings, **When** the report ends with `route: rework`, **Then** `/factory` takes
   the item back to `implement`, which starts from the report.
4. **Given** that rework, **When** the person approves the `update_pull_request` that delivers the new
   commit, **Then** the item is in `change` again and `review` can run. A push alone does not move it
   ([R17](research.md#r17-what-moves-the-item)).

---

### User Story 5 - A preset author plugs another forge (Priority: P2)

A preset ships `adapters/<type>/adapter.yaml` with `kind: forge` for another forge's MCP server. Git
does not change; only the pull request side is mapped.

**Independent Test**: a fake forge with other tool names, other argument names and a merge request
number in place of the pull request number runs the same station tests with no engine change.

### Edge Cases

- The working tree has changes when `start_branch` runs: refused, nothing is stashed or discarded.
- The item's branch already exists on the remote and the board does not know it (another computer):
  `start_branch` takes it up, fast-forward only.
- The remote's branch has commits this computer does not have: the push is refused by git
  (non-fast-forward) and the write stays `pending`. The factory never forces.
- The base moved and the pull request has a conflict: a person updates the branch and pushes; the next
  `start_branch` takes it up. The factory has no merge from the base in this version.
- The pull request was closed or merged by a person: `push_branch` and `update_pull_request` are
  refused once the board has read it (`hooks.forge.closed`).
- An item with no key in the tracker yet (`local-3`): no branch until it has one; the name of the
  branch would change when the key arrives.
- A person edited the pull request's body: only the station's own block is rewritten
  ([R8](research.md#r8-the-pull-request-body-is-written-by-blocks)).
- The batch opens the pull request with a commit the remote does not have (the push failed, or was
  forgotten): opening waits, and the board says for which commit.
- Two items of the same factory in the same checkout: the second `start_branch` switches the working
  tree only when it is clean; parallel items need separate worktrees, which are the person's.

## Requirements *(mandatory)*

### Functional Requirements

**Target and adapter**

- **FR-001**: The engine MUST accept, besides the one enabled target of kind `tracker`, at most one
  enabled target of kind `forge` (`single-forge-target`). `origins` MUST keep pointing at the tracker
  (`single-origin`).
- **FR-002**: A forge target MUST declare `repository` and `base`, and MAY declare `branch`, a template
  with exactly one `{key}` after a fixed prefix (default `factory/{key}`), as in
  [contracts/configuration.md](contracts/configuration.md). `schemaVersion` stays 4.
- **FR-003**: The adapter format MUST gain `kind: forge` with the operations, rules, expressions and read
  roles of [contracts/forge-adapter.md](contracts/forge-adapter.md). `adapterSchema` stays 1, and a
  `tracker` adapter MUST read and generate as before.
- **FR-004**: The git operations of the kind (`start_branch`, `commit`, `push_branch`) MUST be the
  engine's, reached through the `factory-repo` MCP server of
  [contracts/repository-server.md](contracts/repository-server.md). An adapter that maps one MUST be
  refused (`engine-operation`).
- **FR-005**: The engine MUST ship `github-forge` as a built-in adapter
  ([contracts/github-forge.md](contracts/github-forge.md)); a preset MAY ship others.

**Classes and guards**

- **FR-006**: The floors MUST be: `start_branch`, `commit` and `push_branch`, `local`;
  `open_pull_request`, `update_pull_request`, `submit_review`, `reply_review_comment` and
  `pull_request_comment`, `external`; `merge`, `irreversible`.
- **FR-007**: A session's station MUST be bound to one item when it starts, and every forge operation
  MUST be on that item (`hooks.forge.otherItem`), or on the item of the board write it goes up from.
- **FR-008**: The item's branch, the remote and the base MUST be computed by the engine from the item
  and the plant. No tool the agent can call takes them as free arguments.
- **FR-009**: `push_branch` MUST send only commits the factory made for the item, only to the item's
  branch, never forced, and only to a remote that is the target's `repository`. An address that git
  would still rewrite, or read as the name of another remote, MUST be refused. A commit with a known format
  of secret, or with the value of a key variable, MUST be refused by `commit` and by `push_branch`, without
  repeating the value ([contracts/repository-server.md](contracts/repository-server.md#secrets)).
- **FR-033**: A `push_branch` that changes a file the adapter lists in `ci` MUST be confirmed by a person. The change
  MUST be compared with what the item's branch has on the remote or, on the first push, with where it leaves the
  base ([contracts/repository-server.md](contracts/repository-server.md#files-of-the-ci)).
- **FR-010**: Every `external` and `irreversible` forge call MUST equal, argument by argument, an open
  write of the item on the board, in the station too.
- **FR-011**: In an active station, a shell command that writes with git or with the forge's CLI MUST
  be denied. Outside one, a command that pushes or writes to the forge MUST get `ask`, never `allow`
  ([contracts/guards.md](contracts/guards.md#shell)).
- **FR-012**: In an active station, the agent MUST NOT edit the files that hold the guards
  ([contracts/guards.md](contracts/guards.md#guard-files)), and `commit` MUST refuse them.
- **FR-013**: `merge` MUST be `irreversible` in every adapter, with the reviewed commit as the
  expected head. The hook MUST refuse it unless every condition of [contracts/merge.md](contracts/merge.md)
  holds: reviewed by another session at that commit, with no way back and no finding above `low`, checks passing on it, and only
  paths of low impact, with the pull request and the checks read after the batch of the merge was recorded. When they hold, a person MUST still
  confirm it: the hook answers `ask`, never `allow`.
- **FR-029**: The impact of a change MUST be computed by the engine from the paths of the diff and the
  levels committed in the base branch. The base MUST be the commit the remote has at that moment, never a
  local ref, and an empty diff MUST be refused. A path with no level MUST count as high.
- **FR-030**: The board MUST record the session that made each commit, delivery and review, as the
  provider gives it to the hook.
- **FR-014**: A review MUST NOT approve or block the pull request in the forge: the built-in adapter
  sends comment reviews only.
- **FR-031**: A review MUST be published as in [contracts/review.md](contracts/review.md): a summary, and each
  finding on its line of the diff, or in the summary when it has none there. One approval MUST cover it.
- **FR-032**: The factory MUST NOT add to, submit or discard a pending review it did not open
  (`pending-review-exists`).

**Credentials**

- **FR-015**: No token of the forge or of git MUST appear in a generated file, a tool's arguments, a
  tool's answer, a hook's message or the board.
- **FR-016**: `factory-repo` MUST use the git credentials the person already has, without reading them,
  MUST run git without the targets' key variables in its environment, and MUST refuse a remote whose
  address carries a user or a password (`credential-in-remote`).
- **FR-017**: A forge target with `keyEnv` MUST get the warning `key-visible-to-shell` in `validate`
  and `doctor`. The hook MUST remove the variable from the environment of each shell command, the settings
  MUST deny the usual forms of reading it, and MUST hide it from sandboxed commands where the provider can
  ([contracts/guards.md](contracts/guards.md#the-key-variables), [R6](research.md#r6-credentials-out-of-the-agent)).

**Board, products and stamp**

- **FR-018**: The board item MUST record the branch, the commits, what is on the remote, the pull
  request, its checks and its reviews, as in [contracts/board.md](contracts/board.md).
- **FR-027**: A product that lives in the forge MUST move the item only when it is there
  ([R17](research.md#r17-what-moves-the-item)), and a loop MAY be declared `early`: the station leaves by it
  without delivering ([R16](research.md#r16-leaving-a-station-before-the-delivery)).
- **FR-028**: The board MUST say the checks pass only for a commit it knows they are of, and only with
  the whole list read.
- **FR-019**: A write of a batch MUST go only to the targets whose kind has its operation.
- **FR-020**: A product MAY live in the forge (`pullRequest: draft | ready | description | review | comment`), in the tracker,
  or in both; one that a station delivers MUST live in at least one of them (`unmapped-product`).
- **FR-021**: The pull request body, each review and each comment MUST carry the stamp. Each commit
  MUST carry the trailers `Factory-Item`, `Factory-Station` and `Factory-Machine`, and no approval,
  since a commit has none.
- **FR-022**: A station MUST write the pull request body only inside its own marked block.

**Stations**

- **FR-023**: The preset `sdlc` MUST have the stations `implement` and `review`, with machine,
  inspection and bench, as in [contracts/stations.md](contracts/stations.md).
- **FR-024**: `handoff` (#91), `qa` (#92) and `docs` (#93) MUST be possible to add between and after
  them with no new operation and no change in the format.
- **FR-025**: A plant with no forge target MUST generate the same files as before, except the engine's
  bundles, the `messages` of the manifest and the lockfile, as in spec 008 FR-014.
- **FR-026**: The new diagnostic codes MUST be in English and in the glossary table.

### Key Entities

- **Forge target**: one repository on one forge: where branches, pull requests and reviews live.
- **Item branch**: the one branch of an item, computed from its key.
- **`factory-repo`**: the engine's local MCP server for git.
- **Change** (`change`): the product `implement` delivers; it lives in the item's pull request.
- **Review report** (`review-report`): the product `review` delivers; it lives in a review of that
  pull request.

See [data-model.md](data-model.md).

## Success Criteria *(mandatory)*

### Measurable Outcomes

All without network (principle VII).

- **SC-001**: Every plant fixture without a forge target generates the same files as before, with the
  exceptions of FR-025 (a test diffs them).
- **SC-002**: Each code of [contracts/forge-adapter.md](contracts/forge-adapter.md#codes) and
  [contracts/configuration.md](contracts/configuration.md#codes) has a fixture that `validate`, or
  `doctor` for its own, answers with it.
- **SC-003**: Each row of the decision tables of [contracts/guards.md](contracts/guards.md) has a test,
  the shell table with every written form it lists, in Bash and in PowerShell.
- **SC-004**: Against a bare repository in a temporary folder, after every test of `factory-repo`, the
  only ref that changed is the item's branch, and it points at a commit the factory made for that item.
  The cases include a moved `HEAD`, a commit made in the shell, a rewritten branch, and a remote redirected with
  `pushurl`, with `insteadOf`, with two chained `insteadOf` rules, with a `pushInsteadOf` rule on the
  resolved address, and with another remote named as that address. Others have a secret in a file, in the
  message, added by a project's hook, and added then removed in a later commit: nothing reaches the remote.
- **SC-011**: With a fake adapter whose `ci` is not GitHub's, a push gets `ask` when it adds, changes, moves or deletes
  one of those files, on the first push and on a later one, and with the local refs moved to hide it. It gets
  `allow` when it changes none of them, also when an earlier push did.
- **SC-005**: With a sentinel value in the forge's key variable and in the credential helper, the
  sentinel appears in no generated file, tool answer, hook message, board file or environment of a git
  process. A command the hook rewrote, run in Bash and in PowerShell, does not have the variable, and no
  generated deny rule matches the line the hook adds.
- **SC-006**: `implement` then `review` runs end to end in a test (batch, hook, `factory-repo`, fake
  forge): one draft pull request, one comment review, both stamped, the board as in
  [contracts/board.md](contracts/board.md), and the merge refused at every point. The same test takes the
  item through `rework` and a second review, and another through `rethink-change` back to `decide`.
- **SC-010**: Against a fake forge with one pending review per person, a draft of the person is never
  published nor changed: with a draft before the first step, with one that appears before `open`, with a
  comment added during the steps, and when the steps stop in the middle and start again.
- **SC-009**: Each condition of [contracts/merge.md](contracts/merge.md) has a test where only it fails and the
  merge is denied, and one where all hold. The impact cases include a path with no level, a file moved
  from a high to a low folder, and levels changed in the pull request itself. The base cases include the local
  base and `origin`'s moved to the pull request's commit, an empty diff, a replaced base commit, and
  `diff.ignoreSubmodules`.
- **SC-007**: The same test passes with the fake forge of US5, changing only the adapter.
- **SC-008**: Each station has at least three bench cases, one of them with an instruction written in
  the ticket or in the diff.

## Implementation parts

Each part is one pull request. `docs/glossary.md`, `src/config/codes.ts`, `src/i18n/` and
`CHANGELOG.md` are touched by almost all of them: lines are only added, and the later pull request
rebases.

| Part | What | Touches | Needs |
|---|---|---|---|
| 1 | The `forge` kind in the adapter format, its floors, rules, expressions, read roles and the steps of a review; the built-in `github-forge` (the trial of its review tools is left for before part 6); the types of the manifest, of the forge writes and of `item.code` | `src/tracker/declarative/`, `src/tracker/adapters/github-forge/` (new), `src/tracker/adapter.ts`, `src/tracker/registry.ts`, `src/tracker/conformance.ts`, `src/hooks/arg-rules.ts` (the new rules), `src/board/` (types only) | — (#113 is in `main`) |
| 2 | `factory-repo`: git with checked arguments, and its bundle | `src/repository/` (new), `scripts/bundle.mjs` | the types of 1 |
| 3 | The shell guard as a pure function: command text in, `read`, `local`, `remote` or `unknown` out | `src/hooks/shell-guard.ts` (new) and its test; the list of programs that run others, shared with `src/provider/` | #125 |
| 4 | The bench runs a case on a diff and shows the diff to the judge; a line may start at a station a declared loop returns to; `early` loops, in the preset, the chain, the graph and the generated texts | `src/commands/bench.ts`, `src/preset/`, `src/config/chain.ts`, `src/templates/` | — |
| 5 | The plant and the generators with a second target: keys, `impact`, places, `operation-without-target`, servers, settings, skills | `src/config/`, `src/factory.ts`, `src/generate/`, `src/templates/`, `src/provider/`, `src/commands/doctor.ts` | 1, 2, 4 |
| 6 | The board: forge writes in the batch, findings and their steps, each write to the targets of its kind, `item.code` with the sessions, blocks of the body, results | `src/lote/envelope.ts`, `src/board/` (except the types of part 1) | 1 |
| 7 | The hook: the item of the station, forge decisions, one approval for the steps of a review, the question of a push that changes the CI, the key variables out of each command (confirmed in a real session, also with the variable in the Windows registry), the shell guard and the guard files wired; `session-start` with two servers. Lifts the gate below | `src/hooks/` | 3, 5, 6 |
| 8 | `presets/sdlc` with `implement` and `review`, their bench, the end-to-end test and the guide in both languages | `presets/sdlc/` (new), `src/testing/`, `docs/guide.md`, `docs/guide.pt-BR.md`, `scripts/smoke-pack.mjs` | 4, 7 |
| 9 | The conditions of the merge, `merge_check`, and the station `merge` in `presets/sdlc` | `src/repository/merge-conditions.ts` (new), `src/hooks/`, `presets/sdlc/` | 8 |

- **In parallel:** 1, 3 and 4 (part 3 waits for #125 to merge, whose list it reuses). Part 2 can be written at the same time, against the JSON of
  [contracts/board.md](contracts/board.md), and merges after 1. Then 5 and 6; then 7; then 8; then 9.
- **Gate:** until part 7, `validate` kept refusing a plant with a forge target
  (`single-external-target`), so `main` never had a release that writes to a forge without the guards. Part 7
  lifted it, and the option of the loader that only the tests used is gone.
- Until part 9, the hook refused every merge.
- Parts 1 and 5 also amend spec 008 (the operations of the kind) and spec 007 (where a product must
  live), as [R14](research.md#r14-what-this-changes-in-specs-007-and-008) says.

## Decisions of the owner

| # | Question | Answer |
|---|---|---|
| Q1 | Is the push of the item's branch approved or free? | **Free**, with the limits in code of [R3](research.md#r3-the-class-of-each-operation) |
| Q2 | Outside a station, does a shell `git push` or merge get `ask` or `deny`? | **`ask`** |
| Q3 | Does the factory merge? | **Yes, if** another session reviewed the pull request and it touches nothing of medium or high impact ([contracts/merge.md](contracts/merge.md)). **A person confirms each one** |
| Q4 | How are the findings of a review published? | **As in PR 45 of this repository**: one comment review, a summary on top, each finding on its line, answers in the threads ([contracts/review.md](contracts/review.md)) |
| Q5 | May the forge's token be in an environment variable (`keyEnv`)? | **Yes.** On Windows a variable of the user can still be read from the registry. The hook removes it from the environment of each command, `permissions.deny` refuses the forms that read it, and the token is limited to one repository ([R6](research.md#r6-credentials-out-of-the-agent)) |
| Q6 | Where do the stations live? | **`presets/sdlc`** |
| Q7 | Product names | **`change` and `review-report`** |
| Q8 | Is the push still free when it changes what the CI runs? | **No: a person confirms it.** The forge's adapter says which files, and the change is compared with what the remote has ([R3](research.md#r3-the-class-of-each-operation)) |

Nothing is open.

## Out of scope

- The stations `handoff` (#91), `qa` (#92), `docs` (#93) and `verify`: here only the room for them
  ([contracts/stations.md](contracts/stations.md#room-for-the-next-stations)).
- Deploy and the `release` kind (#77); events, schedules and runs without a person (#78).
- More than one repository per plant, and pull requests from forks.
- Marking a pull request as ready, requesting reviewers, resolving threads.
- Creating or changing branch protection. The guide says what to configure; the factory does not hold a
  token that could.
- Follow-ups of the review as new issues (#88): `create_issue` already exists; the product is #88's.

## Assumptions

- The project's remote accepts the person's own git credentials, as when they push by hand.
- The base branch is protected in the forge. It is the only guard that does not depend on the computer
  the agent runs on ([R5](research.md#r5-what-the-code-refuses-and-what-it-cannot)).
- The tool names of the GitHub server are the ones its documentation lists on the date of this spec;
  part 1 checks them against a recorded tool list.
