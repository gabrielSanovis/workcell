# Contract: preset `presetSchema` 2

Only what changes from `presetSchema` 1
([004/contracts/preset.md](../../004-fabrica-primeiro-corte/contracts/preset.md)).

## `preset.yaml`

```yaml
presetSchema: 2
name: preset-example
version: 1.3.0
motor: ">=0.43.0 <1.0.0"

# Was `states`. A product is a kind of work output; the plant says where it lives.
products:
  refined: { description: "A story with testable criteria and open questions listed" }
  mapped: { description: "An epic with its decisions and their order" }
  specified: { description: "A story or epic with a spec" }
  ready: { description: "Work ready for development" }

# Was `routes`. The name is free; `type` is the issue type the line takes.
lines:
  story: { type: Story, stations: [refine, spec, tickets], delivers: ready }
  epic: { type: Epic, stations: [map, spec, tickets], delivers: ready }
  bug: { type: Bug, stations: [diagnose, decide], delivers: ready }

packs: { ... }      # unchanged
prices: { ... }     # unchanged
```

## Station front matter

```yaml
id: spec
title: write the spec
issueTypes: [Story, Epic]
receives: [refined, mapped]      # was accepts
delivers: specified              # was produces
writes: [update_issue, add_comment, transition_issue]
```

`writes` stays the six tracker writes; operation classes are #74.

## Rules

- `products` is a map (name → optional `description`); the order of the keys is the order of the board
  columns, as `states` was.
- `lines.<name>.delivers` must be the last station's `delivers` (`line-delivers-mismatch`).
- A line has only `type`, `stations` and `delivers`. Two lines with the same `type`: `duplicate-line`.
- Reserved and refused for now: `lines.<name>.receives` and `when` (#80), and `lines.<name>.origin`
  (#78): the preset does not know the names of the plant's origins, so in this version every line
  takes the plant's single origin.

## Compatibility

- The engine reads `presetSchema: 1` as before (states → products, routes → lines named after the type
  in lower case, accepts/produces → receives/delivers).
- A `presetSchema: 2` preset works with plants of `schemaVersion` 1 to 4, as every old plant is read
  into the same model ([research R8](../research.md#r8-the-engine-reads-every-old-shape-into-the-new-model)).
  So its `compat/` plants (on 1 and 2 for the example preset) keep validating, and moving a preset from
  1 to 2, with the same products and stations, is a MINOR of the preset; `preset-check --previous`
  compares the models, not the files.
- `motor` must allow the first engine that reads `presetSchema: 2`.
