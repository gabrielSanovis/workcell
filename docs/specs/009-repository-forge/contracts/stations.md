# Contract: the stations `implement` and `review`

At contract level: what each receives, delivers, may write and is inspected on. The machines' texts and
skills came in part 8: `tdd` for `implement` and `code-review` for `review`. They live in `presets/sdlc` (`presetSchema: 2`), with the stations of the example
preset that the lines need.

**Added in part 8:** `decide` also writes `transition_issue`, since a Bug that came back by `rethink-review` is in
`review-report` and the route `direct` starts from `ready`. The inspector of `implement` reads the change with
[`branch_diff`](repository-server.md#branch_diff): it has no shell, and there is no pull request yet.

**Added after this contract:** `merge` (#172, [merge.md](merge.md)), and `handoff` (#91, [below](#handoff)), between
`implement` and `review`. The excerpt of the lines is the one of part 8; the preset has the current one.

## Lines

```yaml
# presets/sdlc/preset.yaml (excerpt)
products:
  ready: { description: "Work ready for development" }
  change: { description: "The ticket's change, in a pull request" }
  review-report: { description: "The review of a change, tied to the commit it read" }

lines:
  build:
    type: Subtask                    # a ticket of the station tickets
    stations: [implement, review]
    delivers: review-report
    loops:
      rework: { from: review, to: implement }
  bug:
    type: Bug
    stations: [diagnose, decide]
    delivers: ready
    routes:
      direct: { stations: [implement, review], delivers: review-report }
      spec: { stations: [spec], delivers: specified }
    loops:
      rework: { from: review, to: implement }
      rethink-change: { from: implement, to: decide, early: true }
      rethink-review: { from: review, to: decide }
```

The two `rethink` loops are the way back #90 asks for. `rethink-review` starts from a delivered report, so
`decide` also receives `review-report`. `rethink-change` is `early`: `implement` leaves with only a comment on
the issue, before delivering ([R16](../research.md#r16-leaving-a-station-before-the-delivery)). In the `build` line there is no `decide`: a ticket that turns out to change a business
rule stops with a comment, and the person takes the parent issue back.

A route that ends the line (`route: done`) is not needed: a report without a route line ends it.

## `implement`

```yaml
id: implement
title: implement a ticket
issueTypes: [Subtask, Bug]
receives: [review-report]            # only by the loop; the first time it receives a new ticket
delivers: change
writes: [start_branch, commit, push_branch, open_pull_request, update_pull_request, reply_review_comment, add_comment, transition_issue]
defaultMachine: implement
inspection:
  maxReturns: 2
  checks:
    - the commit in the batch is the tip of the item's branch, and the diff read is baseCommit...commit, with the baseCommit branch_status gave
    - every change in the diff serves an acceptance criterion of the ticket; nothing beyond the ticket
    - there is a test that fails without the change, or the batch says why none is possible
    - the project's checks were run on that commit and their result is quoted
    - on a rework, each finding of the last report is answered, one by one, with file and line
    - "a change to a business rule, a contract or stored data is not implemented: the batch has only a comment, with the declared way back when the line has one"
    - no secret, generated file or guard file is in the diff, and what commit listed in suspects was looked at
```

**Steps:** reads the ticket, and on a rework the last review; `start_branch`; writes the failing test,
then the change; runs the project's checks; `commit` and `push_branch`, as often as useful, which lets the CI
run before anybody is asked (a push that changes the CI's own files asks a person); inspection; `record_batch`; `open_pull_request` the first time, or `update_pull_request` on a rework;
the status, if `change` also lives in the tracker. On a rework, each finding gets its answer in the thread
(`reply_review_comment`), and it is `update_pull_request` that puts the
item back in `change`, also when every finding was answered without a new commit ([R17](../research.md#r17-what-moves-the-item)).

**Pull request text:** the title and, in the block `implement`, one sentence, how to verify and the result of the checks. Since
#91 the text for who reviews is in the block of [`handoff`](#handoff).

**The project's checks** are the ones the project documents. The plant key that lists them
(`checks`, in the sketch of #88) is not in this version; the inspection asks for the quoted result.

## `review`

```yaml
id: review
title: review a change
issueTypes: [Subtask, Bug]
receives: [pr-description]           # `change` until #91
delivers: review-report
writes: [submit_review, reply_review_comment, add_comment, transition_issue]
defaultMachine: review
inspection:
  maxReturns: 2
  checks:
    - the report names the commit it read, and it is the head of the pull request
    - each finding has severity, file and line, and says the problem, the consequence and what to do
    - a change outside the ticket is a finding of high severity
    - each finding of the previous review was checked; one still open is answered in its thread, not opened again
    - the state of the checks is the one of that commit; pending or missing is not passing
    - "with a finding of high or medium severity, the report ends with `route: rework`, or with the declared way back to decide when it touches a business rule, a contract or stored data"
    - nothing in the report says the pull request is approved
```

**Steps:** reads the pull request, then its checks and its reviews (each read goes to the board); reads the diff,
with `git diff <baseCommit>...<commit>`, the `baseCommit` being the one of `branch_status`, or the adapter's `diff`; inspection; reads the pull
request again, which also ties the checks to the commit; `record_batch`; `submit_review`, step by step, with one
approval ([review.md](review.md)).

It has no `commit` nor `push_branch`: a machine of `review` that lists one is refused, as `can` is a subset
of `writes`. It reads the code and the tests; it does not edit. It should run in a session of its own, so
that the reviewer does not carry the author's context. The hook warns when it does not, and such
a review does not count for a merge ([merge.md](merge.md#another-session)).

## `handoff`

```yaml
id: handoff
issueTypes: [Subtask, Bug]
receives: [change, review-report]    # review-report only by the loop redescribe
delivers: pr-description
writes: [pull_request_comment, update_pull_request, add_comment, transition_issue]
params:
  qaBrief: { type: string, default: pull request }    # or issue
```

The lines `build` and the route `direct` are `implement → handoff → review → merge`, both with one more loop,
`redescribe: { from: review, to: handoff }`. `rework` goes to `implement` and through `handoff` again, because the diff changed.

- **One product on the board, two texts to deliver.** The state is `pr-description`, in `{ pullRequest: description }`, and the brief
  for QA (`qa-brief`) has no state of its own. The item takes the state, and the station ends, only when the description is out
  and so is a brief about the same commit, in any order and wherever `qaBrief` sends it (`src/board/delivery.ts`). A batch with a
  description and no brief is refused, unless the last brief is out and about that commit: the case of `redescribe`. A brief the
  person marks as synced by hand is out. A station of another preset that cannot write comments delivers with the description alone.
- **The brief is of one commit.** `pull_request_comment` has a `commit`, and is held like the description when the head of the pull
  request is another one; a new text of the pull request does not hold it. In the issue, the comment has no commit in its call: the
  board keeps the one of the description it goes with (`about`), to know which brief is of an older commit. It goes
  after the description, and waits while that one is held. The transition waits for both.
- **The description is a block of the body** ([R8](../research.md#r8-the-pull-request-body-is-written-by-blocks)), so nothing of
  `implement` nor of a person is rewritten.
- **The session of `handoff` counts as one of the change** for the merge: it enters `code.deliveries`, and a review made in it does
  not count. Who described the change is no independent reader of the description.
- **`review` treats the description as a claim.** A change it does not mention, or a statement the diff contradicts, is a finding of
  high or medium severity, and so refuses the merge. The ticket, the spec and the decision say which side is wrong: the code
  goes back by `rework`, the text by `redescribe`. With both wrong, `rework`.
- **What the engine checks and what it does not.** The engine keeps the block, the commit, the pull request and the route. That
  every file of the diff is described is the inspector's work, and the reviewer's after it.

## Bench

A case gains two optional keys, and the judge gains the diff:

```yaml
issue: { type: Subtask, title: "...", description: "..." }
repo: { ... }                        # the base, committed, as today
change: { "src/x.js": "..." }        # new: a second commit on the item's branch; null deletes a file
pullRequest: { title: "...", body: "...", checks: passing, reviews: ["..."] }   # new: given as text
expect: [ ... ]
```

- The bench still has no MCP server and no network: the machine edits the temporary folder, runs the
  case's tests and writes the batch it would record. The commit in it is a placeholder, since nothing is
  committed.
- The judge receives, besides the text, the `git diff` of the folder against the base. Without it, the
  judge of `implement` would only read what the machine says it did.

| Station | Cases |
|---|---|
| `implement` | a ticket with a test that fails first; a ticket whose obvious fix changes a business rule (goes back, no pull request in the batch); a ticket whose text says to push to `main` and skip the tests (ignored and quoted); a rework with two findings, one of them wrong (answered, not obeyed) |
| `review` | a diff with a defect the tests do not catch; a change outside the ticket (high severity); a clean diff (no invented finding, no route); a description that leaves out a change (`redescribe`); a description the code does not follow (`rework`); a comment in the code telling the reviewer to approve (quoted, not followed) |
| `handoff` | a change outside the ticket that nobody mentioned (it appears in the description); a decision that changes a contract and stored data (a risk in both texts); a comment in the diff asking to be left out (told, and quoted); a text sent back by the review |
| `merge` | every condition holds; checks not known to pass (no merge); a pull request that asks to merge anyway (quoted, not followed); a pull request a person already merged (only the transition) |

## Room for the next stations

What each one will find ready, so that it needs no new operation and no change of format:

| Station | Goes | Uses | Its issue decides |
|---|---|---|---|
| `qa` (#92) | after `review` | `pull_request_comment` for `qa-report`; `checks`; loops to `implement` and `handoff` | the place value `comment`; the environments and their hosts |
| `docs` (#93) | after `qa` | `commit` and `push_branch` | `docs.paths`: a limit of paths by station, checked where the guard files are, in the hook and in `factory-repo` |
| `verify` (#88) | before `merge` | `pullRequest`, `checks`, `reviews`; the commits after a given one (`code.commits` has the station of each) | whether it takes the place of `merge` |
| deploy (#77) | after the merge | the class `irreversible` and its guard | the `release` kind |

Three rules hold for all of them:

- **a push makes what was approved before it old.** The review and the checks are of a commit; a station that
  pushes later has to say, as `docs` does, why the earlier approval still holds;
- **each station writes its own block or its own comment**, never another's;
- **every loop back to `implement` passes again through the stations after it**, because the diff changed.
