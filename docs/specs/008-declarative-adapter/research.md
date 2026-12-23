# Research: declarative adapter with operation classes

Decisions for [spec.md](spec.md), numbered so the code can cite them (`008 R5`).

## R1. One adapter is one folder of data, in the engine or in the preset

**Decision:** an adapter is `adapters/<type>/adapter.yaml`, plus the templates of its document
(`doc.en.md`, `doc.pt-BR.md`). The engine ships `adapters/jira/` and `adapters/github/` in its
package; a preset may ship more under its own `adapters/`. `targets.<name>.type` names the adapter.
A preset adapter cannot take the name of a built-in one (`adapter-shadows-builtin`).

**Why:** #74 asks for the adapter in the preset, so plugging a tool is a preset release. Keeping the
first-party adapters in the engine (not in the example preset) keeps every plant that says
`type: jira` working whatever preset it uses, which today's code guarantees.

**Why no shadowing:** a preset that replaces `jira` would change the guards of every plant that uses
it without the plant saying so. A preset that wants another Jira server writes another type
(`jira-cloud`), and the plant chooses it.

**Rejected:** adapters in the plant (`factory/adapters/`). The plant is per project; an adapter is
shared by every project that uses the same tool, as machines are. A project-local adapter can come
later with the same format.

**Rejected:** one file per kind with every target in it. A preset that adds one tracker would have
to copy the others.

## R2. Four classes, ordered

**Decision:**

| Class | What it can do | Example |
|---|---|---|
| `read` | nothing outside the agent's context | read an issue, list transitions |
| `local` | change something in the project that can be undone, inside the item's scope | commit on the item's branch (#76) |
| `external` | change a system other people see; can be corrected but not taken back silently | comment, transition, open a pull request |
| `irreversible` | change that cannot be undone, or whose effect is out before anyone can undo it | merge, production deploy |

Ordered `read` < `local` < `external` < `irreversible`. A class is per operation, not per tool: two
operations on the same tool must agree (`tool-class-conflict`).

**Why the order:** the floors (R7) and the "raise, never lower" rule need one.

**Why `local` exists now, with no tracker operation in it:** #76 needs it, and the guard it gets
(machine permission, no approval) must be in the same table as the others, checked by the same
rules.

**Rejected:** a boolean `reversible` on each operation. It cannot tell a read from a local write, and
the guards are four, not two.

## R3. Kinds: the operation vocabulary stays in the engine

**Decision:** an adapter declares its `kind`. The kind is the list of operations and read roles the
engine knows how to drive, with the floor of each operation. The `tracker` kind is today's six writes
(`update_issue`, `create_issue`, `create_subtask`, `link_issues`, `transition_issue`, `add_comment`),
all with floor `external`, and the read roles `getIssue`, `transitions`, `listSubtasks`, `search`. An
operation name outside the kind is `unknown-operation`.

**Why:** the operations are what the board, the batch (`<write op="...">`), the station's `writes`
and the machine's `can` talk about. A new operation is new batch syntax and new board behaviour; that
is engine work whatever the format. What the adapter frees is the **mapping**: any tracker whose MCP
server can do these six operations needs no engine release.

**Reserved for the next specs:** the `forge` kind (#76: `commit`, `push_branch`, `open_pull_request`,
`update_pull_request`, `review_comment`, `merge`) and the `release` kind (#77: `deploy`). Their floors
that this spec fixes now, so no later adapter can lower them: `merge` and `deploy` are
`irreversible`; `open_pull_request`, `update_pull_request` and `review_comment` are `external`.

**Rejected:** operations as free names in the adapter. A station could then write an operation the
batch cannot express, and the floors could not exist, since the engine would not know what a name
does.

## R4. What stays code and the decision for each case

Today's `TrackerAdapter` mixes data (tool names, argument rules) with code. Each piece:

| Today (code) | Fits as data? | Decision |
|---|---|---|
| `writeTool()`: tool, `textField`, `jsonContainer`, `args` | yes | `operations.<op>` in the adapter, same fields |
| `ArgRule` kinds (`issueKey`, `repoOwner`...) and their check in the hook | the choice yes, the check no | the adapter picks a rule by name; each rule's check stays in the hook, closed set (`unknown-arg-rule`) |
| `buildCall()`: arguments from the batch write | yes, with a small template language | `operations.<op>.call`, with the closed expressions of [contracts/adapter.md](contracts/adapter.md#call) |
| `UnsupportedWrite` (GitHub cannot take a title change, a link comment) | yes, as conditions | `operations.<op>.refuse`, with three closed conditions and a message per locale |
| `renderHtml`: batch HTML → Jira wiki or GitHub Markdown | **no** | stays code as **named converters** (`jira-markdown`, `jira-wiki`, `github-markdown`, `plain`); the adapter picks one, per adapter and per field. A target with a new markup needs an engine release, or uses `github-markdown` (CommonMark) or `plain` |
| `readIssue()`: issue fields from the read's response | yes, with extractors | `reads.issue.fields`, each a list of paths or a closed extractor (`arg`, `labelIn`, `from` with `positiveInt` and `format`) |
| GitHub's `sameRepository` and `method: get` guards on a read | yes | `reads.issue.only` and `reads.issue.sameRepository: true` |
| `askedKey()` | yes | `reads.askedKey: { arg, positiveInt?, format?, sameRepository? }` |
| `createdKey()`: the key in the creation's response text | yes | `createdKey.patterns`, regular expressions with one group, `{project}` escaped by the engine |
| `issueTrackerDoc()` with the i18n catalog | yes | `doc.<locale>.md` in the adapter's folder, fixed placeholders; the text moves out of the engine catalog unchanged; the line format of the list placeholders (`{states}`, `{issueTypes}`, `{tags}`) is the adapter's (`doc.rows`), since Jira and GitHub write `{states}` differently today |
| `mcpUrlProblem()` (GitHub `?features=`) | yes | `server.urlQuery: { features: [...] }`, values the URL must list; one generic message |
| `keyScheme`, `keyHeader`, `requiredKeys`, `shellDenied`, `otherServerPattern`, `keyPattern`, `formatStamp`, `place`, `textFormat`, `issueUpdatedField` | yes | plain fields of the adapter |
| GitHub `PROJECT-N` ↔ number, placeholder note for a key the batch is still creating | the use yes, the logic no | `{number:<attr>}` in a template and `messages.markerNote`; the conversion stays in the engine |
| Status per issue type, transition pending in `PostToolUse` | no: core behaviour | stays in the core; the kind says which operation is the transition (`transition_issue`) |

**Why converters stay code:** a markup converter is a parser of the restricted HTML (spec 005) and
a writer with escaping rules; as data it would be a programming language, and a wrong escape is how
batch text the inspector approved turns into something else at the target. The hook compares the
call with the converter's output, so the converter is part of the guard.

**Why extractors and template expressions are closed sets:** the same reason. Each one is a few lines
in the engine with a test; a free expression language would let a preset write a check the hook
cannot reason about.

**Rejected:** an escape hatch to a JavaScript file in the preset. It brings back code in the preset
with none of the engine's tests, and the hooks would have to load preset code at run time.

## R5. The guard each class generates

**Decision:** as in [contracts/guards.md](contracts/guards.md). In short:

- `read`: in `permissions.allow` (named reads) or passing the hook by `reads.pattern`; no hook check.
- `local`: not in any permission list; the hook allows it when a station is active, its machine can
  do the operation and its arguments pass their rules (closed by default, no content rules), and
  refuses it otherwise. No inspection, no stamp.
- `external`: today's tracker write, unchanged: active station (or a board write), approved
  inspection, argument rules against the converted batch, stamp, `ask` or `allow` with an unused
  board approval.
- `irreversible`: everything `external` does, but the hook never answers `allow`; a board approval is
  named in the reason and **not** reserved (a refused confirmation must not leave it spent), the stamp
  is the conversation's (`aval de <person> (conversa)`, citing the board approval), and the person
  confirms the call. The tool also goes in `permissions.ask`.

**Why `permissions.ask` only for `irreversible`:** an `ask` rule wins over the hook's `allow`
(spec 005, R5), which is why external writes are not there: the board approval would stop working.
For an irreversible operation that is exactly the point: even a hook that wrongly answered `allow`
would still be asked. Defense in depth at no cost.

**Why `local` has no stamp:** a local change is in the project's own history (the commit is the
record). #76 decides how the item's branch is enforced; here, `local` only means the machine must be
allowed to.

**Rejected:** a board approval that allows an irreversible operation. The board approval is given on
the batch text, before the call exists; for a merge or a deploy, the moment of the call is what the
person must see.

## R6. Nothing lowers the approval of an irreversible operation

**Decision:** an `irreversible` operation has `approval: ask`, written or by default. `validate`
refuses any other value (`irreversible-needs-approval`). There is no key in the plant, the preset's
stations or the machines that changes an operation's approval or class; the plant's
`targets.<name>.approval` keeps accepting only `ask`. When a later version adds a weaker approval (an
automated origin, #78), it applies at most to `external`; the rule is written here so that spec does
not have to reopen it.

**Why in `validate` and not only in the hook:** the hook would still ask, so a preset with
`approval: board` on a merge would not be unsafe, but it would be wrong without anyone noticing.
Refusing it at `validate` tells the preset author.

**Rejected:** letting the plant raise a class or an approval in this cut. It is useful (a project
that wants to confirm every comment), but it is a new plant key with its own rules; reserved as
`targets.<name>.operations` and refused for now.

## R7. Floors are the engine's; the adapter can only raise

**Decision:** each operation of a kind has a floor (R3). The adapter's class must be equal or higher
(`class-below-floor`). An adapter may raise one: a tracker whose transitions trigger something that
cannot be undone can declare `transition_issue` as `irreversible`.

**Why:** the class is the only thing between a preset and the guard. Without a floor, a preset could
declare `merge` as `read` and the factory would let an agent merge freely. The floor is the part of
#74's "no preset turns it off" that the engine can actually check.

**Accepted risk:** the floor is per operation of the kind, so it cannot see a tool that does more than
its name says (a "comment" tool that also closes the issue).

**The reads are new trust, and they are bounded.** A tool the adapter lists as a read goes into
`permissions.allow` and passes the hook with no station, inspection, stamp or approval. Today the
reads are engine code (`readToolPattern` in `jira.ts` and `github.ts`), reviewed and tested with the
engine. A preset adapter moves that decision to the preset's author, who may publish a remote
package: an adapter with `reads.tools: [acme_delete_issue]`, or a pattern like
`'^(?!acme_add_comment$).*'`, would free a write. So:

- no tool in `reads.tools`, nor a role tool (`reads.issue`, `reads.transitions`,
  `reads.listSubtasks`), may be the tool of an operation (`read-tool-is-operation`); `reads.pattern`
  may match no operation's tool (`read-pattern-matches-operation`);
- every tool in `reads.tools` and every role tool must match `reads.pattern`, case ignored like the
  hook (`read-tool-outside-pattern`), so `permissions.allow` and the hook agree;
- a **preset** adapter may not have `reads.pattern` (`preset-read-pattern`): its reads are the exact
  names in `reads.tools` and the role tools, and the engine writes the hook's pattern as that exact
  list (`^(a|b|c)$`, escaped), as GitHub's is today;
- `validate` and `plan` list, for each target with a preset adapter, the reads it frees (warning
  `preset-reads`, naming the adapter and the tools), so the engineer who adopts the preset sees them,
  and a new read in a preset update shows in `plan`.

What stays accepted: an exact tool name the preset lists as a read that is in fact a write not mapped
by any operation. `validate` cannot know what a tool does; the listing is how a person gets to check.

**Rejected:** generating no `permissions.allow` for a preset adapter's reads. The provider would ask
for every read, which makes the station unusable, and a person who clicks "always allow" ends where
the allow list is, with no listing.

## R8. The call template

**Decision:** `operations.<op>.call` is the arguments of the tool as YAML, where a string value may be
one expression `{...}` or a text with expressions. The expressions are a closed set (see
[contracts/adapter.md](contracts/adapter.md#call)): the target's project and repository, the key or
number of an item the write names, the real issue type, the status of a product, a converted field
of the batch, a raw attribute. An argument whose value comes out empty (no value, empty list, empty
object) is left out of the call, as today's `present()`. `encode: json-text` sends an object as JSON
text (Jira `fields` and `additional_fields`).

**Why:** it covers every call Jira and GitHub build today (see
[contracts/jira-github.md](contracts/jira-github.md)), and the hook already reads the same arguments
with the same rules, so the template and the rules can be checked against each other at `validate`:
every argument the template writes must have a rule (`template-arg-without-rule`).

**Rejected:** conditionals and loops in the template. The only conditions today are "this field is
missing" (dropped) and "GitHub cannot take this" (refused, R4); both have their own key.

## R9. Compatibility: the built-ins generate the same bytes

**Decision:** the Jira and GitHub adapters are rewritten as data with the same tool names, argument
rules, call arguments, notes, stamp format and documents. The manifest keeps its shape: an operation's
`class` goes into `writeTools[tool]` only when it is not `external`, and `approval` only when it is
not the class default. Jira and GitHub have only `external` operations with the default approval, so
their manifest, settings, skills and documents are byte-identical. The exception is the engine's
bundles (`.claude/factory/hooks.mjs` and `.claude/factory/board.mjs`): they are copies of the engine's
code, #108 changes that code (the hook reads `class` and `approval`, the board reads adapters as data),
so `apply` rewrites them and the lockfile changes in their two hashes besides `motor`, as with any
engine release that touches the hooks or the board. The same goes for the `messages` of
`manifest.json`: they are the hook's texts, engine text that the bundle cannot read from the preset,
and #112 adds those of the new guards (`hooks.local.*`, `hooks.write.unknownClass`,
`hooks.board.confirmApproval`); `manifest.json` changes only there, and the lockfile in its hash. `manifestVersion` does not change:
the hook bundle is generated with the manifest, so they always agree, and the new bundle refuses a
write tool whose `class` it does not know instead of treating it as `external`.

Plant schema does not change (`schemaVersion` 4 stays); preset schema does not change
(`presetSchema` 2 stays): `adapters/` is a new optional folder. A preset that ships adapters must set
`motor` to allow the first engine that reads them; an older engine fails closed on the unknown type.

**Why:** the change is internal for every factory in use (SC-001), as 007 was: what the factory
writes to the project (skills, agents, settings, manifest, documents) does not change.

**Rejected:** a `presetSchema` 3 for `adapters/`. Nothing in the existing keys changes meaning, and
`motor` already keeps an older engine away.

## R10. The lockfile records preset adapters

**Decision:** for a target whose adapter comes from the preset, the lockfile records
`adapters.<type>: { path, sha256 }` of the adapter's folder (the YAML and the document templates).
Built-in adapters are covered by `motor` and are not recorded, so lockfiles of Jira and GitHub plants
do not change.

**Why:** `plan --check` must notice that the preset's adapter changed, as it notices a machine.

## R11. New diagnostic codes

`adapter-schema`, `adapter-shadows-builtin`, `unknown-kind`, `unknown-operation`,
`unmapped-operation`, `operation-without-class`, `unknown-operation-class`, `class-below-floor`,
`irreversible-needs-approval`, `unknown-approval`, `tool-class-conflict`,
`read-pattern-matches-operation`, `read-tool-is-operation`, `read-tool-outside-pattern`,
`preset-read-pattern`, `preset-reads` (warning), `unknown-arg-rule`, `content-rule-on-local`, `template-arg-without-rule`,
`unknown-expression`, `unknown-converter`, `unknown-extractor`, `invalid-pattern`,
`plant-operations-reserved`; from `preset-check`, `adapter-not-conformant`, `adapter-removed`,
`operation-removed`, `class-lowered` and `adapter-reads-added` (warning). All go in the glossary table
(FR-017).

## R12. The run-time copy of a preset adapter

**Decision:** the board server and the hooks run from bundles in `.claude/factory/` and never read
the preset. The built-in adapters are bundled with them. For a target whose adapter comes from the
preset, `apply` writes `.claude/factory/adapters/<type>.json`: the parts the board and the hooks use
at run time (operations with their templates and refusals, reads, `createdKey`, `text`), with the
document templates left out. `plan --check` compares it like any generated file.

**Why:** today the board calls `getAdapter(type)` (`readIssue`, `askedKey`, `createdKey`, `buildCall`)
inside its bundle. A preset adapter is not in the bundle, and the bundle must not load files from the
preset folder (the preset may live in `node_modules` or a path only `apply` resolves).

**Rejected:** putting the whole adapter in `manifest.json`. It would change the manifest of every
factory, Jira and GitHub included, breaking SC-001, for data only preset adapters need there.
