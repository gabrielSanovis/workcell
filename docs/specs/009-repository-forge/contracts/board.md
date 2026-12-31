# Contract: the batch and the board with a forge

Only what changes from [005/contracts/lote.md](../../005-board-local/contracts/lote.md) and
[005/contracts/board.md](../../005-board-local/contracts/board.md).

## The batch

New writes, with the attributes and fields of the [data model](../data-model.md#kind-forge). The field
names are today's, so the restricted HTML and the converters do not change.

```html
<<<LOTE
<write op="open_pull_request" issue="SHOP-12" commit="4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c">
  <field name="summary">Accept a pasted email with spaces around it</field>
  <field name="description"><p>Trims the value before validating. Ticket: SHOP-12.</p></field>
</write>
<write op="add_comment" issue="SHOP-12">
  <field name="comment"><p>Implemented; the change is in the pull request.</p></field>
</write>
LOTE>>>
```

- `start_branch`, `commit` and `push_branch` are `local`: they are not in the batch, and a batch with one is
  refused.
- `commit` is the full hash, in lower case. All writes of a batch that have one name the same commit.
- `submit_review` has `finding` elements, the only ones nested in a write ([review.md](review.md#in-the-batch)).
  `path` is relative to the repository, and `line` a positive integer.
- A batch without a forge target refuses these operations, as it refuses an unknown one today.
- A batch may mix writes of the tracker and of the forge. **Each write goes only to the targets whose
  kind has its operation** (FR-019); the inspector and the board show both.

## Recording

`record_batch` builds each forge call from the item: the branch and the pull request come from
`item.code`, never from the batch.

| Situation | The write |
|---|---|
| `open_pull_request` or `update_pull_request`, and the remote's branch does not have its `commit` yet | recorded with its call; the hook lets it go only after the push |
| the same, and what the remote has is not in the history of its `commit` ([below](#what-the-remote-has)) | refused; if it was recorded, it becomes `pending` with `stale-pull-request` |
| `open_pull_request`, and the item already has an open pull request | refused: use `update_pull_request` |
| `update_pull_request` or `submit_review` with no pull request on the board | waits, with the reason |
| `submit_review` or `merge` of a commit that is not the head the board read | refused (`stale-pull-request`) |
| `submit_review`, and the token's owner has a pending review | waits (`pending-review-exists`) |
| `reply_review_comment` to a comment the board has not read on this pull request | refused |
| `reply_review_comment`, and a review of the factory is half published | waits (`review-in-progress`) |
| `update_pull_request`, and the body has a broken block | refused (`broken-block`) |
| `update_pull_request` of a station that describes (`{ pullRequest: description }`), with no brief for QA of the same commit in the batch nor already out | refused ([stations.md](stations.md#handoff)) |
| a write whose `commit` the board does not have in `code.commits` nor read as the head of the pull request | refused |

The board stores in the write when the pull request it was built on was read (`basedOn`); a later read
with another number, another body, another state, or a head that is neither that one nor the write's `commit`,
marks the write `pending` with `stale-pull-request`, and the station prepares the batch again. A new
comment or a check that finished does not, and another body does not hold a `pull_request_comment`, which is about the commit. An
approval does not pass to the new write unless its text and arguments are the same (today's
`keepApproval`, now also comparing the arguments of a forge call).

A write that may not go out although its call is ready has a **`hold`** with the code
(`src/board/holds.ts`): `stale-pull-request`, `review-in-progress`, `pending-review-exists`, `pending-review-changed` or
`push-failed`. The board looks at it again after every result about the item, so it goes back to
`to-push` when the reason is over. `pending` gives no call for a held write, and `reserve` does not use
its approval.

**The calls are given in the order of the batch.** A write of the tracker that comes after one of the forge waits
for it, with no call in `record_batch` nor in `pending`, while that one has no call to make now, is a review with
steps to go, or failed: the comment on the issue does not say that a pull request exists before it does. In a batch
with a write of the forge, the transition also waits for the comments on the issue before it.

The text to copy by hand has the place of each finding (`path:line`), without the marks the approved text has where
the links go.

The same batch recorded again after it was sent gives only today's "already sent" warning, before any of the refusals
above. This is decided write by write: when only part of the batch went out, that part gives the warning and
the rest is checked and goes on.

### What the remote has

When someone else pushed to the branch, the board does not know that commit, and the time it was first seen
says nothing about what came after what. So the board asks git whether the commit has the remote's one in its
history (`git merge-base --is-ancestor`, in `src/board/diff.ts`). A yes is kept in `code.remote.in`, since it does
not change. A commit git does not have here counts as **not** in the history: the write is refused, and the message
says to call `branch_status`, which fetches the branch, when the commit was made on top of it.

## The item

```json
{
  "id": "jira-SHOP-12",
  "keys": { "jira": "SHOP-12", "code": "acme/shop#57" },
  "code": {
    "target": "code",
    "branch": "factory/shop-12",
    "base": "main",
    "baseCommit": "9a8b…",
    "commits": [{ "sha": "4f1c…", "at": "2026-12-23T14:02:11Z", "station": "implement", "session": "a1…", "subject": "fix: accept a pasted email" }],
    "deliveries": [{ "sha": "4f1c…", "at": "2026-12-23T14:11:02Z", "station": "implement", "session": "a1…" }],
    "remote": { "sha": "4f1c…", "at": "2026-12-23T14:10:40Z" },
    "pullRequest": { "number": 57, "url": "https://github.com/acme/shop/pull/57", "state": "open", "draft": true, "headSha": "4f1c…", "title": "…", "body": "…", "updated": "2026-12-23T14:11:02Z", "readAt": "2026-12-23T14:11:05Z" },
    "checks": { "sha": "4f1c…", "state": "passing", "failing": [], "readAt": "2026-12-23T14:20:00Z" },
    "reviews": [{ "sha": "4f1c…", "station": "review", "session": "b7…", "at": "2026-12-23T14:31:19Z" }]
  }
}
```

Who fills it: `PostToolUse` gives the call and its answer to the board, as today
(`src/board/result.ts`).

| Result of | Changes |
|---|---|
| `start_branch` | `target`, `branch`, `base`, `baseCommit` |
| `commit` | adds to `commits` |
| `push_branch` | `remote` |
| `open_pull_request` | `pullRequest` (number, address, what was sent), without the checks, reviews and comments read on an earlier one; `keys.<target>`, `deliveries`; the write is `pushed` |
| `update_pull_request` | `deliveries`; the write is `pushed` |
| a `comment` step with no `openReview` (the result of `open` was lost) | nothing is counted as done: the write is `pending` and waits for new reads ([review.md](review.md#the-persons-own-draft)) |
| a step of `submit_review` | `openReview`; with `submit`, the write is `pushed` and the review enters `reviews`, with its `route` if it has one |
| answers and comments | the write is `pushed`; an answer also sets `repliedAt`; the comment of a station whose product lives in `comment` enters `reports`, with its `route` if it has one |
| `merge` | `pullRequest.state: merged`; the write is `pushed` |
| the first read of the pull request as merged, into the target's `base` | the item enters the product that lives in `merged` ([R17](../research.md#r17-what-moves-the-item)) |
| the read roles | `pullRequest`, `checks`, `threads`; a read review never enters `reviews`, which is only what the factory published |
| `branch_status` | `base`, `baseCommit` and `remote`; it creates `code` for a branch started on another computer |

A read of the pull request also creates `code`, when the head is the branch the issue's key gives. Until
`branch_status` runs, `baseCommit` is empty, and a review with a finding on a line is refused with that hint.

The board also keeps when each list was read, and whether it was the whole of it (`reviewsRead`, `threadsRead`,
`checksRead`): the steps of a review and the commit of the checks depend on it.

A local operation has no write on the board: `commits` is its record. A failure of `push_branch` leaves
the write `pending` with git's message.

### The state of the item

For a product that lives in the forge, `state` (the column) changes when the product is there
([R17](../research.md#r17-what-moves-the-item)), from the result of a write:

| Result of | `state` |
|---|---|
| `push_branch` | does not change |
| `open_pull_request`, `update_pull_request` | the product the station delivers |
| `submit_review` | the product the station delivers |

If the product also lives in the tracker, `transition_issue` moves the issue's status there, and not
`state`. For a product that lives only in the tracker, nothing changes from today.

### Routes

The `route: <name>` line is the last line of a `submit_review` or an `add_comment`; the board refuses a batch
with two, or with one in a pull request body. With an `early` loop
([R16](../research.md#r16-leaving-a-station-before-the-delivery)), the batch has only `add_comment`, and the
board refuses any other write in it (`board.batch.earlyRoute`). `state` does not change, and `/factory` goes to
the loop's `to` because the item's last write is that comment.

### The commit of the checks

`checks.sha` is the commit the read says. When the forge does not say it (GitHub), the board uses the two
pull request reads around it:

1. a read of the checks is kept with the head the board had at that moment, without `sha` and as `pending`;
2. the next read of the pull request with the same head gives it that `sha` and its state. With another head,
   the board drops the checks read.

Two roles (`checks` and `statuses`) add up only when both are of the same commit.

Since the factory never forces a push, a head that is the same before and after was the same in between. A
person who forces the branch away and back in that interval is not detected. `review` already reads the
pull request at the start and right before recording, so this asks for no extra call.


The screen shows, on the card, the branch, the pull request with its state, and the checks with the commit
they are of; in the detail, the commits. Every text that came from the forge is shown as data.

## Stamp

The format is today's (`stationStamp`), placed by the adapter's `text.stamp`:

| Where | How |
|---|---|
| pull request body | inside the station's block, before the end marker, after a line with the commit delivered; the marker names the station |
| review, each finding, answer, comment | at the end of the text |
| merge | at the end of the commit message |
| commit | trailers, with no approval ([repository-server.md](repository-server.md#commit)) |
| push | nowhere: it has no text and no approval. The trailers of its commits say where they came from |

When the board compares the call made with the call stored, the stamp inside the block is discounted as
the one at the end is today (`sameBlock` and `sameText` in `src/board/compare.ts`). The hook places it with
`stampBlock` (`src/lote/blocks.ts`).
