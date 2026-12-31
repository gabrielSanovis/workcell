# Contract: when the factory may merge

The conditions of [R4](../research.md#r4-merge-conditions-the-code-checks). They hold for any station that
writes `merge`. If one fails, the hook
**denies** the call and names it; it does not ask, and nobody can approve around it in the factory. The
person can still merge in the forge. If all hold, [a person confirms](#a-person-confirms).

## Conditions

All are about one commit, the head of the pull request, which is also the `commit` of the call. The code is in
`src/repository/merge-conditions.ts`: the hook and `merge_check` run the same one.

| # | Condition | Read from | Name in the report |
|---|---|---|---|
| 1 | the pull request is open, is not a draft, and its base is the target's `base` | the board, [read after](#when-the-reads-are-made) the review and the batch of the merge | `pullRequest` |
| 2 | the factory published a review of this commit, and its report neither ends with a route back nor has a finding above `low` | `code.reviews` | `review` |
| 3 | that review came from another session than the implementation | see [Another session](#another-session) | `session` |
| 4 | the checks of this commit pass, and there is at least one | `code.checks`, [read after](#when-the-reads-are-made) the batch of the merge | `checks` |
| 5 | every changed path has low impact | see [Impact](#impact) | `impact`, with the paths |
| 6 | the commit and the base's commit on the remote are here, and the diff between them is not empty | git, see [Impact](#impact) | `commits` |
| 7 | only in a plant with a product in `pullRequest: comment`: the last report of each such station about this commit exists, came after the review of 2, and has no route back (#92) | `code.reports` | `report` |

Anything not known fails: a read that was not made, a commit without a session, a path without a level. When
git cannot tell the change, 3 and 5 fail with 6. With two factory reviews of the same commit, the last one counts.

**A serious finding refuses the merge by itself.** The review's inspection asks for a route back with a `high` or
`medium` finding, but an inspector is a model: a report without the line would pass as clean. The severities are on the
board, so the code looks at them too.

**A report that lives on the issue is not checked.** The engine only knows the route of what it published in the forge, so with
`qaReport: issue` the seventh condition does not exist, and the machine of `merge` is the one that reads that report.

### When the reads are made

The base of a pull request can change in the forge with no new commit, and the merge would go to the new one while the question
still shows the old one. So the board has to have read the pull request, and every part of the checks, **after
the batch of the merge was recorded**. The hook compares with the instant of the write it is about to let go.

| Moment | Who | The reads have to come after |
|---|---|---|
| before the batch | the station and its inspector, with `merge_check` | the review, for the pull request |
| the batch is on the board | `merge_check`, when the merge of that commit waits there | the batch too |
| the call | the hook | the batch too |

The order of the station is then: read, `merge_check`, inspection, batch, read again (the checks, then the pull request), and
the call. What changes in the forge between that last read and the click is not seen, except a push, which the expected head catches.

**Checks the token cannot read** are not known to pass. GitHub offers no permission for them to fine-grained tokens, so in a
private repository the factory refuses, says why, and **the person merges in the forge** (decided by the owner). Another way
to read them is #173.

The call always carries the commit as the expected head, so a push after the check makes the forge refuse
the merge.

## Another session

The provider gives each hook call the id of its session. The model does not write it and cannot choose
it. The hook stores it on the board with what the session did:

- `code.commits[].session`: the session that made each commit;
- `code.deliveries[].session`: the one that opened or updated the pull request, the session of `handoff` included;
- `code.reviews[].session`: the one that published the review, and `origin`, how: `station` when the same session
  recorded the batch of that review, `other-batch` when it sent the one of another session, `fork` or `subagent`. Only `station` counts.

**The batch is compared by its id** (the hash of the station, the issue and the text), which the hook keeps in the session
that recorded it, and not by the name of the station. The board keeps one review of the item at a time, so another session, the author's included,
may have recorded its own in the place of the one this session wrote.

The condition: the review's session is in none of the other two lists, for all the commits between the
base and the head. A commit that is not in `code.commits` (a person pushed it by hand) has no known
session, so the condition fails and the merge is a person's.

**A copy of the conversation is not another session.** The provider can fork a session: the copy gets a new
id and keeps everything the implementer said. The session start tells the hook it is a fork, but not of
which session, so a review from **any** forked session does not count. Neither does one published by a
subagent's call, since the provider does not document which id it carries.

**What this proves, and what it does not.** It proves that the factory's own record has two sessions. It
does not prove that the reviewer read well, nor that nobody edited the record: the board is a file of
the same person's computer, which a shell command can write. The board's folder is among the
[guard files](guards.md#guard-files), which stops the editing tools and not the shell. Proof that does not
depend on this computer needs a second identity in the forge (#78).

`/factory-review` warns at the start when its session is one of the implementer's: the review is still useful,
but it will not count for a merge.

## Impact

Declared in the plant, by path:

```yaml
targets:
  code:
    impact:
      low: ["docs/**", "README*.md", "examples/**"]
      medium: ["src/i18n/**"]
      high: ["src/hooks/**", "src/config/**"]
```

- Only `low` can be merged. `medium` and `high` differ in the message and in what the person sees.
- **A path no pattern matches is `high`.** Without `impact`, everything is, and the factory never merges.
- A path that matches patterns of two levels has the higher one. The change has the level of its highest path.
- **Always `high`, and no plant lowers it:** the [guard files](guards.md#guard-files), and the paths the
  adapter lists in `pipelines` and `ci` (what the forge runs or obeys, such as `.github/**`).
- Patterns use `/`, are relative to the root, and compare case. `*` does not cross a folder, `**` does.

**The paths come from git, not from the agent:** `git diff --no-renames --name-only <base>...<commit>`, run by
the engine with fixed arguments. **`<base>` is the hash of the base's commit on the remote**, asked for at that
moment by the hook itself, not a branch name nor what `merge_check` found before
([The base](repository-server.md#the-base)). An empty diff is refused: it means a wrong base, or nothing to merge.
With no rename detection, a moved file counts in the old and in the new
path.

**The levels come from the base branch:** the engine reads the generated `manifest.json` as committed in the
same base commit (`git show <base>:.claude/factory/manifest.json`). A change to the levels in this pull request, or in a
file not committed, does not count for this pull request. Without that file there, or with levels in another shape, every path is
`high`. The `pipelines` and `ci` of both the base and the manifest here count.

**What it does not see:** a low path that matters more than its folder says, such as a document the build
reads. The levels are the owner's judgment, by folder.

| Code | When |
|---|---|
| `invalid-impact` | a level other than the three, or a pattern git never writes a path as, which would match nothing: empty, absolute, with `.`, `..` or an empty part (`./x`, `x/`, `x//y`), or with a space at the ends |
| `impact-all-low` (warning) | a `low` pattern matches everything (`**`) |

## A person confirms

**Decided by the owner:** when every condition holds, the hook answers `ask`, and the merge happens only if a
person accepts it at that moment. The question shows the commit, every condition and what each one found.

`merge` stays `irreversible` like any other: a board approval is quoted and not spent, the tool is in the
generated `permissions.ask`, and nothing in a preset or in the plant turns it off (#74, spec 008 R5 and R6).

**Why the conditions, if a person decides:** they are what the person cannot see in a second, and what an
agent could get wrong when it says "ready to merge". They are read from the board, a file of this computer,
so they are strong as a filter before a person and would be weak alone.

#88 has the merge "always by a person". It still is one who decides; the factory makes the click.

## The station

`merge`, the last of the line, receives `qa-report` and delivers `merged`, a
product that lives in `pullRequest: merged`. Its batch is one write:

```html
<write op="merge" issue="SHOP-12" commit="4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c"/>
```

The machine has no skill of a pack: its text is all it needs, so `tooling` became optional in a machine with a text.

Its machine reads the pull request, the checks and the statuses, calls `merge_check` of `factory-repo`, and
records the batch only if every condition holds; otherwise it says which one failed and leaves the merge to
a person.

**When a person already merged,** the read of the pull request moves the item on the board, but not the issue in the
tracker. In a plant that gives `merged` a status there, the station then records only the transition, and its inspection
accepts that batch if the pull request is merged into the target's `base`; the conditions above are of a merge that did not happen yet. In a private
repository, where a person always merges, this is how the issue gets its status. Without a status there is no batch.

When `verify` (#88) arrives, it comes before this station, or takes its place.

**In the forge:** the base protected, with pull requests and the CI's checks required. If the protection also
requires an approval, a person has to give it, because the factory never approves
([R9](../research.md#r9-one-review-with-each-finding-on-its-line-and-never-an-approval)): the station then stops at the forge's
refusal. The token needs *Contents: write* only in a plant that uses this station.
