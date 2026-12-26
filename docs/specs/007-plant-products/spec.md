# Feature Specification: Plant with products, lines and origins

**Feature Branch**: `docs/issue-73-plant-spec`

**Created**: 2026-12-18

**Status**: Draft

**Input**: Issue #73 (part of #72): the internal products of the factory stop being tracker statuses
and become named products that say where they live; stations declare what they receive and deliver;
routes become lines with an origin; the tracker adapter splits into origin (where raw material comes
from) and target (where a product lives). Jira and GitHub stay the only trackers. Nothing in the
behaviour changes.

## Context

Today a station says `accepts: [refined]` and `produces: specified`, and the plant translates each
state into a tracker status (`trackers.jira.states.specified: "Specified"`). The "spec product" is "the
issue in status Specified". Every other part of #72 depends on changing that model first:

- a product that lives somewhere other than a status (a spec in the repository, a pull request, a
  release, #76 and #77);
- raw material that is not an issue picked by a person (an alert from a monitoring tool, a schedule,
  #78 and #79);
- a line that receives the product of another line (the security lab, #80);
- a graph of the whole plant checked by `validate` and drawn by `plan` (#75).

This spec only changes the **shape** of the configuration and of the engine's model. Every product
still lives as a tracker status (or a GitHub label) and as a board column, and every write is still
one of the six tracker writes. What it buys is the vocabulary the next specs need, with a migration
that keeps every existing factory working.

**Principles this spec touches:**

- Principle VIII: the configuration changes only with a new `schemaVersion` and `workcell migrate`.
  `schemaVersion` 3 (English generated names, 0.41.0) stays accepted until the next MAJOR, and so do
  1 and 2.
- Principle IV: the core does not know the tracker. A product's place (`status`, `label`) is a word
  the adapter defines, not the core.
- Principle II: nothing about approval changes. A product that lives outside a tracker status is
  refused in this cut, so no new kind of external write appears.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The engineer reads the plant as products and lines (Priority: P1)

The engineer who sets up the factory opens `factory/factory.yaml` and reads, in order: the targets
(where things live), the origins (where raw material comes from), the products (each with where it
lives in each target) and, through the preset, the lines (which stations turn an origin's raw
material into which final product). Nothing has to be inferred from status names.

**Why this priority**: it is the point of the change. Without it, #75 to #80 have nowhere to attach.

**Independent Test**: write a `schemaVersion: 4` plant for the example preset, run `workcell
validate` and `workcell plan`, and compare the generated files with the ones a `schemaVersion: 3`
plant produces today.

**Acceptance Scenarios**:

1. **Given** a `schemaVersion: 4` plant with `targets`, `origins` and `products`, **When** the engineer
   runs `workcell validate`, **Then** it passes, and `workcell apply` generates the same skills,
   agents, hooks, manifest, settings and docs as the equivalent `schemaVersion: 3` plant.
2. **Given** a product the preset's stations deliver that has no place in the source target, **When**
   the engineer runs `validate`, **Then** it fails with `unmapped-product`, naming the product and the
   target, as `unmapped-state` does today.
3. **Given** a product with a place the adapter does not know (`jira: { description: ... }`), **When**
   the engineer runs `validate`, **Then** it fails with `unsupported-place`, saying the places this
   adapter offers in this version.
4. **Given** a target whose `issueTypes` lists `Story` but not `Bug`, and a product delivered only by
   the `bug` line, with no place for it in that target, **When** the engineer runs `validate`, **Then**
   it passes: as with `unmapped-state` today, a product delivered only by lines the target cannot take
   needs no place there.
5. **Given** a product with no general place in the target and a `byType` place for every line the
   target can take that delivers it (`jira: { byType: { Story: "Specified", Epic: "Specified" } }`),
   **When** the engineer runs `validate`, **Then** it passes, as a state only in `statesByType` does today.

---

### User Story 2 - An existing factory migrates without noticing (Priority: P1)

A project on `schemaVersion` 1, 2 or 3 runs `workcell migrate`. The plant goes to version 4 with its
comments and key order kept where the key still exists. From 3, `workcell apply` afterwards changes
only the lockfile, and adds the plant graph, `docs/agents/factory-graph.md` (issue #105,
[research R14](research.md#r14-the-graph-file-docsagentsfactory-graphmd-from-schemaversion-4)).
From 1 or 2, it changes what the move to 3 changes today (the English generated
names of 0.41.0 and the installer's name), plus the graph, and nothing more.

**Why this priority**: every factory in use goes through it; a migration that changes generated files
would change behaviour.

**Independent Test**: for each test fixture of version 3, run `migrate`, then `apply`, and diff the
generated files: only the lockfile differs. For the `compat/` plants of the example preset (versions 1
and 2) and the fixtures of 1 and 2, compare `migrate` + `apply` on the new engine with `migrate` +
`apply` on 0.41.0: the generated files are the same except the lockfile.

**Acceptance Scenarios**:

1. **Given** a `schemaVersion: 3` plant with `trackers.jira.states` and `statesByType`, **When** the
   engineer runs `workcell migrate`, **Then** the plant has `targets`, `origins` and `products` with
   the same statuses, and `migrate --check` passes.
2. **Given** the migrated plant, **When** the engineer runs `workcell apply`, **Then** only
   `factory/factory.lock.json` changes, and `docs/agents/factory-graph.md` is created (R14).
3. **Given** a `schemaVersion: 3` plant that was not migrated, **When** the engineer runs `validate`,
   **Then** it passes with the `old-schema` warning, which points to `workcell migrate`.
4. **Given** a `schemaVersion: 3` plant that was not migrated and a CI that runs `migrate --check`,
   **When** the project updates only the engine, **Then** `migrate --check` exits 0 with the
   `pending-migration` warning, as it does for a v2 plant today.
5. **Given** a v3 plant where `jira` is enabled and `github: { enabled: false }` (both with the
   default `source`), **When** the engineer runs `migrate`, **Then** the plant has one origin, `jira`.
6. **Given** a `schemaVersion: 3` plant without `locale`, **When** the engineer runs `migrate`, **Then**
   the plant still has no `locale` (an English factory), and `apply` changes only the lockfile.

---

### User Story 3 - A preset author writes products and lines (Priority: P2)

A preset author writes `presetSchema: 2`: `products` instead of `states`, `lines` instead of
`routes`, and `receives` / `delivers` in each station instead of `accepts` / `produces`. The engine
reads a `presetSchema: 1` preset as before, so plants on old presets keep working.

**Why this priority**: the example preset moves to the new vocabulary in the same release, but
third-party presets must not break.

**Independent Test**: load the example preset in both schemas and compare the engine's model; run
`workcell preset-check --previous` on the converted preset.

**Acceptance Scenarios**:

1. **Given** the example preset in `presetSchema: 2`, **When** a plant uses it, **Then** the generated
   files are the same as with the `presetSchema: 1` version.
2. **Given** a third-party preset in `presetSchema: 1`, **When** a `schemaVersion: 4` plant uses it,
   **Then** it loads, with states read as products and routes as lines.
3. **Given** a `presetSchema: 2` preset and a plant of `schemaVersion` 1, 2 or 3, **When** the engineer
   runs `validate`, **Then** it passes: the plant's states give each product its status by name, as the
   engine reads every old plant into the v4 model anyway (FR-009). This is what lets the example
   preset move to `presetSchema: 2` in a MINOR.
4. **Given** the example preset converted to `presetSchema: 2`, **When** `workcell preset-check` runs,
   **Then** its `compat/` plants (`1.0.0-minimal.yaml` in `schemaVersion` 1, `1.1.0-trackers.yaml` in
   2) still validate unchanged.

### Edge Cases

- A product delivered by no station and received by none: warning `unused-product`, not an error.
- A line whose last station's product differs from the line's `delivers`: error `line-delivers-mismatch`.
- Two lines with the same issue type: error `duplicate-line`, as two routes for one type cannot exist
  today. Every line takes the plant's single origin in this version, so the origin plays no part.
- A plant with an origin whose target is not the enabled external target: error, because this version
  has exactly one origin (`single-origin`).
- `statesByType` in v3 becomes `byType` inside the product's place; a product that only has by-type
  statuses keeps working without a general one, as today, and `migrate` writes it as a place with only
  `byType` (`lives.jira: { byType: {...} }`).
- The local board's column names (`trackers.local.states`) become `lives.local.column` per product.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The engine MUST accept `schemaVersion: 4` with `targets`, `origins` and `products`, as in
  [contracts/configuration.md](contracts/configuration.md).
- **FR-002**: `trackers` MUST be renamed `targets` in version 4, with the same keys per block except
  `states` and `statesByType`, which move to `products`, and `source`, which moves to `origins`.
- **FR-003**: `origins.<name>` MUST name a target and a trigger. In this version the only trigger is
  `manual` and there is exactly one origin, on the enabled external target.
- **FR-004**: `products.<name>.lives` MUST map each target to the product's place there. The adapter
  declares which places it offers: Jira offers `status`, GitHub offers `label`, the local board offers
  `column`. Every product a station delivers MUST have a place in every enabled external target, with
  the exceptions `unmapped-state` has today (see
  [contracts/configuration.md](contracts/configuration.md#rules)). **Amended by
  [spec 009, R14](../009-repository-forge/research.md#r14-what-this-changes-in-specs-007-and-008) (issue #165):**
  in a plant with a forge, the place may be in the tracker, in the forge or in both.
- **FR-005**: A place MAY have `byType`, the place for issues of one type (today's `statesByType`). A
  place has at most one word of the adapter; the word MAY be missing when `byType` covers every line
  the target can take that delivers the product.
- **FR-006**: The engine MUST accept `presetSchema: 2` with `products`, `lines`, and stations with
  `receives` and `delivers`, as in [contracts/preset.md](contracts/preset.md), and MUST keep reading
  `presetSchema: 1`.
- **FR-007**: `lines.<name>` MUST declare the issue type it takes (`type`), its `stations` in order and
  the product it `delivers`, and nothing else in this version (no `origin`: the line takes the plant's
  single origin); `validate` MUST check that each station receives what the previous one
  delivers (or nothing, for the first) and that the last one delivers the line's product.
- **FR-008**: `workcell migrate` MUST take a plant from version 1, 2 or 3 to 4, keeping comments and key
  order where the key survives, as in [contracts/cli.md](contracts/cli.md).
- **FR-009**: The engine MUST build the same in-memory model from a v3 plant with a v1 preset and from
  the migrated v4 plant with the converted v2 preset; the generated files other than the lockfile MUST
  be byte-identical.
- **FR-010**: From `schemaVersion` 4 on, the lockfile MUST record the plant's `schemaVersion` and the
  preset's `presetSchema`. The lockfile of a plant on 1, 2 or 3 MUST NOT have them, so an engine update
  alone writes the same lockfile as 0.41.0, and a lockfile without them MUST be read as one of a plant
  below 4 (as `checkLocale` reads a lockfile without `locale` as `pt-BR`).
- **FR-011**: Places other than the ones in FR-004 (`description`, `comment`, a repository path, a pull
  request) MUST be refused with `unsupported-place` in this version; they belong to #74 and #76. **Amended by
  [spec 009, R14](../009-repository-forge/research.md#r14-what-this-changes-in-specs-007-and-008) (issue #165):** a
  forge target takes `pullRequest`; `repo`, `description`, `comment` and `release` stay reserved.
- **FR-012**: Diagnostic codes added by this spec MUST be in English and in the glossary table.

### Key Entities

- **Target**: a place where products live and writes go (today's tracker block): the local board, Jira,
  GitHub.
- **Origin**: where raw material comes from and what wakes the factory. In this version: one, on the
  external target, triggered by a person (`/factory-<station> KEY`).
- **Product**: a named kind of work output (`refined`, `specified`, `ready`). It lives somewhere in each
  target; in this version, always as a status, a label or a column.
- **Station**: receives products (or raw material) and delivers one product.
- **Line**: the chain of stations that takes one issue type from an origin to a final product (today's
  route).

See [data-model.md](data-model.md).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For every `schemaVersion: 3` plant fixture in the tests, one of them without `locale`,
  `migrate` + `apply` changes no generated file other than the lockfile, and adds only the plant
  graph (R14; the plant without `locale` stays in English). For the plants on 1 and 2 (the `compat/`
  plants of the example preset and the fixtures), `migrate` + `apply` gives the same generated files,
  except the lockfile, as `migrate` + `apply` on 0.41.0, and the plant graph (R14).
- **SC-002**: `workcell plan --check` of a factory that has not migrated stays green on the new engine,
  with the lockfile 0.41.0 wrote (a test keeps one such lockfile as a fixture).
- **SC-003**: The example preset in `presetSchema: 2` passes `preset-check --previous` against 1.2.0 as
  compatible (a MINOR), because the plant-facing contract did not change.
- **SC-004**: No test of hooks, board, batch or generation changes its expected output.
- **SC-005**: `workcell migrate --check` exits 0 with the `pending-migration` warning on a
  `schemaVersion` 3 plant, with or without `locale`, and on a 2 plant that has `locale`; it exits with
  an error only for 1, or for a 2 plant without `locale`.

## Out of scope

- Products that live outside a status, label or column (#74, #76); events and schedules as origins
  (#78); watchers (#79); lines that receive another line's product and `when` triggers (#80). This
  spec reserves their keys (see the contract) and refuses them.
- The graph in `plan` and the chain in `validate` (#75) came later, with #105: research R12 to R15.

## Assumptions

- The example preset is the only first-party preset; its `presetSchema: 2` version ships in the same
  release as the engine.
- Third-party presets in `presetSchema: 1` are rare but exist; reading them is cheap, so it stays until
  the next MAJOR of the engine.
