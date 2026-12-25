# Data model: plant with products, lines and origins

The engine's in-memory model after reading a plant and a preset of any supported version
([research R8](research.md#r8-the-engine-reads-every-old-shape-into-the-new-model)).

## Entities

### Target

| Field | Type | From v4 | From v1/v2/v3 |
|---|---|---|---|
| `name` | string | block name under `targets` | block name under `trackers` (`tracker.type` in v1) |
| `type` | `local` \| `jira` \| `github` | `type`, default the name | same |
| `enabled` | boolean | `enabled` | same |
| `approval` | `ask` | `approval` | same |
| connection | `mcpServer`, `mcpUrl`, `keyEnv`, `keyHeader`, `project`, `repository`, `issueTypes` | same keys | same keys |

### Origin

| Field | Type | From v4 | From v1/v2/v3 |
|---|---|---|---|
| `name` | string | block name under `origins` | the enabled external target's name |
| `target` | target name | `target` | the enabled external target (`source` does not decide) |
| `trigger` | `manual` | `trigger` | `manual` |

### Product

| Field | Type | From the preset | From the plant |
|---|---|---|---|
| `name` | string | `products[]` (v2) or `states[]` (v1) | key under `products` (v4) or under `trackers.*.states` (v1–v3) |
| `description` | string, optional | `products.<name>.description` (v2) | — |
| `lives` | target name → place | — | `products.<name>.lives` (v4); `states[name]` → `{ status }`, `statesByType[type][name]` → `byType`, `local.states[name]` → `{ column }` (v1–v3) |

A **place** is `{ <word>?: <value>, byType?: { <type>: <value> } }`, where `<word>` is one the target's
adapter offers (`status`, `label`, `column`). It has at most one word, and the word may be missing when
`byType` covers every line the target can take that delivers the product (today's `statesByType`-only
state); see [contracts/configuration.md](contracts/configuration.md#rules).

### Station

| Field | From v2 | From v1 |
|---|---|---|
| `receives` | `receives` | `accepts` |
| `delivers` | `delivers` | `produces` |
| everything else | unchanged | unchanged |

### Line

| Field | From v2 | From v1 |
|---|---|---|
| `name` | key under `lines` | the issue type in lower case |
| `type` | `type` | the route's key |
| `stations` | `stations` | the route's list |
| `delivers` | `delivers` | the last station's `produces` |
| `origin` | the plant's single origin (not a preset key) | the plant's single origin |
| `routes` | `routes` (issue #106): name → `{ stations, delivers }` | — |
| `loops` | `loops` (issue #106): name → `{ from, to, early? }` (`early`: [spec 009, R16](../009-repository-forge/research.md#r16-leaving-a-station-before-the-delivery)) | — |

A line with routes has one **path** per route: the line's stations followed by the route's, ending in
the route's `delivers`. A line without routes has one path, itself.

## Rules `validate` checks

1. Each station in a line receives what the previous one delivers; the first receives nothing or a
   product the issue can already be in (today's `accepts` rule, unchanged).
2. The last station delivers the line's `delivers` (`line-delivers-mismatch`).
3. No two lines share `type` (`duplicate-line`).
4. Every delivered product has a place in every enabled external target, with the exceptions of
   today's `unmapped-state` (`unmapped-product`, spelled out in
   [contracts/configuration.md](contracts/configuration.md#rules)); a place uses only words the adapter
   offers (`unsupported-place`).
5. Exactly one origin, on the enabled external target, with `trigger: manual` (`single-origin`).
6. On a plant on 4 (issue #105, [research R12](research.md#r12-the-chain-validate-checks-issue-105)):
   a line's first station that receives products gets them from outside the line
   or from a declared loop of the line ([spec 009, R14](../009-repository-forge/research.md#r14-what-this-changes-in-specs-007-and-008))
   (`product-without-origin`), never from another line (`implicit-line-dependency`); no station takes
   back what a later station of its line delivers (`line-without-final-product` for the line's own
   product, `undeclared-cycle` for any other).
7. Routes and loops (issue #106, [research R16 to R19](research.md#r16-routes-chosen-by-the-route-field-of-the-product)):
   `route-delivers-mismatch`, `broken-route`, `duplicate-route`, `broken-loop` in the preset; on a
   plant on 4, rule 6 runs on every path, a declared loop is not a way back, and every route ends in
   its final product (`route-without-final-product`).

## Where the generators read

| Generated | Reads | Before (v3 model) |
|---|---|---|
| station skills and inspectors | `Station.receives`, `Station.delivers`, `Line` | `accepts`, `produces`, `routes` |
| `manifest.json` `states` / `statesByType` | `Product.lives[target]` | `trackers.*.states`, `statesByType` |
| board columns | `Product.lives.local.column` | `trackers.local.states` |
| `CLAUDE.md` block, `/factory` router | `Line` | `routes` |
| `docs/agents/issue-tracker.md` | `Product.lives[target]` | `trackers.*.states` |
| `docs/agents/factory-graph.md` (from 4, issue #105) | `Origin`, `Line`, `Station.delivers` | — |

The manifest keeps its current shape (`states`, `statesByType`): the hooks and the board do not
change in this cut.
