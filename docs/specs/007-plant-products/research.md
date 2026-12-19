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
(`unmapped-product`), with exactly the exceptions of today's `unmapped-state` (`checkStates`): a
product delivered only by lines whose type the target's `issueTypes` leaves out needs no place there,
and one that `byType` covers for every line the target can take needs no general word. The word is
required only when no line delivers the product; a station outside every line that delivers a
product some line also delivers adds no requirement, as in `checkStates` (`routed`). A product with
no `lives` at all is allowed only if no station delivers it (`unused-product` warning).

**Why:** #72 says "without `lives`, the product stays on the board". That means a write that goes to
the board and not to the tracker, which is a behaviour change, and this spec promises none. It
belongs with #74, where the adapter declares operation classes.

**Why the same exceptions:** a rule stricter than `unmapped-state` would refuse, after `migrate`, plants
that pass `validate` today; and `migrate` would not notice, since its own check (`parseFactoryConfig`)
does not read the preset.

**Rejected:** "a place has exactly one word". `migrate` turns a state that is only in `statesByType`
into a place with only `byType`, so that rule would refuse the plant `migrate` had just written.

## R6. Lines replace routes and keep the issue type

**Decision:**

```yaml
lines:
  story: { type: Story, stations: [refine, spec, tickets], delivers: ready }
```

The line's name is free; `type` is the issue type it takes. `delivers` repeats the last station's
product so `validate` can check the chain and #75 can draw it without reading the stations. Two lines
with the same `type` are `duplicate-line`. Every line takes the plant's single origin; `origin` is not a
preset key in this version, but reserved and refused.

**Why:** today `routes` is keyed by issue type (`Story: [...]`). A line needs a name of its own because
#80 adds lines that take a product instead of an issue type.

**Why no `origin` on the line:** the origins are named in the plant, and a preset is written for any
plant, so it cannot name one. With a single origin there is nothing to choose either.

**Rejected:** an optional `lines.<name>.origin` that defaults to the single origin. It is a key without
a contract the preset could fill in, and it would make `duplicate-line` depend on the origin in one
document and not in the other. How a line picks an origin is for #78, which brings more than one.

## R7. Origins: one, manual, in this cut

**Decision:** `origins.<name>: { target: <external target>, trigger: manual }`. Exactly one origin,
and it is the enabled external target. `trigger` accepts only `manual`. `migrate` makes the origin from
the enabled external target, never from `source`, which in v3 is `true` by default on every external
block, disabled ones included; the local board never becomes an origin.

**Why:** today the enabled external target is the source (`source: true`), and the only way in is a
person typing `/factory-<station> KEY`. `event` and `schedule` come with `workcell serve` (#78).

**Rejected:** one origin per block with `source: true`. With the default, a common v3 plant (`jira`
enabled, `github: { enabled: false }`) would get two origins and fail `single-origin` right after
`migrate`.

## R8. The engine reads every old shape into the new model

**Decision:** one in-memory model (products, lines, origins, targets). Readers convert:

- plant v1/v2/v3 → model: `trackers.*.states` become products by name; the enabled external target
  becomes the origin (`source` does not decide; see R7); `trackers.local.states` become columns;
- preset v1 → model: `states` become products, `routes` become lines named after the type in lower
  case (`Story` → `story`), `accepts`/`produces` become `receives`/`delivers`.

The generators only read the model.

**Why:** FR-009 (identical generated files) is then a property of the generators, tested once, instead
of a promise per version pair. It also lets a plant of any version from 1 to 4 use a `presetSchema: 2`
preset, so the example preset's `compat/` plants (on 1 and 2) keep validating and the preset can move
in a MINOR.

**Rejected:** limiting `presetSchema: 2` to plants 3 and 4. The `compat/` plants of the example preset
are on 1 and 2 and must be accepted unchanged by every later MINOR, so `preset-check` would fail and the
move would have to be a MAJOR.

## R9. What the migration touches

**Decision:** `workcell migrate` rewrites the plant only. It never rewrites a preset: a preset is
someone else's package. The example preset is converted by hand in the same PR, and its `compat/`
plants stay at their old versions on purpose, since they are what `preset-check` tests against.

## R10. Compatibility of `migrate --check` and the lockfile

**Decision:** `migrate --check` keeps today's levels: error only for `schemaVersion` 1 and for a
missing `locale` on 1 or 2, warning `pending-migration` for 2 and 3. `migrate` adds `locale: pt-BR`
only from 1 or 2; from 3 it leaves `locale` as it is. The lockfile gets `schemaVersion` and
`presetSchema` only from plant 4 on; a lockfile without them is read as one of a plant below 4.

**Why:** a project that only updates the engine must keep a green CI (SC-002, SC-005). `planLock`
compares the old lockfile, with only `motor` swapped, with the new one, so a field the old lockfile
lacks would show as a difference in `plan --check`; and an error in `migrate --check` for v3 would turn
every v3 factory red on the day the engine ships.

**Why `locale` only from 1 or 2:** `locale` arrived with v3 in 0.41.0, with `en` as the default. A
missing `locale` means `pt-BR` only in a plant written before the key existed (1 or 2). In a v3 plant
it means `en`, so adding `pt-BR` would turn an English factory Portuguese on `apply`.

**Rejected:** writing the two fields in every lockfile, and having the check ignore them. That hides a
real difference after `migrate`, and "only the lockfile changes" (US2) would then be true by accident.

**Rejected:** writing `locale: en` when migrating from 3. It is the same value, but it adds a line the
user did not write; leaving the key absent keeps the diff of `migrate` to what the version change needs.

## R11. New diagnostic codes

`unmapped-product` (replaces `unmapped-state` for v4 plants; v3 plants keep `unmapped-state`), `unknown-product`,
`unsupported-place`, `unused-product`, `line-delivers-mismatch`, `duplicate-line`, `single-origin`.
All go in the glossary table (FR-012).
