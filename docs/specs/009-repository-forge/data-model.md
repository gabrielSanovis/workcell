# Data model: repository and forge target

What this spec adds to the models of [spec 007](../007-plant-products/data-model.md) (plant and preset),
[spec 008](../008-declarative-adapter/data-model.md) (adapter) and
[spec 005](../005-board-local/data-model.md) (board). What is not here does not change.

## Entities

### Target

`Target` gains `kind`, from its adapter, and the keys of a forge.

| Field | Type | `tracker` | `forge` |
|---|---|---|---|
| `kind` | `tracker` \| `forge` | from the adapter | from the adapter |
| `project`, `issueTypes` | as today | as today | refused (`unknown-field`) |
| `repository` | `owner/name` | when the adapter requires it | required |
| `base` | branch name | refused | required |
| `branch` | template with one `{key}` | refused | optional, `factory/{key}` |
| `impact` | level → path patterns ([contracts/merge.md](contracts/merge.md#impact)) | refused | optional; without it everything is `high` |

The model has `tracker` (exactly one) and `forge` (zero or one). Everything that reads the plant's one
external target today reads `tracker`.

### Kind `forge`

Engine code (spec 008 R3). An operation name belongs to one kind only, so `writes` and `can` stay flat
lists.

| Operation | Mapped by | Floor | Batch attributes | Batch fields |
|---|---|---|---|---|
| `start_branch` | engine | `local` | not in the batch | — |
| `commit` | engine | `local` | not in the batch | — |
| `push_branch` | engine | `local`; asks a person when it changes the adapter's `ci` files | not in the batch | — |
| `open_pull_request` | adapter, required | `external` | `issue`, `commit` | `summary` (the title), `description` (the block) |
| `update_pull_request` | adapter, required | `external` | `issue`, `commit` | `description` (the block) |
| `submit_review` | adapter, required | `external` | `issue`, `commit`; `finding` elements | `comment` (the summary); per finding, `summary` and `comment` |
| `reply_review_comment` | adapter, optional | `external` | `issue`, `to` | `comment` |
| `pull_request_comment` | adapter, optional | `external` | `issue`, `commit` | `comment` |
| `merge` | adapter, optional | `irreversible` | `issue`, `commit` | — |

| Read role | Required | Gives |
|---|---|---|
| `pullRequest` | yes | number, address, title, body, state, draft, head branch and commit, base, updated |
| `checks` | yes | the checks of the head commit |
| `reviews` | yes | the reviews: author, commit, body |
| `threads` | when `reply_review_comment` is mapped, or the review is published by steps | the review comments, with their number and address |
| `diff` | no | nothing on the board; the station reads the diff with git when it is absent |

`branch_status` and `branch_diff`, tools of `factory-repo`, are reads of the engine and no operation.

### Item (board)

| Field | Type | Notes |
|---|---|---|
| `code` | Code, optional | present from the first `start_branch` |
| `keys.<forge target>` | `owner/name#57` | when the pull request exists |

### Code

| Field | Type | Written when |
|---|---|---|
| `target` | target name | `start_branch` |
| `branch`, `base`, `baseCommit` | string | `start_branch` |
| `commits[]` | `{ sha, at, station, session, subject }` | `commit` |
| `deliveries[]` | `{ sha, at, station, session }` | `open_pull_request` or `update_pull_request` went through |
| `remote` | `{ sha, at, in? }` | `push_branch` went through; `in` has the commits git said have this one in their history |
| `pullRequest` | `{ number, url, state, draft, headSha, title, body, updated, readAt }` | created, or read |
| `checks` | `{ sha?, state, failing[], readAt }` | read; `state` is `pending`, `passing` or `failing`; `sha` only when it is known ([contracts/board.md](contracts/board.md#the-commit-of-the-checks)) |
| `reviews[]` | `{ sha, station, session, at, route?, url?, findings[] }` | `submit_review` went through; a finding is `{ id, severity, path?, line?, comment?, url? }` |
| `reports[]` | `{ sha, station, session, at, route? }` | the comment of a station whose product lives in `comment` went through (#92) |
| `openReview` | `{ write, sha, id?, done[], author?, openedAt, at, before?, unsure? }` | while the steps of a review run; `before` has the comments that were there at `open`; `unsure`, the step that failed and may have gone through |
| `reviewsRead`, `threadsRead`, `checksRead` | when each list was last read, whether whole, and the pages read so far when it is not | what the steps of a review and the commit of the checks depend on |
| `repliedAt` | instant | an answer to a comment was sent, or failed; the first step of a review needs reads after it |
| `threads[]` | `{ comment, path, line, author, resolved, url }` | read |

`pullRequest.state` is `open`, `closed` or `merged`. `reviews[].origin` is `station`, `fork`, `subagent` or
`other-batch` ([contracts/merge.md](contracts/merge.md#another-session)); without it, nobody knows how the review was made.

### Loop (preset)

| Field | Type | Notes |
|---|---|---|
| `early` | boolean, default `false` | the station leaves before delivering ([R16](research.md#r16-leaving-a-station-before-the-delivery)) |

### Session state

| Field | Type | Notes |
|---|---|---|
| `item` | tracker key, optional | set with `station`, never by a later call ([R7](research.md#r7-the-station-is-bound-to-one-item)) |
| `inspection.batch` | string | the id of the batch this session recorded, as in `writes[].batch`; says whether a review it publishes is the one it wrote ([contracts/merge.md](contracts/merge.md#another-session)) |
| `transitioned` | boolean | already there; a call that delivers a product that lives **only** in the forge sets it too, so that `Stop` ends the station |

Next to it, `<session>.forked.json` exists when the session start said the session is a copy of a conversation
([contracts/merge.md](contracts/merge.md#another-session)). It is not in the state, which exists only with a station active.

Next to it, `<session>.reviews.json`, about the reviews by steps ([contracts/guards.md](contracts/guards.md#tools)):

| Field | Type | Notes |
|---|---|---|
| `asked` | `{ write, step }`, optional | the last question of the hook, by the write's `id` and the key of the step; it goes away when the step returns, or when one goes out without a question |
| `accepted` | list of `id` | the writes of which a step ran after its question; the later steps of those do not ask |

### Place

| Target kind | Word | Values |
|---|---|---|
| `tracker` | `status`, `label` (the adapter's) | the plant's text, and `byType` |
| `forge` | `pullRequest` | `draft`, `ready`, `description`, `review`, `merged`; reserved: `comment` |

A forge place has no `byType`.

## The life of a change

```mermaid
stateDiagram-v2
  [*] --> branch: start_branch (local)
  branch --> branch: commit (local)
  branch --> remote: push_branch (local)
  remote --> remote: commit, push_branch
  remote --> draft: open_pull_request (external)
  draft --> reviewed: submit_review (external)
  reviewed --> branch: route rework
  branch --> [*]: route rethink-change (early)
  reviewed --> merged: a person in the forge, or merge (irreversible)
```

## Rules `validate` checks

1. One enabled tracker (`single-external-target`, today's code) and at most one enabled forge
   (`single-forge-target`); the origin is the tracker (`single-origin`).
2. `base` is a valid branch name; `branch` has a fixed prefix ending in `/`, then text with exactly one
   `{key}`, gives a valid branch name, and is not the base (`invalid-branch-template`).
3. A station's `writes`, or a machine's `can`, names operations of the kinds the engine has
   (`unknown-write`), each with an enabled target of its kind (`operation-without-target`) whose
   adapter maps it (`unmapped-operation`).
4. A forge adapter maps the required operations (`missing-operation`) and read roles
   (`missing-read-role`), does not map the engine's (`engine-operation`), and sends the expected head
   in `merge` (`merge-without-head`).
5. A place on a forge target uses `pullRequest` (`unsupported-place`) with one of the values
   (`invalid-place-value`).
6. A product a station delivers has a place in the tracker, with today's exceptions, or in the forge
   (`unmapped-product`).
7. A product that lives in `pullRequest: draft` or `ready` is delivered by a station that writes
   `open_pull_request`; one in `review`, by a station that writes `submit_review`
   (`place-without-write`).
8. An `early` loop starts at a station that writes `add_comment`; `to` still comes earlier on the path, and
   does not have to receive what `from` delivers (`broken-loop`).
9. `impact` has only the three levels, with valid patterns (`invalid-impact`).
10. Every rule of [spec 008](../008-declarative-adapter/data-model.md#rules-validate-checks) holds for
   the forge's adapter.

## Where the generators and the hooks read

Only what is new, and only in a plant with a forge target.

| Generated / reader | Reads |
|---|---|
| `.claude/factory/repo.mjs` | the engine's bundle |
| `.mcp.json` | `factory-repo` and the forge's server |
| `settings.json` `permissions.allow` | the adapter's `reads.tools`, `branch_status`, `branch_diff`, `merge_check`, and the hook's line that removes the key variables |
| `settings.json` `permissions.ask` | `merge`, and the text rules of the shell writes |
| `settings.json` `permissions.deny` | calling `repo.mjs` from a shell, and the forms that read a key variable |
| `settings.json` hooks | the shell and editing tools in the `PreToolUse` matcher |
| `manifest.json` `targets.<forge>` | `kind`, `impact`, `repository`, `base`, `branch`, `remotes`, `gitServer`, `keyVariables` (names only), `hideKeys` (only when `false`), `writeTools` (both servers), read roles |
| station skills | the operations of `can`, with the exact call shape |
| `docs/agents/forge.md` | `doc.<locale>.md` of the adapter |
| board `record_batch` | each write's kind, to pick its target; `item.code` |
| `PreToolUse` hook | `state.item`, the board item, `shell` |
