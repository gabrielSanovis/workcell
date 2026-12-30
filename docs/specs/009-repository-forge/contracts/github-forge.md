# Contract: the built-in `github-forge` adapter

GitHub's pull requests in the format of [forge-adapter.md](forge-adapter.md), through the official
server (`github/github-mcp-server`) with the `pull_requests_granular` feature. As with the issues, the
granular tools give each operation its own tool: with the general `update_pull_request`, changing the
body, closing the pull request and changing its base would be one tool.

Tool and argument names came from the server's documentation on the date of this spec. Part 1 records
the server's tool list as a fixture (`src/tracker/testdata/github-forge/tools.json`, from the snapshots of the server's
own repository, with the commit) and a test compares the file below with it. The field paths of the
reads follow the server's own reduced answers (`MinimalPullRequest`, `MinimalPullRequestReview`,
`MinimalCheckRun`), not GitHub's API; the examples next to the adapter
have that shape, taken from the server's types.

```yaml
adapterSchema: 1
type: github-forge
kind: forge
displayName: GitHub
place: pullRequest

server:
  keyScheme: Bearer
  keyHeader: Authorization
  requiredKeys: [repository, base]
  # In an app that draws the server's forms, create_pull_request answers with a form and creates nothing.
  # The second feature makes it run (the hook and the board already asked the person). The features go in
  # the address and in the header, as in the github adapter: the server lets the header win.
  # A comment on a pull request is a tool of the issues toolset. Only that one is asked for, and only by the header.
  urlQuery: { features: [pull_requests_granular, mcp_apps_disable_form_deferral], tools: [add_issue_comment] }
  urlQueryHeaders: { features: X-MCP-Features, tools: X-MCP-Tools }
  otherServers: 'api\.githubcopilot\.com|github-mcp-server|server-github'

remotes:
  - '^https://github\.com/([^/]+/[^/]+?)(?:\.git)?/?$'
  - '^git@github\.com:([^/]+/[^/]+?)(?:\.git)?$'
  - '^ssh://git@github\.com/([^/]+/[^/]+?)(?:\.git)?$'

shell:
  program: gh
  reads: [pr view, pr diff, pr checks, pr list, pr status, run view, run list, repo view]

pipelines: [".github/**"]           # workflows, actions, CODEOWNERS
ci: [".github/workflows/**", ".github/actions/**"]

denied:
  - enable_pull_request_auto_merge
  - update_pull_request_state
  - update_pull_request_branch
  - delete_pending_pull_request_review
  - resolve_review_thread
  - push_files
  - create_or_update_file
  - delete_file

text:
  converter: github-markdown
  stamp: "\n\n----\n_{stamp}_"
  format: "the batch's restricted HTML, converted to GitHub Markdown by the factory"

operations:
  open_pull_request:
    tool: create_pull_request
    class: external
    textField: body
    args: { owner: repoOwner, repo: repoName, title: content, body: block, head: itemBranch, base: baseBranch, draft: { oneOf: ["true", "false"] } }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      title: "{field:summary}"
      body: "{block:description}"
      head: "{branch}"
      base: "{base}"
      draft: "{draft}"
  update_pull_request:
    tool: update_pull_request_body
    class: external
    textField: body
    args: { owner: repoOwner, repo: repoName, pullNumber: pullNumber, body: block }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      pullNumber: "{pullRequest}"
      body: "{block:description}"
  submit_review:
    class: external
    sides: { new: RIGHT, old: LEFT }
    steps:
      open:                          # no event: GitHub keeps it pending, only its owner sees it
        tool: create_pull_request_review
        args: { owner: repoOwner, repo: repoName, pullNumber: pullNumber, commitID: commit }
        call:
          owner: "{repository.owner}"
          repo: "{repository.name}"
          pullNumber: "{pullRequest}"
          commitID: "{commit}"
      comment:
        tool: add_pull_request_review_comment
        textField: body
        args: { owner: repoOwner, repo: repoName, pullNumber: pullNumber, path: diffPath, line: diffLine, startLine: diffLine, side: { oneOf: [LEFT, RIGHT] }, startSide: { oneOf: [LEFT, RIGHT] }, subjectType: { oneOf: [LINE] }, body: content }
        call:
          owner: "{repository.owner}"
          repo: "{repository.name}"
          pullNumber: "{pullRequest}"
          path: "{path}"
          line: "{line}"
          startLine: "{startLine}"
          side: "{side}"
          startSide: "{startSide}"
          subjectType: LINE
          body: "{finding}"
      submit:
        tool: submit_pending_pull_request_review
        textField: body
        args: { owner: repoOwner, repo: repoName, pullNumber: pullNumber, event: { oneOf: [COMMENT] }, body: content }
        call:
          owner: "{repository.owner}"
          repo: "{repository.name}"
          pullNumber: "{pullRequest}"
          event: COMMENT             # never APPROVE nor REQUEST_CHANGES (R9)
          body: "{review}"
  reply_review_comment:
    tool: add_reply_to_pull_request_comment
    class: external
    textField: body
    args: { owner: repoOwner, repo: repoName, pullNumber: pullNumber, commentId: reviewComment, body: content }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      pullNumber: "{pullRequest}"
      commentId: "{to}"
      body: "{field:comment}"
  pull_request_comment:              # in the conversation of the pull request; the number is the pull request's
    tool: add_issue_comment
    class: external
    textField: body
    args: { owner: repoOwner, repo: repoName, issue_number: pullNumber, body: content }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      issue_number: "{pullRequest}"
      body: "{field:comment}"
  merge:
    tool: merge_pull_request
    class: irreversible
    textField: commit_message
    args: { owner: repoOwner, repo: repoName, pullNumber: pullNumber, expectedHeadSha: commit, commit_message: free }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      pullNumber: "{pullRequest}"
      expectedHeadSha: "{commit}"

reads:
  tools: [pull_request_read, list_pull_requests, search_pull_requests]
  pattern: '^(pull_request_read|list_pull_requests|search_pull_requests)$'
  pullRequest:
    tool: pull_request_read
    only: { arg: method, in: [get] }
    sameRepository: true
    updatedField: updated_at
    fields:
      number: [[number]]
      url: [[html_url]]
      title: [[title]]
      body: [[body]]
      state: [{ map: [merged], values: { "true": merged } }, { map: [state], values: { open: open, closed: closed } }]
      draft: [[draft]]
      headBranch: [[head, ref]]
      headSha: [[head, sha]]
      headRepository: [[head, repo, full_name]]
      base: [[base, ref]]
      updated: [["{updatedField}"]]
  checks:
    tool: pull_request_read
    only: { arg: method, in: [get_check_runs] }
    sameRepository: true
    list: [check_runs]
    total: [total_count]
    with: { perPage: 100 }
    fields:                          # no commit in the answer: see the decisions
      name: [[name]]
      state: [{ map: [conclusion], values: { success: passing, neutral: passing, skipped: passing }, else: failing }]
  statuses:                          # the older commit statuses
    tool: pull_request_read
    only: { arg: method, in: [get_status] }
    sameRepository: true
    list: [statuses]
    total: [total_count]
    shaField: [sha]
    fields:
      name: [[context]]
      state: [{ map: [state], values: { success: passing, failure: failing, error: failing } }]
  reviews:
    tool: pull_request_read
    only: { arg: method, in: [get_reviews] }
    sameRepository: true
    list: []
    with: { perPage: 100 }
    pages: { size: perPage, max: 100, other: [page] }   # the answer has no total
    fields:
      id: [[id]]
      url: [[html_url]]
      author: [[user, login]]
      sha: [[commit_id]]
      body: [[body]]
      pending: [{ map: [state], values: { PENDING: "true" }, else: "false" }]
  threads:
    tool: pull_request_read
    only: { arg: method, in: [get_review_comments] }
    sameRepository: true
    list: [review_threads]
    total: [totalCount]
    with: { perPage: 100 }
    comments: [comments]
    fields:
      comment: [{ match: [html_url], pattern: '#discussion_r(\d+)$' }]
      path: [[path]]
      line: [[line], [original_line]]
      author: [[author]]
      url: [[html_url]]
      resolved: [[is_resolved]]
      body: [[body]]
  diff: { tool: pull_request_read, only: { arg: method, in: [get_diff] } }

createdKey:
  patterns: ['/pull/(\d+)\b', '"number"\s*:\s*(\d+)']
  format: "{repository}#{1}"
```

## Decisions

- **`mcp_apps_disable_form_deferral`:** in an app that draws the server's forms, `create_pull_request` answers with
  a form and creates nothing until the person submits it, where the text and the stamp could be changed
  after the approval. With the feature on, the call runs. The features also go in `X-MCP-Features`, since the app sends its own header and
  the header wins (#130).

- **A check with no `conclusion` yet** has no state, and the board reads it as `pending`.
- **The commit of the checks:** the server takes the head of the pull request, asks for its checks and does
  not say which commit it was. The board finds it out with the pull request reads before and after
  ([board.md](board.md#the-commit-of-the-checks)).
- **More than 100 checks** do not fit in one page, and the board never says `passing` for them. The person
  sees `pending` with how many were read.
- **Check runs and commit statuses both count.** They are two reads of the server, and a project may use
  either. With only one of them read, a failure in the other would look like green. The statuses answer
  brings its commit; the check runs one does not.
- **`commit_message` in `merge`** is in no call the board builds, so one sent by the agent makes the call
  differ from the recorded write and is refused (FR-010). The rule is there for the hook, which puts the
  stamp as its whole text.
- **`gh auth` is not a read:** `gh auth token` prints the token.
- **`merge_method`** is not in `args`, so it is refused: the repository's default applies.
- **`pull_request_comment` is `add_issue_comment`** (#91), a tool of the issues toolset, with the number of the pull request in
  `issue_number`. The address does not bring that whole toolset, which would give the forge's server the tools that write
  issues: it asks for the one tool, with `tools=add_issue_comment`. The server reads individual tools only from the
  `X-MCP-Tools` header, so `urlQueryHeaders` puts it there; in the address it is where the plant declares it and
  `validate` checks it. In the server's code (`WithTools`, `/x/{toolset}`) the header adds to the toolset of the address. GitHub's
  hosted server does the same (`tools/list`, 2026-12-30): 26 tools with the header, `add_issue_comment` among them, and 25 without it,
  even with `tools=` in the address. A comment sent this way was published on a pull request;
  the token needs *Pull requests: write*, or GitHub answers 403. If the call fails, the brief stays pending on the board with the reason, and
  `qaBrief: issue` sends it through the tracker.
- **`reaction` and `comment_id` in `add_issue_comment`** are not in `args`, so they are refused.
- **A review in three steps** ([review.md](review.md#publishing)). No tool of the server takes the comments
  with the review. It finds the pending review as "the latest of this user" and gives no number for it, so
  the board takes the number from a read of the reviews after `open`.
- **A line the diff does not have** is refused by `add_pull_request_review_comment`. The engine has already put
  such findings in the summary.
- **`reaction` in `add_reply_to_pull_request_comment`** is not in `args`, so it is refused.
- **The tracker's `add_issue_comment` also reaches a pull request**, since GitHub numbers both together. It
  stays guarded as a tracker write: approved text, stamp and approval.
- **The token:** fine-grained, one repository, *Pull requests: read and write*, *Contents: read* and *Commit
  statuses: read*. GitHub's published lists (seen on 2026-12-28) have *Checks* for its Apps and not for
  fine-grained tokens, so in a private repository the read of the check runs is expected to fail, and the board keeps
  the checks as `pending`: it never reads as green what it could not read. There the condition of the checks
  does not hold, and **a person merges on GitHub** (decided by the owner; #173 studies another way). Without *Contents: write* the merge tool fails at GitHub whatever the hook says, and the
  branch still goes up, because the push uses git's credentials. This is what the guide recommends; a
  plant with the station `merge` needs *Contents: write* too.
- **Branch protection of `base`** (guide): changes only by pull request, at least one approval (which leaves
  every merge waiting for a person, see [merge.md](merge.md#the-station)), the CI's checks
  required, no bypass for the account of the token.
