# Research: plant with products, lines and origins

Decisions for [spec.md](spec.md), numbered so the code can cite them (`007 R3`).

## R1. Version numbers: `schemaVersion` 4 and `presetSchema` 2

**Decision:** the plant goes to `schemaVersion: 4`; the preset to `presetSchema: 2`.

**Why:** issue #73 says "schemaVersion: 3", written before 0.41.0 used 3 for the English generated
names. Reusing 3 would make one number mean two shapes.

**Rejected:** a `planVersion` key next to `schemaVersion` (two numbers for one file).

## R2. Keys in English

**Decision:** `targets`, `origins`, `products`, `lives`, `lines`, `receives`, `delivers`, `trigger`.
The sketches in #72 used Portuguese keys (`origens`, `produtos`, `mora`, `esteiras`, `recebe`,
`entrega`).

**Why:** 0.41.0 moved every generated name and diagnostic code to English, and the codebase is English.
The keys are read by people of any language; the `locale` decides the messages, not the keys.

## R3. `trackers` becomes `targets`

**Decision:** rename the block. Each block keeps its keys except `states`, `statesByType` (to
`products`) and `source` (to `origins`).

**Why:** a tracker is one kind of target. #76 adds the repository and the forge, #77 the deploy
target; "tracker" would be wrong for them. The rename is the one place in this cut where a key
disappears, and `migrate` does it.

**Rejected:** keeping `trackers` and adding `targets` later. Two names for the same block across two
versions is what the migration is meant to avoid.

## R4. A product lives in a place per target

**Decision:**

```yaml
products:
  specified:
    lives:
      jira: { status: "Specified", byType: { Incident: "Analysis" } }
      local: { column: "Especificada" }
```

The adapter of each target type declares the places it offers. In this version: Jira `status`, GitHub
`label`, local board `column`. Everything else is `unsupported-place` (FR-011).

**Why:** #72 sketched `lives: jira.issue` (one place). A product lives in each enabled target at once
(the board and Jira), and the place differs by target. A map per target keeps that explicit, which is
what #72 asks for ("the connections must be explicit in the YAML").

**Why the place is a word of the adapter:** principle IV. The core only knows "the product has a place
in that target"; what `status` or `label` means is the adapter's.

**Rejected:** `lives: jira.status` with the status name elsewhere; it splits one fact in two keys.

## R5. A product with no place in the external target is refused in this cut

**Decision:** every product a station delivers needs a place in every enabled external target
(`unmapped-product`, today's `unmapped-state`). A product with no `lives` at all is allowed only if no
station delivers it (`unused-product` warning).

**Why:** #72 says "without `lives`, the product stays on the board". That means a write that goes to
the board and not to the tracker, which is a behaviour change, and this spec promises none. It
belongs with #74, where the adapter declares operation classes.

## R6. Lines replace routes and keep the issue type

**Decision:**

```yaml
lines:
  story: { type: Story, stations: [refine, spec, tickets], delivers: ready }
```

The line's name is free; `type` is the issue type it takes. `origin` is optional and defaults to the
plant's single origin. `delivers` repeats the last station's product so `validate` can check the
chain and #75 can draw it without reading the stations.

**Why:** today `routes` is keyed by issue type (`Story: [...]`). A line needs a name of its own because
#80 adds lines that take a product instead of an issue type.

## R7. Origins: one, manual, in this cut

**Decision:** `origins.<name>: { target: <external target>, trigger: manual }`. Exactly one origin,
and it is the enabled external target. `trigger` accepts only `manual`.

**Why:** today the enabled external target is the source (`source: true`), and the only way in is a
person typing `/factory-<station> KEY`. `event` and `schedule` come with `workcell serve` (#78).

## R8. The engine reads every old shape into the new model

**Decision:** one in-memory model (products, lines, origins, targets). Readers convert:

- plant v1/v2/v3 → model: `trackers.*.states` become products by name; `source: true` becomes the
  origin; `trackers.local.states` become columns;
- preset v1 → model: `states` become products, `routes` become lines named after the type in lower
  case (`Story` → `story`), `accepts`/`produces` become `receives`/`delivers`.

The generators only read the model.

**Why:** FR-009 (identical generated files) is then a property of the generators, tested once, instead
of a promise per version pair. It also lets a v3 plant use a `presetSchema: 2` preset, so the example
preset can move in a MINOR.

## R9. What the migration touches

**Decision:** `workcell migrate` rewrites the plant only. It never rewrites a preset: a preset is
someone else's package. The example preset is converted by hand in the same PR, and its `compat/`
plants stay at their old versions on purpose, since they are what `preset-check` tests against.

## R10. New diagnostic codes

`unmapped-product` (replaces `unmapped-state` for v4 plants; v3 plants keep `unmapped-state`), `unknown-product`,
`unsupported-place`, `unused-product`, `line-delivers-mismatch`, `duplicate-line`, `single-origin`.
All go in the glossary table (FR-012).
