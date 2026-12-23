# Contract: when the factory may merge

The conditions of [R4](../research.md#r4-merge-conditions-the-code-checks). They hold for any station that
writes `merge`, and are the same whatever the answer to the open point below. If one fails, the hook
**denies** the call and names it; it does not ask, and nobody can approve around it in the factory. The
person can still merge in the forge.

## Conditions

All are about one commit, the head of the pull request, which is also the `commit` of the call.

| # | Condition | Read from | Message |
|---|---|---|---|
| 1 | the pull request is open, is not a draft, and its base is the target's `base` | the board, read after the review | `merge.notMergeable` |
| 2 | the factory published a review of this commit, and its report does not end with a route back | `code.reviews` | `merge.noReview` |
| 3 | that review came from another session than the implementation | see [Another session](#another-session) | `merge.sameSession` |
| 4 | the checks of this commit pass, and there is at least one | `code.checks` | `merge.checks` |
| 5 | every changed path has low impact | see [Impact](#impact) | `merge.impact`, with the paths |
| 6 | the commit is here, to be compared with the base | git | `merge.unknownCommit` |

Anything not known fails: a read that was not made, a commit without a session, a path without a level.

The call always carries the commit as the expected head, so a push after the check makes the forge refuse
the merge.

## Another session

The provider gives each hook call the id of its session. The model does not write it and cannot choose
it. The hook stores it on the board with what the session did:

- `code.commits[].session`: the session that made each commit;
- `code.deliveries[].session`: the one that opened or updated the pull request;
- `code.reviews[].session`: the one that published the review.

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
  adapter lists in `pipelines` (what the forge runs or obeys, such as `.github/**`).
- Patterns use `/`, are relative to the root, and compare case. `*` does not cross a folder, `**` does.

**The paths come from git, not from the agent:** `git diff --no-renames --name-only <base>...<commit>`, run by
the engine with fixed arguments. With no rename detection, a moved file counts in the old and in the new
path. A base that is behind only adds paths, never hides one.

**The levels come from the base branch:** the engine reads the generated `manifest.json` as committed in the
base (`git show <base>:.claude/factory/manifest.json`). A change to the levels in this pull request, or in a
file not committed, does not count for this pull request.

**What it does not see:** a low path that matters more than its folder says, such as a document the build
reads. The levels are the owner's judgment, by folder.

| Code | When |
|---|---|
| `invalid-impact` | a level other than the three, or a pattern that is empty, absolute or has `..` |
| `impact-all-low` (warning) | a `low` pattern matches everything (`**`) |

## Open point: does a person confirm this merge?

**Not decided.** The owner said a pull request that meets these conditions can be merged by the factory, and
has not said yet whether it goes without a person's confirmation at that moment.

The tension: issue #74 says an irreversible operation has "approval always; no preset turns it off". Spec 008
made it code (R5 and R6: the hook never answers `allow`, `irreversible-needs-approval`, and the generated
`permissions.ask`), principle II says the same of every external write, and #88 has the merge "always by
a person".

| Answer | What the hook does when every condition holds | What changes |
|---|---|---|
| **A. A person confirms** | `ask`, showing the six conditions and what each found | nothing in #74, 008 or principle II |
| **B. It goes by itself** | `allow` | an exception for `merge` in 008 R5 and R6, in principle II, and in #74 and #88; `merge` leaves the generated `permissions.ask`; the plant, never a preset, turns it on, and the board records which conditions held |

**Recommendation: A now**, and B when the review comes from an identity the agent's computer does not hold.
Conditions 2 to 4 are read from the board, a file of that computer: as filters before a person they are
strong, and as the only thing between an agent and `main` they are not.

Until the answer, the spec is A, the stricter one: going from A to B later relaxes one decision, and nothing
else here changes.

## The station

Part 9, after the answer: `merge`, the last of the line, receives `review-report` and delivers `merged`, a
product that lives in `pullRequest: merged`. Its batch is one write:

```html
<write op="merge" issue="SHOP-12" commit="4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c"/>
```

Its machine reads the pull request, the checks and the statuses, calls `merge_check` of `factory-repo`, and
records the batch only if every condition holds; otherwise it says which one failed and leaves the merge to
a person. When `verify` (#88) arrives, it comes before this station, or takes its place.

**In the forge:** the base protected, with pull requests and the CI's checks required. If the protection also
requires an approval, a person has to give it, because the factory never approves
([R9](../research.md#r9-one-review-per-call-and-never-an-approval)): the station then stops at the forge's
refusal. The token needs *Contents: write* only in a plant that uses this station.
