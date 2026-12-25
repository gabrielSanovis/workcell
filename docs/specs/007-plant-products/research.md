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

## R12. The chain `validate` checks (issue #105)

**Decision:** on a plant on `schemaVersion` 4, `validate` looks at each line as a whole, on top of the
checks between two stations (`broken-route`) and of the line's `delivers` (`line-delivers-mismatch`):

- **`product-without-origin`:** the first station of a line receives products (`receives` not empty)
  and no station outside the line delivers any of them. The origin brings an issue with no product
  yet, so nothing starts the line. A station outside every line counts as a source: a person runs it
  on any issue (`station-outside-route` already warns about it).
- **`implicit-line-dependency`:** the first station of a line receives a product a station of another
  line delivers. A line that takes the product of another line is #80's `lines.<name>.receives`,
  reserved and refused today, so in this version the dependency cannot be declared and is an error.
- **`line-without-final-product`:** a station takes back the line's own product after a later station
  delivers it, so the line never ends in its final product.
- **`undeclared-cycle`:** a station receives what a later station of the same line delivers (any other
  product): the issue can go back. Declared loops are #106.

A station that receives what it delivers itself (the example's `decide`, `receives: [ready]`,
`delivers: ready`) keeps the product: that is not a loop, and neither are two such stations in a row
with the same product (`decide`, then `approve`, both `ready → ready`). A later station that makes
that product out of another one (`tickets`, `specified → ready`) is a way back to it (issue #106). "Every product cited is declared" is
already `unknown-state` in the preset and `unknown-product` in the plant, so it needs no new code.

**Amended by [spec 009, R14](../009-repository-forge/research.md#r14-what-this-changes-in-specs-007-and-008)
(issue #155):** a declared loop of the line is also a source for the first station's products. A line may
start at a station that receives only what a loop brings back (`implement`, `receives: [review-report]`):
the issue enters new, and in that product on the way back. A product no loop brings still needs its source
outside the line, and an `early` loop (R17) brings none. `implicit-line-dependency` does not change.

**Why only on 4:** the checks can refuse a preset that validates today (a third-party
`presetSchema: 1` whose route starts with a station that receives a product). A plant that did not
migrate keeps the `validate` it had, as principle VIII asks; moving to 4 is the moment to take the
new rules.

**Why no cycle between lines:** every edge between two lines is already `implicit-line-dependency`, so
a valid plant has no such cycle to report.

**Rejected:** `line-without-final-product` as "the line's product is received by another station".
The bug line's `decide` receives `ready` and the story and epic lines deliver it, so the rule would
refuse the example preset.

## R13. The graph: nodes and edges

**Decision:** `workcell plan --json` gains `graph: { nodes, edges }` (the `--json` only grows):

| Node `kind` | `id` | Other fields |
|---|---|---|
| `origin` | `origin:<name>` | `name`, `target`, `trigger` |
| `line` | `line:<name>` | `name`, `type`, `delivers`, `available` (the target has the line's issue type) |
| `station` | `station:<line>/<station>` | `name`, `line` |
| `product` | `product:<name>` | `name`, `final` (some line delivers it) |

| Edge `kind` | From → to |
|---|---|
| `feeds` | origin → line, only when the line is available |
| `starts` | line → its first station |
| `delivers` | station → the product it delivers |
| `receives` | product → the next station of the line, which takes it |
| `ends` | line → its final product |

Nodes come in the order origin, then each line followed by its stations (in the preset's line
order), then the products in the preset's order, only the ones a line's station delivers.

**Why a station node per line:** `spec` and `tickets` are in the story and the epic lines. One node
per line keeps each line a chain you can follow; the products are shared, which is where two lines
meet.

**Why `receives` from the previous station's product, not from every product in `receives`:** the
graph draws the path an issue of that line takes. `spec` also receives `mapped`, but a story never
reaches it with `mapped`.

**Rejected:** `plan --check` and `apply` with the graph in their `--json`. `--check` is a pass or fail
for the CI; it keeps the graph in `--json` (same command), but does not print it in the terminal.
`apply` does not carry it.

## R14. The graph file: `docs/agents/factory-graph.md`, from `schemaVersion` 4

**Decision:** `apply` writes the graph, in Mermaid inside a Markdown file in the factory's `locale`, to
`docs/agents/factory-graph.md`, only for a plant on 4. It is a generated file like
`docs/agents/issue-tracker.md`: it goes into the lockfile's `generated`, `plan --check` fails when it
was edited by hand, and session start warns. `plan` prints the graph for a plant of any version.

**Why `docs/agents/`:** it is already a folder the engine owns (`OWNED_ROOTS`), outside the provider's
folder, so the file needs no adapter, and the agents that read `issue-tracker.md` there find it.
`factory/` belongs to the project (the plant, local machines, the lockfile), so the engine does not
write a whole file there.

**Why only from 4:** a new generated file in a plant on 1, 2 or 3 would turn `plan --check` red on the
day the project only updates the engine (SC-002). It changes one promise of this spec: from 3,
`migrate` + `apply` changes the lockfile **and adds the graph file** (US2, SC-001). No plant on 4 runs
on a released engine yet (4 and the graph ship in the same release), so no CI turns red.

**Rejected:** the graph file for every version, read as absent by an old lockfile. That is what
`checkLocale` does for one field, but for a whole file it would hide a real difference in `plan
--check`.

## R15. How the graph is drawn

**Decision:** `flowchart LR`. The origin is a stadium (`jira · manual`); each line is a subgraph
(`story · Story`) with its stations; products are parallelograms outside the subgraphs, shared by the
lines. The origin points straight at the first station of each line it feeds (Mermaid draws an edge
into a subgraph's own node badly), so `starts` and `ends` are in the `--json` only. Final products get
the class `final` (thick border); lines that are not available, the class `unavailable` (dashed). Mermaid
ids are a letter for the kind and the names, every character outside `[A-Za-z0-9]` written as
`_` and its code point in six hex digits, and `__` between line and station (`s_story__refine`): the
escape has a fixed width and never yields `__`, so two nodes never share an id. The labels carry names only, so the drawing is the same in every `locale`.

## R16. Routes chosen by the `route` field of the product

**Decision (issue #106):** a line of a `presetSchema: 2` preset can split after its last station into
`routes.<name>: { stations, delivers }`. The station before the split chooses one with the `route`
field of the product it delivers: its comment ends with a `route: <name>` line. The person approves it
with the rest of the batch, as every write, and `/factory` follows it. A route with no stations ends
the line there. The line's `delivers` stays the product it splits on (the last station's), so
`line-delivers-mismatch` and the routes table (`preset.routes`) do not change, and adding routes to a
line is a MINOR of the preset (`route-lost-station` compares the line's own stations).

**Why a field and not a product:** a product is a status (or a label, or a column). A new product for
"decided Bug, route spec" needs a place in every plant, so every existing plant (the example's
`compat/` ones included) would fail `unmapped-product`, and `decide` changing what it delivers is an
`incompatible-contract`: a MAJOR. The field rides on the decision the person already approves, and
needs nothing new from the tracker.

**Why the route's first station does not receive the split product:** `receives` is not per issue
type. With `ready` in `spec`'s `receives`, `spec` could take a Story that `tickets` already left in
`ready`. The first station of a route enters through the route; listing the split product is
reported by R18.

**Rejected:** `lines.<name>.by: <field>`, a field name per line. One field, `route`, is enough for the
example and for #88's lines; a second one can come when a line needs it.

## R17. Loops: a declared way back

**Decision:** `loops.<name>: { from, to }`: after `from`, when its comment ends with `route: <name>`,
the issue goes back to `to`, which comes earlier on a path of the line and receives what `from`
delivers (`broken-loop`). A declared loop is not `undeclared-cycle`. Route and loop names share the
field, so they are unique in a line (`duplicate-route`).

**Amended by [spec 009, R16](../009-repository-forge/research.md#r16-leaving-a-station-before-the-delivery)
(issue #155):** a loop may have `early: true` (default `false`). `from` leaves by it **before** delivering:
its batch has only comments on the issue, and the last one ends with `route: <name>`. So `to` does not have
to receive what `from` delivers, and `from` has to list `add_comment` in `writes` (`broken-loop`). An `early`
loop does not declare the way back of a delivered product: if `to` receives it, that is still
`undeclared-cycle` or a line without its final product. In the graph (R19) the `loop` edge has `early: true`,
and its Mermaid label is `"name (early)"`; the generated texts say how the station leaves and that `to`
takes the issue whatever its status.

**In the example preset:** none. The loops #90 asks for start at `implement`, `review` and `qa`, which
come with #76 and #92; declaring one from a station the preset has (`tickets` → `decide`) would be a
loop nobody asked for.

## R18. Every route ends in its final product

**Decision:** on a plant on 4, the checks of R12 run on every path of a line (the line followed by one
route), with the route's `delivers` as the final product, so a route that takes back its own product
is `route-without-final-product` (the line, `line-without-final-product`). A station of another route
of the same line that receives a route's final product also is: it would take an issue that already
ended there. A back edge two routes share is reported once; a declared loop is never one.

**In the example preset:** the `spec` route ends at `spec`, in `specified`. Going on to `tickets` would
end it in `ready`, which `decide` takes: a Bug out of `tickets` looks like one just diagnosed, and
with the old `route: spec` still in its comments it could go round again. A product of its own for a
decided Bug would fix it, but `decide` delivering a new product is a MAJOR (R16); so `tickets` for
Bugs waits for the Bug line to get one, with `implement` (#76).

## R19. Routes and loops in the graph and the generated texts

**Decision:** in the graph (R13), a station a route adds is a node of the line; a `route` edge goes
from the station where the line splits to the route's first station (or to its final product, for a
route with no stations), a `loop` edge from `from` to `to`, and each route has its own `ends`; all
three carry `route`. Mermaid draws `-->|name|` and `-.->|name|`. The `CLAUDE.md` block names the
routes and loops after the line's stations; the `/factory` router lists, after the line's steps, what
each `route` value leads to, numbered on from the line, and the loops; a station that opens a route
says it enters when the decision ends with `route: <name>`. A line without routes or loops generates
the same text as before.

New diagnostic codes, in the glossary: `route-delivers-mismatch`, `route-without-final-product`,
`duplicate-route`, `broken-loop`.
