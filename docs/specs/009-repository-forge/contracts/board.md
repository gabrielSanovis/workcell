# Contract: the batch and the board with a forge

Only what changes from [005/contracts/lote.md](../../005-board-local/contracts/lote.md) and
[005/contracts/board.md](../../005-board-local/contracts/board.md).

## The batch

New writes, with the attributes and fields of the [data model](../data-model.md#kind-forge). The field
names are today's, so the restricted HTML and the converters do not change.

```html
<<<LOTE
<write op="push_branch" issue="SHOP-12" commit="4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c"/>
<write op="open_pull_request" issue="SHOP-12" commit="4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c">
  <field name="summary">Accept a pasted email with spaces around it</field>
  <field name="description"><p>Trims the value before validating. Ticket: SHOP-12.</p></field>
</write>
<write op="add_comment" issue="SHOP-12">
  <field name="comment"><p>Implemented; the change is in the pull request.</p></field>
</write>
LOTE>>>
```

- `commit` is the full hash, in lower case. All writes of a batch that have one name the same commit.
- `path` is relative to the repository, and `line` a positive integer.
- A batch without a forge target refuses these operations, as it refuses an unknown one today.
- A batch may mix writes of the tracker and of the forge. **Each write goes only to the targets whose
  kind has its operation** (FR-019); the inspector and the board show both.

## Recording

`record_batch` builds each forge call from the item: the branch and the pull request come from
`item.code`, never from the batch.

| Situation | The write |
|---|---|
| `open_pull_request`, and the batch's `push_branch` is not on the remote yet | recorded with its call; the hook lets it go only after the push |
| `open_pull_request`, and the item already has an open pull request | refused: use `update_pull_request` |
| `update_pull_request` or `submit_review` with no pull request on the board | waits, with the reason |
| `submit_review` or `merge` of a commit that is not the head the board read | refused (`stale-pull-request`) |
| `update_pull_request`, and the body has a broken block | refused (`broken-block`) |
| `push_branch` of a commit the board does not have in `code.commits` | refused: only what `commit` recorded |

The board stores in the write when the pull request it was built on was read (`basedOn`); a later read
with another body, another state, or a head that is neither that one nor the commit this batch pushes,
marks the write `pending` with `stale-pull-request`, and the station prepares the batch again. A new
comment or a check that finished does not. An
approval does not pass to the new write unless its text and arguments are the same (today's
`keepApproval`, now also comparing the arguments of a forge call).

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
    "commits": [{ "sha": "4f1c…", "at": "2026-12-23T14:02:11Z", "station": "implement", "subject": "fix: accept a pasted email" }],
    "remote": { "sha": "4f1c…", "at": "2026-12-23T14:10:40Z" },
    "pullRequest": { "number": 57, "url": "https://github.com/acme/shop/pull/57", "state": "open", "draft": true, "headSha": "4f1c…", "title": "…", "body": "…", "updated": "2026-12-23T14:11:02Z", "readAt": "2026-12-23T14:11:05Z" },
    "checks": { "sha": "4f1c…", "state": "passing", "failing": [], "readAt": "2026-12-23T14:20:00Z" },
    "reviews": [{ "sha": "4f1c…", "station": "review", "at": "2026-12-23T14:31:19Z" }]
  }
}
```

Who fills it: `PostToolUse` gives the call and its answer to the board, as today
(`src/board/result.ts`).

| Result of | Changes |
|---|---|
| `start_branch` | `target`, `branch`, `base`, `baseCommit` |
| `commit` | adds to `commits` |
| `push_branch` | `remote`; the write is `pushed` |
| `open_pull_request` | `pullRequest` (number, address, what was sent), `keys.<target>`; the write is `pushed` |
| `update_pull_request`, `submit_review`, comments | the write is `pushed`; the review enters `reviews` |
| `merge` | `pullRequest.state: merged`; the write is `pushed` |
| the read roles | `pullRequest`, `checks`; a read review never enters `reviews`, which is only what the factory published |

A local operation has no write on the board: `commits` is its record. A failure of `push_branch` leaves
the write `pending` with git's message.

The item's state (`state`, the column) changes to the product the station delivers when the write that
puts the product in its place goes through: `open_pull_request` for `draft` and `ready`,
`submit_review` for `review`. If the product also lives in the tracker, `transition_issue` stays as
today.

The screen shows, on the card, the branch, the pull request with its state, and the checks with the commit
they are of; in the detail, the commits. Every text that came from the forge is shown as data.

## Stamp

The format is today's (`stationStamp`), placed by the adapter's `text.stamp`:

| Where | How |
|---|---|
| pull request body | inside the station's block, before the end marker; the marker names the station |
| review, comment | at the end of the text |
| merge | at the end of the commit message |
| commit | trailers, with no approval ([repository-server.md](repository-server.md#commit)) |
| push | nowhere: it has no text. The pull request's stamp and the board carry it |

When the board compares the call made with the call stored, the stamp inside the block is discounted as
the one at the end is today (`sameText` in `src/board/result.ts`).
