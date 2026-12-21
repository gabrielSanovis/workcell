# Contract: adapter file `adapterSchema` 1

`adapters/<type>/adapter.yaml`, in the engine (built-in) or in the preset. The folder also holds the
document templates `doc.<locale>.md`. Complete examples: [jira-github.md](jira-github.md).

## File

```yaml
adapterSchema: 1
type: acme                       # the name a plant uses in targets.<name>.type
kind: tracker                    # the operation vocabulary (research R3)
displayName: Acme
place: status                    # the word of products.<p>.lives.<target> (spec 007 R4)
keyPattern: '^[A-Z][A-Z0-9_]*-\d+$'

server:
  keyHeader: Authorization       # optional; default the Azure API Management header
  keyScheme: Bearer              # optional
  requiredKeys: [repository]     # optional: plant keys this target needs besides the common ones
  urlQuery: { features: [issues, links] }   # optional: values the mcpUrl query must list
  otherServers: 'acme-mcp|api\.acme\.example'   # optional: other servers that reach this target

shellDenied: [acme issue]        # optional: shell commands that write to the target without the hook

text:
  converter: github-markdown     # named converter (research R4): jira-markdown, jira-wiki, github-markdown, plain
  stamp: "\n\n----\n_{stamp}_"
  format: "the batch's restricted HTML, converted to Acme Markdown by the factory"

operations:
  add_comment:
    tool: acme_add_comment
    class: external
    textField: body
    args: { issue: issueKey, body: content }
    call: { issue: "{key:issue}", body: "{field:comment}" }
  # ... one entry per operation of the kind the adapter maps

reads:
  tools: [acme_get_issue, acme_search, acme_get_transitions]
  pattern: '^acme_(get_|search)'
  issue:
    tool: acme_get_issue
    updatedField: updated
    fields:
      key: [[key], { arg: issue }]
      summary: [[summary]]
      status: [[status, name]]
      type: [[type, name]]
      description: [[description]]
      updated: [["{updatedField}"]]
  transitions: { tool: acme_get_transitions }
  listSubtasks: { tool: acme_search, how: listSubtasksHow }
  askedKey: { arg: issue }

createdKey:
  patterns: ['"key"\s*:\s*"({project}-\d+)"']

messages:
  listSubtasksHow:
    en: "search with `parent = <KEY>`"
    pt-BR: "busque com `parent = <CHAVE>`"
```

## Operations

| Key | Required | Meaning |
|---|---|---|
| `tool` | yes | the tool's name in the MCP server, without `mcp__<server>__` |
| `class` | yes | `read`, `local`, `external` or `irreversible`; not below the kind's floor |
| `approval` | no | `board` or `ask`; default `board` for `external` and `ask` for `irreversible`; refused on `read` and `local` |
| `args` | yes | argument name → rule; arguments not listed are refused by the hook |
| `call` | yes for operations the board builds | the call's arguments, see [Call](#call) |
| `textField` | no | where the stamp goes (`a.b`: field `b` inside `a`); without it, the call goes unstamped and the batch's comment carries the stamp (today's GitHub labels) |
| `jsonContainer` | no | the part of `textField` before the dot arrives as JSON text |
| `converters` | no | field → converter, for a field the target writes in another markup (Jira's link comment) |
| `refuse` | no | what the target cannot take, see [Refusals](#refusals) |
| `note` | no | message key: what the station completes before calling (Jira's transition id) |

### Argument rules

Today's `ArgRule`, by name, unchanged in meaning: `content`, `contentList`, `issueKey`, `projectKey`,
`issueNumber`, `repoOwner`, `repoName`, `free`, `{ oneOf: [...] }`, `{ json: { field: rule, ... } }`.
The check of each one stays in the hook. A new rule is engine code (`unknown-arg-rule`).

## Call

`call` is the tool's arguments. A string value is a text where `{...}` are expressions; a value that
is exactly one expression keeps the expression's type (a number stays a number, a list stays a list).

| Expression | Value | Today |
|---|---|---|
| `{project}` | the target's `project` | `ctx.project` |
| `{repository.owner}`, `{repository.name}` | the parts of the target's `repository` | `repoArgs()` |
| `{key:<attr>}` | the target key of the item the write's attribute names, or the placeholder of a key the same batch is still creating | `ctx.key()` |
| `{number:<attr>}` | the `N` of that key as a number (a placeholder stays text, and the call gets `messages.markerNote`) | `issueNumber()` |
| `{type:<attr>}` | the real issue type name of the preset type in the attribute | `ctx.issueType()` |
| `{subtaskType}` | the real name of the subtask type | `ctx.subtaskType` |
| `{status:<attr>}` | the target status of the product in the attribute, by the issue's type when known | `ctx.status()` |
| `{field:<name>}` | the batch field, converted (`summary`, `description`, `comment`, `labels`) | `CallFields` |
| `{attr:<name>}` | the write's attribute as written | `attrs[...]` |

An expression on an attribute the write does not have gives no value. An object value may have
`encode: json-text`: the object is sent as JSON text. After the template is filled, an argument with
no value, an empty list or an empty object is left out (today's `present()`), before `encode`; an
object with `keepEmpty: true` is sent even when empty (Jira's `fields`, always sent today). A string
with no expression is sent as written (GitHub's `method: add`).

An operation may have `note`, the key of a message with the same expressions, sent with the call for
the station to complete. When a `{number:...}` is still a placeholder, `messages.markerNote` is added,
after the note and `; ` when there is one (today's GitHub `buildCall`). A message is a map by locale,
or one string for every locale (the Jira transition note is Portuguese in every locale today, and
stays so). Every argument the template writes must have a rule in `args`
(`template-arg-without-rule`). An expression not in the table is `unknown-expression`.

## Refusals

`refuse` is a list; the first that matches stops the call, and the board keeps the write pending with
the message (today's `UnsupportedWrite`).

```yaml
refuse:
  - { when: { field: summary }, message: updateTitle }          # the batch has this field
  - { when: { noField: description }, message: updateNoBody }   # the batch lacks this field
  - { when: { attr: type, notIn: [Blocks] }, message: linkType } # the attribute is not one of these
```

A field "is there" when it has a value and, for a list, at least one item. The three conditions
are the whole set. `message` is a key of `messages`, with `{attr:<name>}`
available.

## Reads and keys

- `reads.tools`: each goes in `permissions.allow`.
- `reads.pattern`: a tool of the server matching it, case ignored as today, passes the hook (and the provider's own
  permission mode decides); it must match no operation's tool.
- Any other tool of the server is refused by the hook (closed by default).
- `reads.issue.fields.<field>`: a list of alternatives, the first that gives a value wins. An
  alternative is a path in the response object (`[fields, status, name]`, where `"{updatedField}"` is
  the read's `updatedField`) or an extractor:

| Extractor | Value | Today |
|---|---|---|
| `{ arg: <name> }` | the call's argument | Jira `key` from `issue_key` |
| `{ labelIn: products \| issueTypes }` | the issue's label (`labels`, as text or `{ name }`) that is a product status, or an issue type, of the target | GitHub `status`, `type` |
| `{ from: [<alternatives>], positiveInt: true, format: "{project}-{value}" }` | the first value of `from`, dropped unless a positive integer when `positiveInt`, written with `format` | GitHub `key` |

- `reads.issue.only: { arg: <name>, in: [...], orAbsent: true }`: the call is a read of one issue only
  then (GitHub `issue_read` with `method: get`); otherwise the read is not recorded.
- `reads.issue.sameRepository: true`: the call's `owner` and `repo` must be the target's repository
  (case ignored), or the read is not recorded.
- `reads.askedKey: { arg, format?, sameRepository? }`: the key a read asked for.
- `createdKey.patterns`: regular expressions over the creation's response text, tried in order, each
  with one group; `{project}` is the target's project with everything but letters, digits and `_`
  removed. `createdKey.format` (default `"{1}"`) writes the key from the group.

A new extractor is engine code (`unknown-extractor`).

## Document

`doc.<locale>.md`, one per locale the engine supports, is `docs/agents/issue-tracker.md` for a
`tracker` adapter. Placeholders: `{generatedMd}`, `{project}`, `{repository}`, `{mcpServer}`,
`{subtaskType}`, `{decisionType}`, `{issueTypes}`, `{states}`, `{tags}`, and `{tool:<name>}` for the
full name of a tool of the server. A missing locale falls back to `en`.

## Rules

What `validate` and `preset-check` refuse in an adapter a plant uses:

| Code | When |
|---|---|
| `adapter-schema` | the file does not parse, or `adapterSchema` is not 1, or a required key is missing |
| `unknown-kind` | `kind` is not one the engine has |
| `unknown-type` (today's code) | a plant target's `type` is neither built-in nor in the preset's `adapters/`; the message lists both |
| `adapter-shadows-builtin` | a preset adapter has the type of a built-in one |
| `unknown-operation` | an operation name is not in the kind |
| `unmapped-operation` | a station writes, or a machine can do, an operation the target's adapter does not map |
| `operation-without-class` | an operation has no `class` |
| `unknown-operation-class` | `class` is not `read`, `local`, `external` or `irreversible` |
| `class-below-floor` | the class is lower than the kind's floor for that operation |
| `irreversible-needs-approval` | an `irreversible` operation has an `approval` other than `ask` |
| `unknown-approval` | `approval` is not `board` or `ask`, or is set on a `read` or `local` operation |
| `tool-class-conflict` | two operations on the same tool differ in class, approval, `textField`, `jsonContainer` or `args` |
| `read-pattern-matches-operation` | `reads.pattern` matches the tool of an operation |
| `unknown-arg-rule` | an argument rule the engine does not have |
| `template-arg-without-rule` | `call` writes an argument with no rule in `args` |
| `unknown-expression` | a `{...}` the template set does not have |
| `unknown-converter` | `text.converter` or a `converters` value the engine does not have |
| `unknown-extractor` | a read extractor the engine does not have |
| `invalid-pattern` | a regular expression does not compile, or a `createdKey` pattern has not exactly one group |
| `plant-operations-reserved` | the plant has `targets.<name>.operations` |
