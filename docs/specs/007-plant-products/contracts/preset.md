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
- A line has `type`, `stations` and `delivers`, and optionally `routes` and `loops` (issue #106, below).
  Two lines with the same `type`: `duplicate-line`.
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

## Routes and loops (issue #106)

```yaml
lines:
  bug:
    type: Bug
    stations: [diagnose, decide]
    delivers: ready                 # the product the line splits on: decide's
    routes:
      direct: { delivers: ready }                          # no stations: the line ends at decide
      spec: { stations: [spec], delivers: specified }
    loops:
      rework: { from: review, to: decide }
```

- **`routes.<name>`:** `stations` (optional, default none) added after the line's last station, and the
  route's final product, `delivers`. The station before the split chooses the route with the `route`
  field of the product it delivers: its comment ends with `route: <name>`, approved in the batch
  ([research R16](../research.md#r16-routes-chosen-by-the-route-field-of-the-product)).
- **`loops.<name>`:** `from` and `to`, two stations of the line with `to` earlier than `from` on a path;
  the issue goes back to `to` when `from`'s comment ends with `route: <name>`
  ([research R17](../research.md#r17-loops-a-declared-way-back)).
  With `early: true` (default `false`, [spec 009, R16](../../009-repository-forge/research.md#r16-leaving-a-station-before-the-delivery)),
  `from` leaves before delivering, with only comments in the batch. An engine from before it refuses the key
  (`unknown-field`), so the preset's `motor` must ask for one that has it.
- Names follow the line names (`[a-z][a-z0-9-]*`) and are unique across a line's routes and loops
  (`duplicate-route`): they are values of one field.
- A route's first station enters through the route: it must take the line's issue type
  (`type-not-accepted`), and it does not list the product the line splits on in `receives`. Inside a
  route, each station receives what the previous one delivers (`broken-route`); a route does not
  repeat a station of the line (`broken-route`); it delivers what its last station delivers, or, with
  no stations, what the line delivers (`route-delivers-mismatch`).
- A loop's `to` comes before its `from` on a path of the line and receives what `from` delivers
  (`broken-loop`). With `early`, `to` does not have to receive it, and `from` lists `add_comment` in
  `writes` (`broken-loop`).
- On a plant on 4, every route ends in its final product (`route-without-final-product`), and a way
  back that is not a loop is `undeclared-cycle`
  ([research R18](../research.md#r18-every-route-ends-in-its-final-product)).
- **Compatibility:** `routes` and `loops` exist only in `presetSchema: 2`; `preset.routes` (the
  per-type table older generators read, and `route-lost-station` compares) keeps the line's own
  stations, so adding routes to a line is a MINOR of the preset.
