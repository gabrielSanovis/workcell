# Contract: `kind: forge` in the adapter file

What `adapterSchema: 1` gains for a forge. The rest of the file is
[008/contracts/adapter.md](../../008-declarative-adapter/contracts/adapter.md), unchanged. A complete
example: [github-forge.md](github-forge.md). This is the contract for other forges
([R12](../research.md#r12-the-contract-for-other-forges)).

## What is new

```yaml
adapterSchema: 1
type: acme-forge
kind: forge                          # new value
displayName: Acme Forge
place: pullRequest                   # the only place word of the kind

server:                              # as in 008
  requiredKeys: [repository, base]

# The addresses a git remote of the repository may have. One group: `owner/name`. The engine compares
# each pattern with the whole address, with or without anchors.
remotes:
  - '^https://forge\.acme\.example/(.+?)(?:\.git)?$'
  - '^git@forge\.acme\.example:(.+?)(?:\.git)?$'

# The forge's own command line. What is not a read is a write.
shell:
  program: acme
  reads: [change view, change diff, change list, build view]

# What the forge runs or obeys: always high impact (merge.md).
pipelines: [".acme/**"]

# Of those, the files that say what the CI runs: a push that changes one asks a person (repository-server.md).
ci: [".acme/builds/**"]

# Tools known to be dangerous, for the document and the refusal's message. Closed by default refuses
# them with or without this list.
denied: [set_auto_merge, commit_files]
```

`base` is new in `server.requiredKeys`, which takes only `repository` since #113.

`remotes`, `pipelines`, `ci` and `shell` exist only in `kind: forge`. `remotes`, `pipelines` and `ci` are required; a
forge with no such files writes an empty list. The paths of `ci` count as `pipelines` too. The engine has no path of
a forge in its code, and `preset-check` lists `ci` for the reviewer of an adapter that comes in a preset.

## Operations

`open_pull_request`, `update_pull_request` and `submit_review` are required (`missing-operation`);
`merge`, `reply_review_comment` and `pull_request_comment` are optional. `start_branch`, `commit`
and `push_branch` are refused (`engine-operation`): they are of
[repository-server.md](repository-server.md).

Keys per operation as in 008 (`tool`, `class`, `approval`, `textField`, `args`, `call`, `refuse`,
`note`), with:

- `textField` is required in `open_pull_request`, `update_pull_request`, `submit_review`,
  `reply_review_comment` and `pull_request_comment`: each carries the stamp.
- `merge`, if mapped: one argument must have the rule `commit` (`merge-without-head`). A forge whose tool
  cannot take the expected head leaves it out, and the tool is refused like any unknown one.
- `submit_review`: the argument that says the verdict, if the tool has one, must be fixed to a plain
  comment with `oneOf` of one value. The engine cannot tell from a name what a value does; the
  conformance suite prints the fixed arguments of `submit_review` for the preset's reviewer.

### Reviews

`submit_review` has one of two shapes ([review.md](review.md#publishing)):

- **one call,** as any operation, for a tool that takes the whole review. `{findings}` in `call` is the list,
  each item written with the template `finding`. Without `{findings}`, every finding goes in the summary;
- **`steps`,** in place of `tool`, `args`, `call` and `textField`: `open`, `comment` and `submit`, each with these four
  keys (`textField` is optional in `open`). The class and the approval are of the operation, and the hook
  accepts a step only as part of the write.

### Argument rules

New ones, checked by the hook against the item of the call:

| Rule | The argument is |
|---|---|
| `itemBranch` | the item's branch |
| `baseBranch` | the target's `base` |
| `pullNumber` | the number of the item's pull request on the board |
| `commit` | the full hash of the approved write, which is also the head of the pull request on the board |
| `block` | the body: outside the station's block, what the board read; inside, the approved text and the commit it delivers ([R8](../research.md#r8-the-pull-request-body-is-written-by-blocks)) |
| `diffPath` | the path of the finding |
| `diffLine` | the line, or the first line, of the finding |
| `reviewComment` | a comment the board read on the item's pull request |

| `{ list: <rules> }` | the list of `{findings}`: one item per finding with a place, in order, each argument with its rule |

An empty value is refused by these rules, and so is a call that leaves their argument out: a merge with no expected head
would merge anything. In a call to a forge the same holds for `repoOwner`, `repoName` and a `oneOf` with one
value. Of `diffLine`, the call must have each line the finding has.

`repoOwner`, `repoName`, `free`, `oneOf`, `json`, `content` and `contentList` are 008's. `issueKey`,
`projectKey` and `issueNumber` are the tracker's: `unknown-arg-rule` in a forge adapter, as these are in
a tracker one.

### Expressions

| Expression | Value |
|---|---|
| `{repository.owner}`, `{repository.name}`, `{field:<name>}`, `{attr:<name>}` | 008's |
| `{repository}` | `owner/name` |
| `{branch}`, `{base}` | the item's branch, the target's base |
| `{pullRequest}` | the number of the item's pull request; without one, the write waits (as a key does today) |
| `{commit}` | the write's `commit` |
| `{path}`, `{line}`, `{startLine}`, `{side}` | the place of the finding, in the step `comment` or in the template `finding`; `side` is `new` or `old`, translated by `sides` of the adapter |
| `{startSide}` | the side of the first line, only in a range: a forge may take another side when it is left out |
| `{findings}` | the list of the findings with a place, in one call |
| `{review}` | the summary: heading, the station's text and the list of findings with their links |
| `{finding}` | the text of the finding: severity, title and comment |
| `{to}` | the comment being answered |
| `{draft}` | `true` when the product the station delivers lives in `pullRequest: draft` |
| `{block:<field>}` | the whole body with the station's block replaced by the converted field |

## Reads

```yaml
reads:
  tools: [get_change, get_change_builds, get_change_reviews, get_change_threads, get_change_statuses]
  pullRequest:                       # required
    tool: get_change
    sameRepository: true
    updatedField: updated
    fields:
      number: [[id]]
      url: [[web_url]]
      title: [[title]]
      body: [[body]]
      state: [{ map: [state], values: { opened: open, closed: closed, merged: merged } }]
      draft: [[is_draft]]
      headBranch: [[source, branch]]
      headSha: [[source, sha]]
      base: [[target, branch]]
      updated: [["{updatedField}"]]
  checks:                            # required
    tool: get_change_builds
    list: [builds]
    total: [count]                   # optional: how many there are, when the answer may be one page
    with: { per_page: 100 }          # optional: arguments the station's text asks for
    fields: { name: [[name]], sha: [[sha]], state: [{ map: [status], values: { ok: passing, failed: failing }, else: pending }] }
  reviews:                           # required
    tool: get_change_reviews
    list: []                         # the response is the list
    pages: { size: per_page, max: 100, other: [page] }   # optional: for an answer with no total
    fields: { id: [[id]], url: [[link]], author: [[user, name]], sha: [[commit]], body: [[text]], pending: [[is_draft]] }
  threads:                           # required to answer comments, and with `steps`
    tool: get_change_threads
    list: [threads]
    comments: [notes]                # the list of comments inside each thread
    fields: { comment: [[id]], path: [[file]], line: [[line]], author: [[user, name]], url: [[link]], resolved: [[resolved]] }
  statuses:                          # optional: a second kind of check, same keys as `checks`
    tool: get_change_statuses
    list: [statuses]
    shaField: [sha]                  # a commit for the whole answer
    fields: { name: [[context]], state: [{ map: [state], values: { success: passing, failed: failing } }] }
  diff: { tool: get_change, only: { arg: view, in: [diff] } }   # optional

createdKey:
  patterns: ['"id"\s*:\s*(\d+)']
  format: "{repository}#{1}"
```

- **The read rules of #113 hold here too**, with every tool of the kind in them: the ones of `threads`, `statuses`
  and `diff` are freed reads like the others, and none may be the tool of an operation, nor of one of its
  `steps` (`read-tool-is-operation`, `read-pattern-matches-operation`). An adapter of a preset has no
  `reads.pattern`: the engine writes it from the tools listed (`preset-read-pattern`).
- `reviews.pending` is required with `steps`: it is how the board sees the draft of the token's owner.
- `{ match: <path>, pattern: <regex with one group> }`, also new, takes a value out of a text, such as the
  number of a comment out of its address.
- Two more extractors are new: `{ map: <path>, values: {...}, else? }`, a closed translation, where the
  value is compared as text (`true`, `open`), one outside `values` and without `else` gives nothing, and
  `else` does not apply to an absent value; and a path that ends in a boolean, which `draft`
  takes as such. `list` is the path of the list in the response.
- `threads.fields.body` is optional: with it, the board finds a comment whose call failed and went through.
- One tool may have several roles, told apart by `only` (008).
- `checks.fields.sha` is optional: a forge that does not say it gets the commit from the pull request reads
  around it ([board.md](board.md#the-commit-of-the-checks)).
- With `statuses` mapped, `checks.state` is the worst of the two, and `pending` until both were read for the
  same commit. A complete list with none in it does not count for or against.
- `total` is the path of a number. When it is larger than the list, the list is one page, and the state is
  `failing` if one in it failed, else `pending`: never `passing`. A role whose tool answers by pages must
  have `total` or `pages`; the conformance suite asks for a recorded example of a partial page
  (`examples/<role>.partial.json`).
- `pages` is for an answer that does not say how many items there are (GitHub's reviews). The list is whole
  only when the call asked for the first page with `max` items and got fewer. Otherwise the draft of the
  token's owner could be on a page nobody read.
- `pullRequest.fields.headRepository`, optional, is where the head branch is. A pull request from another
  repository is not recorded, even when its branch has the item's name.
- Inside `threads`, a field is looked for in the comment, then in its thread.
- `labelIn` of 008 is of a tracker: `unknown-extractor` here.
- A pull request whose head branch is not the item's is not recorded on the item.
- `checks.state` of the board is `failing` if any failed, else `pending` if any is pending or has no state, or there is none,
  else `passing`. No check is never "passing".

## Document

`doc.<locale>.md` becomes `docs/agents/forge.md`. Placeholders: `{generatedMd}`, `{repository}`,
`{base}`, `{branch}`, `{mcpServer}`, `{gitServer}`, `{tool:<name>}`.

## Codes

Besides those of 008, which all apply:

| Code | When |
|---|---|
| `engine-operation` | the adapter maps `start_branch`, `commit` or `push_branch` |
| `missing-operation` | a required operation of the kind is not mapped |
| `missing-read-role` | `pullRequest`, `checks` or `reviews` is missing |
| `merge-without-head` | `merge` has no argument with the rule `commit` |
| `class-below-floor` (008) | a class below the floors of the [data model](../data-model.md#kind-forge) |
| `adapter-schema` (008) | `remotes`, `pipelines` or `ci` missing, or one of these or `shell` in a `tracker` |
| `incomplete-review-steps` | `steps` without `open`, `comment` or `submit`, or without `reviews.pending` and `threads` |
| `preset-forge` (warning, `preset-check`) | lists the files of `ci` and the fixed arguments of `submit_review` of a preset's forge |
| `invalid-pattern` (008) | a `remotes` pattern that does not compile or has not exactly one group |
| `unknown-extractor` (008) | an extractor outside 008's set, `map` and `match` |

## Conformance

The suite of #59 (`preset-check`), for each forge adapter: every call built from the suite's batch
passes the adapter's own rules in the hook; the same call with another branch, number, commit or
repository is refused; a text with the block's marker comes out of the converter harmless; the
adapter's `remotes` accept its own examples (`examples/remotes.json`, addresses of `example-org/app`) and tell
another repository apart; each read role reads the adapter's recorded example (`examples/<role>.json`,
`{ input, response }`, required for a preset's forge adapter). A call that has no rule tying it to the
item is refused too.
