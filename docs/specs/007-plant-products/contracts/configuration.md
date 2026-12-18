# Contract: configuration `schemaVersion` 4

Only what changes from `schemaVersion` 3
([005/contracts/configuracao.md](../../005-board-local/contracts/configuracao.md), with the English
generated names of 0.41.0).

## `factory/factory.yaml`

```yaml
schemaVersion: 4
name: my-project
locale: en

preset:
  uses: ./presets/example

# Where products live and writes go. Was `trackers`; same keys per block, without states,
# statesByType and source.
targets:
  local: {}                      # the board; optional, cannot be disabled
  jira:
    mcpServer: mcp-atlassian
    mcpUrl: "https://mcp.example.com/jira-mcp/mcp"
    keyEnv: TRACKER_MCP_KEY
    project: DEMO
    approval: ask
    issueTypes: { Story: Story, Epic: Epic, Bug: Bug, Subtask: Sub-task, Decision: Task }

# Where raw material comes from and what wakes the factory. This version: exactly one, manual.
origins:
  jira: { target: jira, trigger: manual }

# Where each product lives in each target. The words (status, label, column) are the adapter's.
products:
  refined:
    lives:
      jira: { status: "Refined" }
      local: { column: "Refined" }
  mapped:
    lives:
      jira: { status: "Mapped" }
  specified:
    lives:
      jira: { status: "Specified", byType: { Incident: "Analysis" } }
  ready:
    lives:
      jira: { status: "Ready for dev" }

stations:
  refine: { machine: grill-me }

limits: { minutesPerRun: 45 }
```

## Rules

- **`targets.<name>`:** the keys of today's `trackers.<name>` block except `states`, `statesByType` and
  `source`. Exactly one enabled external target, as today.
- **`origins.<name>`:** `target` (a target name) and `trigger`. In this version, exactly one origin,
  its target is the enabled external target, and `trigger` is `manual` (`single-origin` otherwise).
  Reserved and refused for now: `trigger: event | schedule`, `filter` (#78).
- **`products.<name>`:** names come from the preset. `lives` maps a target name to a place.
  - A place has at most one word the target's adapter offers: Jira `status`, GitHub `label`, local
    `column`. Anything else is `unsupported-place` (reserved: `description`, `comment`, `repo`,
    `pullRequest`, `release`; #74, #76, #77). The word may be missing only when `byType` covers the
    product for every line below (see `unmapped-product`); a place with neither is `unmapped-product`.
  - `byType` (optional) maps a preset issue type to the place for issues of that type; it is today's
    `statesByType` and keeps its rules (`unknown-type`, `shared-type`, `general-status-for-type`).
  - **`unmapped-product`** is today's `unmapped-state` (`checkStates` in
    `src/config/factory-config.ts`) with the same exceptions, for each enabled external target and
    each product a station delivers:
    - a product that no line delivers (only stations outside every line deliver it) needs the
      adapter's word, since such a station runs with any issue type;
    - otherwise, even when a station outside every line also delivers it, take the lines with a station that delivers the product and whose `type` the target
      can take (the target has no `issueTypes`, or lists the type there). The product needs the word,
      unless `byType` has it for every one of those lines. When there are none (the target's
      `issueTypes` leaves out every such line), the product needs no place in that target.
  - A product with no `local` place has a column named after it, as today.
  - A product of the plant that the preset does not have: `unknown-product`.
- **Lines** are the preset's (see [preset.md](preset.md)). In this version the plant does not add or
  override lines.
- **Unchanged:** `name`, `locale`, `preset`, `stations`, `defaults`, `limits`, and the secret rules.

## Older versions

`schemaVersion` 1, 2 and 3 stay accepted until the next MAJOR of the engine, with the
`old-schema` warning that points to `workcell migrate`. They are read into the same model
([data-model.md](../data-model.md)).
