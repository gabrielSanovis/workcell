# SDLC preset

From the issue to a merged pull request. It has the lines, stations and machines of the
[example preset](../example/README.md) and adds `implement`, `review` and `merge`, which work on the repository of
the project and on its forge. Data only; copy it into your project (`preset.uses: ./factory/preset`)
or publish your own version. A plant uses this preset or the example, not both.

It needs a plant with a forge target. What to put in `factory/factory.yaml`, which permissions the token needs
and what the factory refuses are in the guide, under
[Pull requests and reviews](../../docs/guide.md#pull-requests-and-reviews).

## Lines and stations

| Line | Type | Stations | Delivers |
|---|---|---|---|
| story | Story | refine → spec → tickets | ready |
| epic | Epic | map → spec → tickets | ready |
| build | Subtask | implement → review → merge | merged |
| bug | Bug | diagnose → decide, then by route: `direct` → implement → review → merge, or `spec` → spec | `direct`: merged; `spec`: specified |

The ways back, each one picked by the `route` line that ends a comment or a report the person approved:

| Loop | From → to | When |
|---|---|---|
| `rework` | review → implement | a finding of high or medium severity |
| `rethink-change` | implement → decide | the fix would change a business rule, a contract or stored data; no pull request is opened |
| `rethink-review` | review → decide | the same, found in the review |

The build line has no `decide`. A subtask that would change a business rule stops with a comment, and the person takes
the parent issue up again.

| Station | Default machine | Skill ([mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2) | Engine |
|---|---|---|---|
| implement | implement | tdd | opus high |
| review | review | code-review | opus high |
| merge | merge | none: only the text of the machine | sonnet medium |

The other stations are the example's. Only `decide` differs: it also receives an issue that came back, and moves it to
`ready` again.

`merge` prepares the merge, and the engine decides whether it may happen: the pull request is open and not a draft, another
session reviewed that commit and found nothing above `low`, its checks pass, and every changed path has low impact in the
plant. A person confirms each one. When a condition does not hold, a person merges in the forge, and the item goes on the same way; when the plant gives
`merged` a status in the tracker, `/factory-merge` after it moves the issue. The conditions are in the guide, under
[When the factory may merge](../../docs/guide.md#when-the-factory-may-merge).

`review` should run in a session of its own, so that the reviewer does not carry the context of who wrote the
change. The factory warns when it does not, and that review does not count for a merge.

## Compatibility

The rules are the [example's](../example/README.md#compatibility). The stations the two presets share have the same files,
and a test of the engine compares them: change both.

```bash
npx workcell preset-check --dir presets/sdlc --previous "@scope/your-preset@1.0.0"
```
