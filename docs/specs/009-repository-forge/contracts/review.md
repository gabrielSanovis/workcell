# Contract: how a review is published

The format and the steps of `submit_review` and `reply_review_comment`
([R9](../research.md#r9-one-review-with-each-finding-on-its-line-and-never-an-approval)).

## What people see

One review, in the state "commented":

- **on top, a summary:** a short verdict, and the list of findings with severity, title and a link to each;
- **on the diff, one comment per finding,** at its line: the problem, the consequence, and what to do;
- **answers go in the thread** of each comment, not in a new one.

It never approves and never requests changes.

## In the batch

```html
<write op="submit_review" issue="SHOP-12" commit="4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c">
  <field name="comment"><p>The trim is right, but the empty value passes.</p><p>route: rework</p></field>
  <finding id="f1" severity="high" path="src/login.ts" line="42">
    <field name="summary">Refuse an email that is empty after the trim</field>
    <field name="comment"><p>A value with only spaces becomes empty and is accepted. The account is created with no email. Check the length after the trim.</p></field>
  </finding>
  <finding id="f2" severity="low">
    <field name="summary">The ticket's second criterion has no test</field>
    <field name="comment"><p>Nothing covers a pasted email with a line break. Add the case.</p></field>
  </finding>
</write>
```

- A `start-line` equal to `line` is no range, and does not go in the call.
- `severity`: `high`, `medium` or `low`. `line` is in the new version of the file; `start-line` makes it a range;
  `side="old"` points at a removed line.
- The engine writes the rest of the summary: the heading (changes recommended when the text ends with a
  route back, no blocking findings otherwise), and the list. The station does not repeat the findings.
- **A finding with no place in the diff** goes whole into the summary: one without `path`, and one whose line the
  diff does not have. The engine finds this out when the batch is recorded, from the hunks of
  `git diff <base>...<commit>`, with [the base's commit on the remote](repository-server.md#the-base), so the person approves the review as it will be published.
- The inspector and the board show the summary and each finding at its place.

## Publishing

Two shapes, chosen by the adapter ([forge-adapter.md](forge-adapter.md#reviews)): one call, when the
forge's server has a tool that takes the whole review; otherwise steps. GitHub's server has no such tool: its
`create_pull_request_review` takes no comments, although GitHub's own API does. So there:

| Step | Call | Repeats |
|---|---|---|
| `open` | opens a pending review at the commit | once |
| `comment` | adds one finding to the pending review | once per finding with a place in the diff |
| `submit` | sends it, with the summary and the event fixed to comment | once |

The write is one on the board, with the list of its steps. It is `pushed` when `submit` goes through.

**One approval for the whole review.** The person approves the write, with everything in it. From the board,
the approval is reserved at `open` and spent at `submit`. In the conversation, the `ask` of `open` shows the
summary and all the findings; once it is accepted, the hook allows the remaining steps of **that** write in
this session, each one once, in order, and equal to what the board stored. Any other call is denied.

**The links of the summary** point at comments that do not exist when the person approves. They are markers
in the approved text, and the board fills them before `submit` from a read of the threads. If the forge does
not give them by then, the line stays with `path:line` and no link.

## The person's own draft

On GitHub a pending review belongs to the owner of the token, one per pull request, and the tools find it by
that: "the latest pending review of this user". When the token is the person's, their half-written review
is that one. So:

1. **Before `open`,** the board needs a read of the reviews made after the batch was recorded. With a pending
   review in it, the write waits with **`pending-review-exists`**, and the message has its link: the person
   submits or discards it. The forge only shows pending reviews to their owner, so any that appears is the
   token's. The threads are read then too: 4 compares with what was there before. An answer of the factory
   (`reply_review_comment`) is also a comment of the token's owner, so both reads have to be later than the last
   one, and while the review is half published an answer waits (`review-in-progress`).
2. **`open` fails if one appeared in between:** the forge accepts one pending review per person on a pull
   request. The write goes back to waiting, for reads made after the failure.
3. **`comment` and `submit` only follow an `open` of this same write** that went through. The board keeps it in
   `code.openReview`, with the steps done. When one of them **fails, it may have gone through all the same** (an answer that never
   came), so the step waits for new reads. A new comment of the token's owner in the finding's place, with the whole
   text that was sent, stamp included, is the factory's, and the step is done; without one, it is called again. The same words
   without the stamp are the person's. The same goes for `submit`: the review the board opened, now sent and
   with the text of the write, is published. When a `comment` goes through and there is no `openReview`, the result of `open` was not
   recorded: the board does not guess whose review the comment entered. The write waits for new reads, and
   if they have a pending review, for the person to look at it and submit or discard it.
4. **Before `submit`,** the board needs the reviews and the threads read after the last step, with the review it
   opened among them. When it is no longer in the whole list, or another is in its place, somebody sent or discarded it, and the write stops
   (`pending-review-changed`). With a comment of the token's owner that is not in the write
   and came after `open`, it does not submit (`pending-review-changed`): the person started to comment
   meanwhile, and their comment entered this same review.
   What is not in a page may be in the next one, so both reads are of **every page**: the board puts them together
   (`reviewsRead`, `threadsRead`), in order for a list without a total, or until so many different ones came as
   the total says.
5. **The factory never discards a pending review.** The tool that does it finds the review in the same way, and
   could delete the person's.

**If it stops in the middle,** the pending review is the factory's, and nobody else sees it. The next try goes on
from the first step not done, if the pull request is at the same commit. Otherwise the message asks the
person to discard it in the forge.

**What is left:** a comment the person adds between the read of 4 and `submit`, some seconds. A token of the
factory's own account (#78) ends the whole problem.

Points 2 and 4 depend on how GitHub answers. **Tried on 2026-12-26**, on a pull request of this repository that was
closed without a merge, with the account of the token's owner. The calls went to GitHub's own API, with the
queries of the MCP server, and not through the server:

- **A second pending review is refused**: `User can only have one pending review per pull request`
  (`UNPROCESSABLE`). A single comment sent through the REST API while there is a draft is refused too (422,
  `user_id can only have one pending review per pull request`).
- **The list of reviews shows the pending one to its owner**, with `state: PENDING` and no `submitted_at`.
- **The threads read shows the pending comments to their owner**, the one the person added to the same review in the
  middle included. It is the comment the check of 4 looks for. Nothing in the answer says it is pending: the
  board knows by who wrote it, and by it not being in the write.
- The REST list of comments does not show them. The adapter does not use it.
- After the draft is discarded, no review and no thread is left.

What the trial did not do: submit a review. And the board still does not depend on the text of the error: any
failure of `open` makes the write wait for new reads, and the reads say if there is a draft.

**A draft of the factory blocks other tools of the same account.** If a review stops in the middle, GitHub refuses any
other comment of the owner that is not part of it, until the review goes on or the person discards it.

## Answers

`reply_review_comment` answers in the thread of a comment:

```html
<write op="reply_review_comment" issue="SHOP-12" to="4788586617">
  <field name="comment"><p>Fixed in 7c2d1e0: the length is checked after the trim.</p></field>
</write>
```

- `to` is a comment the board read on the item's pull request. An answer to anything else is refused.
- It is `external`: inspected, approved and stamped, like any comment.
- On a rework, `implement` answers each finding of the last review: fixed, with the commit, or not, with the
  reason. In the next review, `review` answers in the thread of a finding that is still open, and does not
  open another one for it.
- Resolving a thread is the person's.
- A finding that went in the summary has no thread. Its answer goes in the block of the pull request.

## Codes of the board

| Code | When |
|---|---|
| `pending-review-exists` | the token's owner has a pending review the board did not record as the factory's |
| `review-in-progress` | an answer to a comment waits while a review of the factory is half published |
| `pending-review-changed` | the factory's pending review has a comment that is not in the write, or is no longer there |
