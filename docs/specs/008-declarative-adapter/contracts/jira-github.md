# Contract: Jira and GitHub as declarative adapters

The two built-in adapters, written in the format of [adapter.md](adapter.md). They must generate
the same files and build the same calls as `src/tracker/jira.ts` and `src/tracker/github.ts` today
(SC-001, SC-002). The texts named as message keys move unchanged from `src/i18n/generated.ts`
(`generated.jira.*`, `generated.github.*`) into the adapter's `messages`; the
`generated.<type>.issueTrackerDoc` texts move into `doc.en.md` and `doc.pt-BR.md`.

## Jira (`adapters/jira/adapter.yaml`)

```yaml
adapterSchema: 1
type: jira
kind: tracker
displayName: Jira
place: status
keyPattern: '^[A-Z][A-Z0-9_]*-\d+$'

text:
  converter: jira-markdown
  stamp: "\n\n----\n_{stamp}_"
  format: "HTML restrito do lote, que a fábrica converte para o Jira"

operations:
  update_issue:
    tool: jira_update_issue
    class: external
    textField: fields.description
    jsonContainer: true
    args:
      issue_key: issueKey
      fields: { json: { summary: content, description: content, labels: contentList } }
    call:
      issue_key: "{key:issue}"
      fields:
        summary: "{field:summary}"
        description: "{field:description}"
        labels: "{field:labels}"
        encode: json-text
        keepEmpty: true
  create_issue:
    tool: jira_create_issue
    class: external
    textField: description
    args: &create-args
      project_key: projectKey
      summary: content
      issue_type: free
      description: content
      additional_fields: { json: { parent: issueKey, labels: contentList } }
    call:
      project_key: "{project}"
      summary: "{field:summary}"
      issue_type: "{type:type}"
      description: "{field:description}"
      additional_fields: { parent: "{key:parent}", labels: "{field:labels}", encode: json-text }
  create_subtask:
    tool: jira_create_issue          # same tool, class and rules as create_issue
    class: external
    textField: description
    args: *create-args
    call:
      project_key: "{project}"
      summary: "{field:summary}"
      issue_type: "{subtaskType}"
      description: "{field:description}"
      additional_fields: { parent: "{key:parent}", labels: "{field:labels}", encode: json-text }
  link_issues:
    tool: jira_create_issue_link
    class: external
    textField: comment
    converters: { comment: jira-wiki }   # this tool skips the server's Markdown conversion
    args:
      link_type: { oneOf: [Blocks, Relates] }
      inward_issue_key: issueKey
      outward_issue_key: issueKey
      comment: content
    call:
      link_type: "{attr:type}"
      inward_issue_key: "{key:from}"
      outward_issue_key: "{key:to}"
      comment: "{field:comment}"
  transition_issue:
    tool: jira_transition_issue
    class: external
    textField: comment
    args: { issue_key: issueKey, transition_id: free, comment: content }
    call:
      issue_key: "{key:issue}"
      transition_id: '<id da transição para "{status:state}">'
      comment: "{field:comment}"
    note: transitionNote
  add_comment:
    tool: jira_add_comment
    class: external
    textField: comment
    args: { issue_key: issueKey, comment: content }
    call: { issue_key: "{key:issue}", comment: "{field:comment}" }

reads:
  tools: [jira_get_issue, jira_search, jira_get_transitions, jira_get_link_types, jira_get_project_issues]
  pattern: '^jira_(get_|search)'
  issue:
    tool: jira_get_issue
    updatedField: updated
    fields:
      key: [[key], { arg: issue_key }]
      summary: [[summary], [fields, summary]]
      status: [[status, name], [status], [fields, status, name]]
      type: [[issue_type, name], [issuetype, name], [fields, issuetype, name]]
      description: [[description], [fields, description]]
      updated: [["{updatedField}"], [fields, "{updatedField}"]]
  transitions: { tool: jira_get_transitions }
  listSubtasks: { tool: jira_search, how: subtasksHow }
  askedKey: { arg: issue_key }

createdKey:
  patterns: ['"key"\s*:\s*"({project}-\d+)"', '\b({project}-\d+)\b']

doc:
  rows:
    states: "| `{state}` | {status} |"
    issueTypes: "- {type}"
    tags: "`<{tag}>`"

messages:
  subtasksHow: { en: ..., pt-BR: ... }    # generated.jira.subtasksHow
  # Portuguese in every locale today (jira.ts); translating it is a separate change.
  transitionNote: 'leia as transições com jira_get_transitions e troque o marcador pelo id da que leva a "{status:state}"; se não houver, avise a pessoa'
```

## GitHub (`adapters/github/adapter.yaml`)

```yaml
adapterSchema: 1
type: github
kind: tracker
displayName: GitHub
place: label
keyPattern: '^[A-Z][A-Z0-9_]*-\d+$'

server:
  keyScheme: Bearer
  keyHeader: Authorization
  requiredKeys: [repository]
  urlQuery: { features: [issues_granular, issue_dependencies] }
  urlQueryHeaders: { features: X-MCP-Features }
  otherServers: 'api\.githubcopilot\.com|github-mcp-server|server-github'

shellDenied: [gh issue, gh api]

text:
  converter: github-markdown
  stamp: "\n\n----\n_{stamp}_"
  format: "HTML restrito do lote, que a fábrica converte para o Markdown do GitHub"

operations:
  update_issue:
    tool: update_issue_body
    class: external
    textField: body
    args: { owner: repoOwner, repo: repoName, issue_number: issueNumber, body: content }
    refuse:
      - { when: { field: summary }, message: unsupported.updateTitle }
      - { when: { field: labels }, message: unsupported.updateLabels }
      - { when: { noField: description }, message: unsupported.updateNoBody }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      issue_number: "{number:issue}"
      body: "{field:description}"
  create_issue:
    tool: create_issue
    class: external
    textField: body
    args: &create-args { owner: repoOwner, repo: repoName, title: content, body: content, parent_issue_number: issueNumber }
    refuse:
      - { when: { field: labels }, message: unsupported.newLabels }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      title: "{field:summary}"
      body: "{field:description}"
      parent_issue_number: "{number:parent}"
    note: typeNote                     # with {type:type}: the granular tool takes no type
  create_subtask:
    tool: create_issue                 # a sub-issue: the same creation with a parent
    class: external
    textField: body
    args: *create-args
    refuse:
      - { when: { field: labels }, message: unsupported.newLabels }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      title: "{field:summary}"
      body: "{field:description}"
      parent_issue_number: "{number:parent}"
  link_issues:
    tool: issue_dependency_write
    class: external                    # no textField: the batch's comment carries the stamp
    args:
      owner: repoOwner
      repo: repoName
      method: { oneOf: [add] }
      type: { oneOf: [blocking] }
      issue_number: issueNumber
      related_issue_number: issueNumber
    refuse:
      - { when: { attr: type, notIn: [Blocks] }, message: unsupported.linkType }
      - { when: { field: comment }, message: unsupported.linkComment }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      method: add
      type: blocking
      issue_number: "{number:from}"
      related_issue_number: "{number:to}"
  transition_issue:
    tool: update_issue_labels          # the factory product is a label
    class: external
    args: { owner: repoOwner, repo: repoName, issue_number: issueNumber, labels: free }
    refuse:
      - { when: { field: comment }, message: unsupported.transitionComment }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      issue_number: "{number:issue}"
      labels: '<issue labels with "{status:state}">'
    note: transitionNote
  add_comment:
    tool: add_issue_comment
    class: external
    textField: body
    args: { owner: repoOwner, repo: repoName, issue_number: issueNumber, body: content }
    call:
      owner: "{repository.owner}"
      repo: "{repository.name}"
      issue_number: "{number:issue}"
      body: "{field:comment}"

reads:
  tools: [issue_read, search_issues, list_issues, list_issue_types, get_label, list_label]
  pattern: '^(issue_read|search_issues|list_issues|list_issue_types|get_label|list_label)$'
  issue:
    tool: issue_read
    only: { arg: method, in: [get], orAbsent: true }
    sameRepository: true
    updatedField: updated_at
    fields:
      key: [{ from: [[number], { arg: issue_number }], positiveInt: true, format: "{project}-{value}" }]
      summary: [[title]]
      status: [{ labelIn: products }]
      type: [[type, name], [type], { labelIn: issueTypes }]
      description: [[body]]
      updated: [["{updatedField}"]]
  transitions: { tool: issue_read }    # no transitions: the station reads the labels first
  listSubtasks: { tool: issue_read, how: subtasksHow }
  askedKey: { arg: issue_number, positiveInt: true, format: "{project}-{value}", sameRepository: true }
  access:                              # the doctor's test read
    tool: list_issues
    call: { owner: "{repository.owner}", repo: "{repository.name}", perPage: 1 }
    denied: 'Could not resolve to a Repository|404 Not Found|Resource not accessible by|SAML enforcement|Bad credentials'

createdKey:
  patterns: ['"number"\s*:\s*(\d+)', '/issues/(\d+)\b']
  format: "{project}-{1}"

doc:
  rows:
    states: "| `{state}` | `{status}` |"   # the status in backticks too, unlike Jira
    issueTypes: "- {type}"
    tags: "`<{tag}>`"

messages:                              # each from generated.github.<key>, unchanged
  unsupported.newLabels: { en: ..., pt-BR: ... }
  unsupported.updateTitle: { en: ..., pt-BR: ... }
  unsupported.updateLabels: { en: ..., pt-BR: ... }
  unsupported.updateNoBody: { en: ..., pt-BR: ... }
  unsupported.linkType: { en: ..., pt-BR: ... }       # with {attr:type}
  unsupported.linkComment: { en: ..., pt-BR: ... }
  unsupported.transitionComment: { en: ..., pt-BR: ... }
  typeNote: { en: ..., pt-BR: ... }                   # with {type:type}
  transitionNote: { en: ..., pt-BR: ... }             # with {status:state}
  markerNote: { en: ..., pt-BR: ... }                 # with {project}
  subtasksHow: { en: ..., pt-BR: ... }
  urlQueryMissing: { en: ..., pt-BR: ... }            # generated.github.featuresMissing
```

The generic `server.urlQuery` check uses the adapter's `urlQueryMissing` message when it has one, and
the engine's generic one otherwise, so GitHub's message stays the same.

## What stays code, and where

| Piece | Stays in | Why ([research R4](../research.md#r4-what-stays-code-and-the-decision-for-each-case)) |
|---|---|---|
| `jiraMarkdown`, `jiraPlainWiki`, `githubMarkdown` | `src/tracker/convert/`, as converters `jira-markdown`, `jira-wiki`, `github-markdown` | a converter is part of the guard: the hook compares the call with its output |
| The check of each `ArgRule` (`issueKey`, `issueNumber`, `repoOwner`...) | the `PreToolUse` hook | the hook is the boundary; a rule is code with a test |
| `PROJECT-N` ↔ number, and the placeholder of a key the batch is creating | the board (`{number:...}`, `markerNote`) | key handling is the board's, for every target |
| Reading labels as text or `{ name }` (`labelIn`), `positiveInt`, `sameRepository` | read extractors in the engine | closed set, one test each |
| Status by issue type, transition pending until `PostToolUse` | the core | the kind says which operation is the transition; the rest is the board's model |
| The `tracker` kind: the six operations, the read roles, the floors | the engine | [research R3](../research.md#r3-kinds-the-operation-vocabulary-stays-in-the-engine) |

Nothing else in `jira.ts` and `github.ts` stays: their `TrackerAdapter` objects are replaced by the
two files above, loaded through the same registry.
