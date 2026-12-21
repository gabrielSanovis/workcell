# Feature Specification: Declarative adapter with operation classes

**Feature Branch**: `claude/issue-107-adapter-spec`

**Created**: 2026-12-20

**Status**: Draft

**Input**: Issue #107 (part 1 of #74, on the model of [spec 007](../007-plant-products/spec.md)): the
tracker adapter stops being TypeScript in the engine and becomes data a preset can ship: the MCP
tools of one server mapped to the operations of a target, with the argument rules (today's `ArgRule`)
and the **class** of each operation. The guards (inspection, approval, stamp) come from the class,
not from a fixed list of writes. Implementation is #108.

## Context

Today each external target is a TypeScript object in `src/tracker/` (`jira.ts`, `github.ts`) that
implements `TrackerAdapter`, registered by hand in `src/tracker/registry.ts`. Plugging a new tool
(another tracker, a forge, a deploy tool) means a new engine version. The guards are tied to that
code too: every tool in `writeTool()` is a write, and every write gets the same treatment from the
`PreToolUse` hook (active station, approved inspection, argument rules against the batch, person's
approval, stamp). There is no way to say "this one is a read", "this one is local and can be undone"
or "this one can never be undone".

The rest of #72 needs exactly that:

- #76 (repository and forge): committing on the item's branch is **local and reversible**, opening a
  pull request is **external**, merging is **irreversible**;
- #77 (release): a production deploy is **irreversible**;
- #78 (event and schedule origins): an automated origin must never reach an irreversible operation
  without a person.

This spec defines the format of a declarative adapter, the four classes and the guard each one
generates, how Jira and GitHub are written in that format, and what stays code. The tracker
behaviour does not change: the Jira and GitHub adapters written as data generate the same files and
the same calls as today.

**Principles this spec touches:**

- Principle I: the agent still writes to a target only through its MCP server. A declarative adapter
  only names that server's tools; it never adds a path around it.
- Principle II: no external write without a person's approval. The class makes it a rule of the
  engine: `external` and `irreversible` always go through approval, and nothing in a preset or plant
  turns that off for `irreversible`.
- Principle IV: the core does not know the target. After this spec the core does not even know the
  tool names: they come from the adapter file.
- Principle VIII: an adapter is configuration under version control, in the preset (or in the engine
  for the built-in ones), with a schema version of its own.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A preset author plugs a new tracker without a new engine (Priority: P1)

A preset author wants the factory to write to a tracker the engine does not ship. They write
`adapters/<type>/adapter.yaml` in the preset: the MCP server's tools, the operation each one does,
its argument rules and its class, plus how the target's text, keys and issue reads look. A plant
with `targets.<name>.type: <type>` then works with the current engine.

**Why this priority**: it is the point of #74. Without it, every tool is an engine release.

**Independent Test**: a test preset ships an adapter for a fake tracker (same operations as Jira,
other tool and argument names); a plant uses it; `validate`, `plan` and `apply` pass; the hook
accepts and refuses the same calls as for Jira, under the fake tool names.

**Acceptance Scenarios**:

1. **Given** a preset with `adapters/acme/adapter.yaml` of kind `tracker` and a plant with
   `targets.acme: { type: acme, ... }`, **When** the engineer runs `workcell validate`, **Then** it
   passes and `apply` generates the station skills, manifest and settings with the `acme` tools.
2. **Given** that adapter, **When** an agent calls an `acme` tool that is in no operation and matches
   no read, **Then** the hook refuses it, as for Jira today (closed by default).
3. **Given** an operation with an argument the adapter gives no rule, **When** the agent sends it,
   **Then** the hook refuses it (`hooks.arg.unexpected`), as today.
4. **Given** an adapter whose type is also a built-in one (`jira`), **When** the engineer runs
   `validate`, **Then** it fails with `adapter-shadows-builtin`.

---

### User Story 2 - The guards come from the class (Priority: P1)

The engineer reads an operation's class in the adapter and knows what the factory does with it:
a read runs freely; a local operation runs if the station's machine can do it; an external one needs
the approved inspection, the person's approval and the stamp; an irreversible one needs all of that
and the person confirming that very call, always.

**Why this priority**: #76 and #77 bring the first operations that are not `external`; the guards
must be right before they exist.

**Independent Test**: an adapter of a test kind with one operation per class; for each one, call the
tool through the hook with and without an active station, an approved inspection, a board approval;
compare the decision with the table in [contracts/guards.md](contracts/guards.md).

**Acceptance Scenarios**:

1. **Given** a `read` operation, **When** the agent calls it outside any station, **Then** the hook
   lets it through and the generated `settings.json` lists it in `permissions.allow`.
2. **Given** a `local` operation the active station's machine can do, **When** the agent calls it,
   **Then** the hook allows it without asking, with no inspection and no stamp; **And** with no active
   station, or with a machine that cannot do it, the hook refuses it.
3. **Given** an `external` operation, **When** the agent calls it, **Then** the hook does what it
   does for a tracker write today (active station, approved inspection, argument rules, stamp, `ask`,
   or `allow` with an unused board approval).
4. **Given** an `irreversible` operation with an unused board approval for that call, **When** the
   agent calls it, **Then** the hook still answers `ask` (the person confirms the call), does not
   reserve the board approval, and stamps `aval de <person> (conversa)` citing the board approval;
   and the generated `settings.json` lists the tool in `permissions.ask`.

---

### User Story 3 - `validate` refuses what would weaken a guard (Priority: P1)

A preset author writes an operation with no class, or marks a merge as `external`, or sets
`approval: board` on an irreversible operation. `validate` refuses the plant that uses that preset
before anything is generated.

**Why this priority**: the class is the guard. An operation without a class, or with a class lower
than what it does, is an external write without the guard it needs (Principle II).

**Independent Test**: one fixture per refusal in [contracts/adapter.md](contracts/adapter.md#rules);
`validate` fails with the code named there, and `preset-check` fails on the preset.

**Acceptance Scenarios**:

1. **Given** an operation with no `class`, **When** the engineer runs `validate`, **Then** it fails
   with `operation-without-class`, naming the adapter and the operation.
2. **Given** an operation whose kind fixes a floor (`merge` is `irreversible` in the `forge` kind)
   declared with a lower class, **When** `validate` runs, **Then** it fails with `class-below-floor`.
3. **Given** an `irreversible` operation with `approval: board` (or any value other than `ask`),
   **When** `validate` runs, **Then** it fails with `irreversible-needs-approval`.
4. **Given** a read pattern that matches the tool of an operation, **When** `validate` runs, **Then**
   it fails with `read-pattern-matches-operation`: an operation cannot be turned into a read by a
   pattern.
5. **Given** a preset adapter that lists an operation's tool in `reads.tools`, or that has a
   `reads.pattern`, **When** `validate` runs, **Then** it fails with `read-tool-is-operation` or
   `preset-read-pattern`; **And** for a preset adapter that passes, `validate` and `plan` list the reads
   it frees (`preset-reads`).

---

### User Story 4 - Existing factories do not notice (Priority: P1)

A project with a plant on `schemaVersion` 1 to 4, using Jira or GitHub, updates the engine. Jira and
GitHub are now declarative adapters shipped with the engine. `workcell apply` rewrites only the
engine's bundles (`hooks.mjs`, `board.mjs`, which change with every engine release that touches them),
the `messages` of `manifest.json` (the hook's texts, which change with every engine release that adds
one) and the lockfile; `plan --check` stays green after it.

**Why this priority**: every factory in use goes through it.

**Independent Test**: for each plant fixture, generate with the engine before and after #108 and
diff: the generated files other than the engine's bundles are byte-identical, `manifest.json` differs
only in `messages`, and the lockfile differs only in `motor` and in the hashes of `hooks.mjs`,
`board.mjs` and `manifest.json`. The unit tests of `jira.test.ts`, `github.test.ts` and of
the batch, run against the declarative adapters, keep their expected output.

**Acceptance Scenarios**:

1. **Given** a `schemaVersion: 4` plant with `targets.jira`, **When** the engine is updated and the
   engineer runs `apply`, **Then** only `.claude/factory/hooks.mjs`, `.claude/factory/board.mjs` and
   the lockfile (`motor` and those two hashes) change.
2. **Given** a `presetSchema` 1 or 2 preset with no `adapters/`, **When** a plant uses it, **Then**
   it loads and generates as before.

### Edge Cases

- Two operations on the same tool (Jira `create_issue` and `create_subtask` are both
  `jira_create_issue`): allowed only with the same class, argument rules, text field and approval;
  otherwise `tool-class-conflict`.
- An adapter that maps only some of its kind's operations: allowed; a station that writes, or a
  machine that can do, an operation the adapter of an enabled target does not map fails with
  `unmapped-operation`.
- An operation name that is not in the adapter's kind: `unknown-operation`. A kind can only be
  extended in the engine (see [research R3](research.md#r3-kinds-the-operation-vocabulary-stays-in-the-engine)).
- A regular expression in the adapter (`keyPattern`, `reads.pattern`, `createdKey`) that does not
  compile: `invalid-pattern`.
- A converter, argument rule or read extractor the engine does not have: `unknown-converter`,
  `unknown-arg-rule`, `unknown-extractor`.
- A preset adapter used by no plant target: no diagnostic (presets can ship adapters for several
  targets).

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The engine MUST read adapters as data in the format of
  [contracts/adapter.md](contracts/adapter.md) (`adapterSchema: 1`), from the engine's own
  `adapters/` (built-in) and from the preset's `adapters/<type>/adapter.yaml`.
- **FR-002**: `targets.<name>.type` MUST resolve to a built-in adapter or to an adapter of the plant's
  preset. A preset adapter with the type of a built-in one MUST be refused (`adapter-shadows-builtin`).
- **FR-003**: Each adapter MUST declare its **kind** (`tracker` in this version). The kind is the
  vocabulary of operations and read roles the engine knows how to drive (board, batch, hooks); it
  stays engine code ([R3](research.md#r3-kinds-the-operation-vocabulary-stays-in-the-engine)).
- **FR-004**: Each operation MUST map to exactly one tool of the adapter's MCP server and MUST
  declare a `class`: `read`, `local`, `external` or `irreversible`. An operation without a class MUST
  be refused (`operation-without-class`); an unknown class too (`unknown-operation-class`).
- **FR-005**: A kind MAY fix a **floor** per operation; an adapter MUST NOT declare a class below it
  (`class-below-floor`). Order: `read` < `local` < `external` < `irreversible`. Every operation of
  the `tracker` kind has floor `external`.
- **FR-006**: The guards MUST be generated from the class as in
  [contracts/guards.md](contracts/guards.md): `permissions.allow` and a free hook for `read`; machine
  permission only for `local`; inspection, argument rules, approval and stamp for `external`; the
  same for `irreversible`, plus `permissions.ask` and a hook that never answers `allow`.
- **FR-007**: An operation MAY declare `approval: board | ask`. `board` (default for `external`) lets
  an unused board approval allow the call; `ask` always asks. An `irreversible` operation MUST have
  `ask`; any other value MUST be refused (`irreversible-needs-approval`). No key of the plant, the
  preset, a station or a machine MAY lower an irreversible operation's approval, now or in a later
  version ([R6](research.md#r6-nothing-lowers-the-approval-of-an-irreversible-operation)).
- **FR-008**: The argument rules MUST be today's `ArgRule` (`content`, `contentList`, `issueKey`,
  `projectKey`, `issueNumber`, `repoOwner`, `repoName`, `free`, `oneOf`, `json`), with today's
  closed-by-default check in the hook. A rule name the engine does not have MUST be refused
  (`unknown-arg-rule`).
- **FR-009**: How a batch write becomes a call (today's `buildCall`) MUST be a template per operation,
  with the closed set of expressions and refusals of [contracts/adapter.md](contracts/adapter.md#call).
- **FR-010**: The conversion of the batch's HTML to the target's markup MUST stay engine code, as
  named converters; the adapter picks one by name, per adapter and per field
  ([R4](research.md#r4-what-stays-code-and-the-decision-for-each-case)).
- **FR-011**: The issue read, the asked key and the created key (today's `readIssue`, `askedKey`,
  `createdKey`) MUST be declared with the closed set of extractors in
  [contracts/adapter.md](contracts/adapter.md#reads-and-keys).
- **FR-012**: The document an adapter generates for the skills (`docs/agents/issue-tracker.md` for a
  `tracker`, today's `issueTrackerDoc`) MUST come from a template per locale in the adapter's folder,
  with the placeholders of the contract.
- **FR-013**: Jira and GitHub MUST ship as built-in declarative adapters, written as in
  [contracts/jira-github.md](contracts/jira-github.md), and `src/tracker/jira.ts` and
  `src/tracker/github.ts` MUST stop implementing `TrackerAdapter` by hand.
- **FR-014**: For every plant that uses only built-in adapters, the generated files other than the
  lockfile, the engine's bundles (`.claude/factory/hooks.mjs`, `.claude/factory/board.mjs`) and
  `.claude/factory/manifest.json` MUST be byte-identical to the ones of the engine before #108;
  `manifest.json` MUST differ only in `messages` (the hook's texts, engine text like the bundles: #112
  adds those of the new guards), and the lockfile only in `motor` and in the hashes of the two bundles
  and of `manifest.json`. The bundles are copies of the engine's code, so they change with #108 like with any engine release that
  touches the hooks or the board.
- **FR-015**: A plant whose target uses a preset adapter MUST record that adapter's path and content
  hash in the lockfile, so `plan --check` sees a change in it.
- **FR-016**: The conformance suite (#59) MUST run against every built-in declarative adapter and
  MUST be runnable by `preset-check` against a preset's adapters.
- **FR-017**: Diagnostic codes added by this spec MUST be in English and in the glossary table.

### Key Entities

- **Adapter**: the data that ties one MCP server to one kind of target: tools, operations, reads,
  text, keys. Built-in (in the engine) or from the preset.
- **Kind**: the vocabulary the engine drives: which operations and read roles exist, and the floor
  of each operation. `tracker` today; `forge` (#76) and `release` (#77) next.
- **Operation**: a named action of a kind (`transition_issue`, `open_pull_request`, `merge`), mapped
  by an adapter to one tool, with argument rules, a call template and a class.
- **Class**: what an operation can do to the world, from `read` to `irreversible`; it decides the
  guard.
- **Guard**: what the engine generates for a class: a permission rule, a hook decision, a stamp.

See [data-model.md](data-model.md).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: With Jira and GitHub as declarative adapters, every plant fixture in the tests generates
  the same files as before #108 except the engine's bundles (`hooks.mjs`, `board.mjs`), the `messages`
  of `manifest.json` and, in the lockfile, `motor` and the hashes of those three files (a test diffs
  them). The fixtures include at
  least one Jira and one GitHub plant, so `docs/agents/issue-tracker.md` is compared for each type.
- **SC-002**: `src/tracker/jira.test.ts`, `src/tracker/github.test.ts`, the batch tests and the hook
  tests pass against the declarative adapters with no change in their expected output.
- **SC-003**: A test preset with a fake tracker adapter (other tool and argument names) runs the
  example factory end to end in the tests (`validate`, `apply`, batch, hook) with no engine change.
- **SC-004**: Each refusal in [contracts/adapter.md](contracts/adapter.md#rules) has a fixture that
  `validate` refuses with its code.
- **SC-005**: For each class, the hook decision matches the table in
  [contracts/guards.md](contracts/guards.md) in a test per row, including the irreversible operation
  with a board approval: answer `ask`, the board approval still unused after the call is refused,
  and the stamp `aval de <person> (conversa)` citing the board approval.
- **SC-006**: `src/tracker/` has no file that names a Jira or GitHub tool; the tool names live only in
  the adapter files.

## Out of scope

- The `forge` and `release` kinds and their operations (#76, #77): this spec fixes only what they need
  from the format (the classes, the floors `merge` and `deploy` = `irreversible`) and reserves the
  names.
- Operations outside an MCP server (shell commands, `git` on the item's branch): #76 decides how a
  `local` operation is reached; here a `local` operation is still an MCP tool.
- Overriding an adapter from the plant (`targets.<name>.operations`, raising a class for one project):
  reserved and refused.
- New converters, new argument rules, new read extractors: each is engine code, added when a target
  needs it.
- Automated approval (`approval: auto`, #78): not added; when it comes, it never applies to
  `irreversible` (FR-007).

## Assumptions

- The preset already decides the machines, skills and writes of each station. A preset adapter adds
  something the preset could not do before: name tools of the target's server as reads, which run with
  no station, inspection, stamp or approval. This is new trust given to the preset, bounded by
  [research R7](research.md#r7-floors-are-the-engines-the-adapter-can-only-raise): a preset adapter's
  reads are exact tool names (no pattern), none can be an operation's tool, and `validate` and `plan`
  list them so the engineer sees what the preset frees. The guards a preset cannot weaken at all are
  the floors and the irreversible approval.
- The MCP servers keep a stable tool and argument surface between minor versions, as today: a change
  in the server is a change in the adapter, released with the preset.
