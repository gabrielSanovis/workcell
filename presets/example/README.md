# Example preset

The blueprint of a complete line for the factory's first cut: products, lines, stations, machines,
inspections and bench. Data only; `workcell` reads this folder. Copy it into your project
(`preset.uses: ./factory/preset`) or publish your own version on a feed or in a git repository.

Station names, texts and bench cases are in English; the factory's messages follow its `locale`.
The terms follow the [glossary](../../docs/glossary.md).

| Folder or file | What it has |
|---|---|
| `preset.yaml` | name, version, engine range, products, lines, external skill packs and prices per model (`presetSchema: 2`) |
| `stations/` | one station per file: what it receives, what it delivers, the allowed writes, the parameters and the inspection |
| `machines/` | the machine catalog: skill, model and effort, permissions |
| `bench/<station>/` | the bench cases, at least three per station, in a fictional domain (an online bookstore) |
| `compat/` | a minimal `factory.yaml` per version, which every later version must accept |

The format of each file is in
[contracts/preset.md](../../docs/specs/004-fabrica-primeiro-corte/contracts/preset.md), with the
products and lines of `presetSchema: 2` in
[007/contracts/preset.md](../../docs/specs/007-plant-products/contracts/preset.md).

## Lines and stations

| Line | Type | Stations | Delivers |
|---|---|---|---|
| story | Story | refine → spec → tickets | ready |
| epic | Epic | map → spec → tickets | ready |
| bug | Bug | diagnose → decide, then by route: `direct` (ends) or `spec` → spec | `direct`: ready; `spec`: specified |

The Bug line splits after `decide` (`lines.bug.routes`): its decision comment ends with
`route: direct` or `route: spec`, approved in the batch. `spec` takes the Bug through `spec`, which
ends the line in `specified`; `direct` ends the line, and the fix is implemented outside the factory
until implementation joins it (issue #76). The Bug keeps the `ready` status after `decide`: the
route is in the decision, not in the status. The `spec` route does not go on to `tickets` yet:
`tickets` delivers `ready`, which `decide` takes, so the Bug would come back to `decide`. It goes on
when the Bug line gets a product of its own after `decide`. No loop back to `decide` is declared here: the stations that
send work back (`implement`, `review`, `qa`) are in the [SDLC preset](../sdlc/README.md).

| Station | Default machine | Skill ([mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2) | Engine |
|---|---|---|---|
| refine | grill-me | grill-me | opus high |
| map | wayfinder | wayfinder (only draws the map) | opus high |
| spec | spec-mattpocock | to-spec | opus high |
| tickets | tickets-mattpocock | to-tickets | sonnet medium |
| diagnose | diagnose | diagnosing-bugs (up to phase 4, no fix) | sonnet medium |
| decide | decide | grill-me (the fix decision and the route, no fix) | opus high |

The station texts do not mention any tracker format: the station writes the batch in an envelope
with restricted HTML, and the engine converts it for each target
([contracts/lote.md](../../docs/specs/005-board-local/contracts/lote.md)).

## Compatibility

Compatibility is the preset's responsibility, with semantic versioning:

- **MINOR and PATCH** accept every configuration in `compat/` unchanged. A new station comes with a
  default machine and parameters with default values; no line loses a station; no product goes
  away; no station loses a write, a product it receives or a parameter, or changes what it delivers.
- **MAJOR** may remove or rename a station, but only one that was deprecated in an earlier MINOR
  (`deprecated` with `since`, `removedIn`, `replacedBy` and `reason`).

To check before publishing:

```bash
npx workcell preset-check --dir presets/example --previous "@scope/your-preset@1.0.0"
```

Bump the `package.json` version and the `preset.yaml` version together (`preset-check` refuses
different versions), add to `compat/` a minimal `factory.yaml` for the new version and run the
bench of the stations that changed (`workcell bench <station>`).
