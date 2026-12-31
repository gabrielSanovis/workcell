# Research: repository and forge target

Decisions for [spec.md](spec.md), numbered so the code can cite them (`009 R3`).

## R1. One target for the repository and its forge

**Decision:** the plant gets one more target, of kind `forge`: one repository on one forge. It is a block
of `targets`, with an adapter named in `type`, like the tracker. A plant has exactly one enabled
tracker and at most one enabled forge. `schemaVersion` stays 4 and the keys are additions.

**Why:** a branch, a commit and a pull request are the same change seen from two sides. Two targets
(`repository` and `forge`) would have to agree on the repository, the branch and the base, and a
product would need two places for one thing.

**Why the tracker and the forge stay apart even on GitHub:** an issue and a pull request need different
tools and different permissions, and a plant with Jira uses the same forge. With GitHub on both sides
the plant has two blocks and two MCP servers (`duplicate-server` holds), each with the toolset it
needs and, if the person wants, its own token.

**Rejected:** making `type: github` cover both. The adapter would have two kinds, and every plant on
GitHub Issues would get the forge's guards without asking.

**Rejected:** a new `schemaVersion`. No existing key changes meaning.

## R2. Git is the engine's, the forge is the adapter's

**Decision:** the operations of the `forge` kind come in two groups:

| Group | Operations | Who maps them |
|---|---|---|
| git | `start_branch`, `commit`, `push_branch` | the engine, through its own MCP server, `factory-repo` |
| forge | `open_pull_request`, `update_pull_request`, `submit_review`, `reply_review_comment`, `pull_request_comment`, `merge` | the adapter, on the forge's MCP server |

`factory-repo` is a Node bundle (`.claude/factory/repo.mjs`), started by the provider over stdio like
the board, and generated only in a plant with a forge target. It runs the installed `git` with fixed
argument lists, never a shell.

**Why a server for git:** spec 008 left open how a `local` operation is reached. As an MCP tool, a commit
goes through the same hook, with the same closed argument rules and the same class table, and the
server is the "tool that only accepts the branches of the item" #76 asks for: the branch is not an
argument, so there is nothing to get wrong or to forge.

**Why not in the adapter:** git is the same on every forge. Mapping it per adapter would let a preset
change how a push is made, which is the guard itself. An adapter that maps one of the three is refused
(`engine-operation`).

**Why not inside the board server:** its contract says it has no client of any target (spec 005,
FR-030), and it runs in every factory.

**Rejected:** the forge's API for commits (`push_files`, `create_or_update_file` on GitHub). The content
would go through the model a second time, the tests would not have run on it, and it writes to any
branch.

**Rejected:** plain `git` in the shell with a hook that reads the command. A command is text a shell
rewrites before running; that check exists ([R5](#r5-what-the-code-refuses-and-what-it-cannot)), as a
second layer, not as the way in.

## R3. The class of each operation

**Decision:**

| Operation | Floor | Why |
|---|---|---|
| `start_branch`, `commit` | `local` | they change only this computer's repository, and git undoes them |
| `push_branch` | `local`, and asks a person when it changes the CI's files | decided by the owner, see below |
| `open_pull_request`, `update_pull_request`, `submit_review`, `reply_review_comment`, `pull_request_comment` | `external` | they ask for other people's attention, in the project's name |
| `merge` | `irreversible` | it changes the base branch everyone builds on; a revert is a new change |

Editing files is not an operation of the target: it is the agent's own tool, inside the machine's
permissions, except for the guard files ([contracts/guards.md](contracts/guards.md#guard-files)).

**`push_branch` is free, and what that means.** It is `local`, as spec 008 reserved it: the machine calls it
without inspection, approval or stamp. The owner decided it (Q1), and it is the one exception to principle
II. The limits stay in code, in the hook and again in `factory-repo`:

- only the item's branch, which the engine computes, on the plant's repository;
- never forced;
- only commits made by `commit` for that item, with no guard file and no known format of secret in them
  ([contracts/repository-server.md](contracts/repository-server.md#secrets)).

| | With approval (rejected by the owner) | Free (decided) |
|---|---|---|
| What people can read on the branch | only what was inspected and approved | everything the station committed, right or wrong, before any inspection. A secret is stopped only when the code recognises it |
| Who starts the CI | a person | the agent, at each push; a person, when the push changes the CI's files |
| An open pull request | changes only with an approval | gets the commits as they are pushed; its text, its state and the item's state still need one |
| What the approval of the pull request covers | the push too | the pull request **at one commit**: with another one on the branch, it is refused |

**The approval still names a commit.** `open_pull_request` and `update_pull_request` carry the commit the
inspector read. If the branch on the remote is at another one, the call is refused, and the station
prepares the batch again. So what was delivered to `review` is always what a person approved.

**The CI is the cost.** On a branch of the same repository it usually has the project's secrets. A push that
changes the CI's own files makes it run what the agent wrote, before anybody saw it. So **that push asks a
person** (the owner, Q8). The adapter says which files they are, and the comparison is with what the remote has
([contracts/repository-server.md](contracts/repository-server.md#files-of-the-ci)).

**Rejected:** comparing every push with the base. After one accepted change to the CI, each later push of the item
would ask again about the same change, and people would learn to click without reading.

**Rejected:** asking for all of `pipelines`. An issue template is there because it matters for the merge, and the CI
does not run it.

**Rejected:** the class depending on the state (free before the pull request exists, approved after). The
hook would decide by something it reads from the board, and the same call would sometimes ask and
sometimes not.

**Rejected:** adding `push` to `open_pull_request` as one operation. The CI would only see the change after
the approval, and the person would approve without its result.

## R4. Merge: conditions the code checks

**Decision:** the factory may merge a pull request that another session reviewed and that touches nothing of
medium or high impact (the owner, Q3). The engine checks it, with the checks passing, all for the commit
to be merged ([contracts/merge.md](contracts/merge.md)). A condition that fails denies the call. When all hold,
**a person still confirms** (the owner, Q3): `merge` is `irreversible`, and the rule of #74 and spec 008, that
nothing turns that approval off, stays whole.

**Why the engine and not a station's inspection:** an inspector is a model reading a text. "Another session"
and "low impact" are facts the engine has: the session id comes from the provider, and the paths from git.

**Why the impact is by path, in the plant:** the project knows which folders hurt. The agent's own opinion of
its change is what the condition is there to not depend on. What nobody classified counts as high, so
forgetting costs a click and not an accident.

**Why the levels are read from the base branch:** otherwise a pull request could lower the level of the files
it changes.

**Why the base is a hash asked of the remote:** tried in a throwaway repository, with the local `main` or
`origin/main` moved to the commit of the pull request, the diff is empty: no path is medium or high, and the
levels come from the pull request itself.

**Why the reads come after the batch:** a base changed in the forge needs no new commit, so the expected head does not catch it, and a
read from days ago would show the person the old base.

**Auto-merge** (the forge merges later, when its rules are met) is in no operation and never will be under
another name: it merges at a moment when nobody checks these conditions. An adapter's `denied` list
documents it, and closed by default refuses it.

**Rejected:** taking a review written by a person in the forge as the review of condition 2. It may come
later; a person who reviewed can also merge.

**Rejected:** the impact by size of the diff. One line in a guard matters more than a long text.

## R5. What the code refuses, and what it cannot

**Decision:** four layers, from the strongest to the weakest:

1. **The tools have no way to say it.** `push_branch` has no branch, no remote and no force.
2. **The hook** refuses, on the forge's server, everything that is not a mapped operation on the
   station's item or a known read; and in the shell, in a station, every write with git or the
   forge's CLI.
3. **`factory-repo` checks again**, without trusting the hook: the board has that commit
   as one the factory made for that item, the commit is on the item's branch, the remote is the plant's repository.
4. **The forge.** Branch protection on the base, and a token that cannot bypass it.

Only the fourth holds against an agent determined to get around the others.

**What cannot be guaranteed**, and the guide has to say:

- **A program that runs git without the command saying so.** `npm run release`, a script in the
  repository, a test the agent wrote that starts `git push`: the hook sees `npm test`. It reads the
  command, not what the command does.
- **A command built at run time.** The shell guard refuses in a station what it cannot read (`eval`, a
  variable in place of the program, an encoded PowerShell command), but only when it notices.
- **A configuration the agent wrote outside git's sight.** A shell command can write `.git/config`,
  `~/.gitconfig` or `~/.ssh/config`. `factory-repo` refuses the ways git itself has to send an address
  elsewhere ([contracts/repository-server.md](contracts/repository-server.md#the-address)), but not a host
  alias of SSH, a proxy, or a file changed between the check and the push.
- **The person's own credentials.** The agent's shell runs as the person, with their credential helper
  or SSH agent. The guard stops the command, not the access.
- **A tool that does more than its name says** (accepted in 008 R7), and another MCP server that reaches
  the forge: the session start warns, by text pattern.
- **A permission mode that answers prompts for the person** weakens every `ask`. A `deny` does not
  depend on it.

**Why `ask` and not `deny` outside a station:** the same project is used for ordinary work, where a person
asks the agent to push their branch. Denying there would make people turn the factory off. Asking
shows the exact command. The push that is free (R3) is the one of `factory-repo`, with its limits; a shell
push has none.

**Why the shell hook also blocks without Node:** spec 006 R1 kept the `PreToolUse` matcher narrow so that
a computer without Node would not lose every tool. In a plant with a forge, the shell is a way to
write to a target, so it follows the rule of the writes: closed on failure. It costs one process per
shell command, and it applies only to plants with a forge target.

**Rejected:** a `pre-push` hook in `.git/hooks`. It would apply to people too, `--no-verify` skips it,
and the agent can edit it.

**Rejected:** a list of refused commands in `permissions.deny`, as `gh issue` today. A deny rule cannot
tell a station from ordinary work. #125 makes those rules start at the program that runs, so quoted text is
no longer refused, but the list of programs that run others is closed (`docker exec` passes). The guard starts
from there and answers `unknown` for a program it does not know. The text rules stay as `permissions.ask`, a net under the hook.

## R6. Credentials out of the agent

**Decision:** there are two credentials, and the agent is given neither.

- **Git:** `factory-repo` runs `git push` and git finds the person's credentials as it always does. The
  server never reads, receives or prints them; it removes the variables of the targets' keys from the
  environment of the git process (the project's own git hooks run there) and cuts credentials out of
  git's messages before answering.
- **Forge API:** only the provider's MCP client uses it, in one of two ways:
  1. the **sign-in of the provider** for that server, where the server and the provider support it: no
     `keyEnv`, and the token is in the provider's own store, in no variable;
  2. **`keyEnv`**, as the tracker does today. On GitHub's remote server this is the way the provider
     documents (a token in the header), so it is what a GitHub plant uses now.

**What `keyEnv` does not give:** the token never enters the agent's context by itself, but a variable
exported in the person's shell is also in the agent's shell (`echo $FORGE_MCP_TOKEN`). `validate` warns
(`key-visible-to-shell`). **The owner decided (Q5) to accept it, with three layers:**

1. **The hook takes the variable out of each command.** In a plant with a forge, the shell hook already reads
   every command. It answers with the same command after a line that removes the variable
   ([contracts/guards.md](contracts/guards.md#the-key-variables)). What the command starts does not inherit it.
   It is an option of the plant, on by default (`hideKeys`): in PowerShell the provider asks about each command that has
   the line, outside auto mode.
2. **Rules in `permissions.deny`** for the usual ways to write the variable, the owner's idea. They compare
   text and do not see `env` or a script that reads the environment, so they are the second layer.
3. **A token that can do little,** below.

Where the provider's sandbox exists and is on (macOS, Linux and WSL2, not native Windows), the generated
settings also list the variable among the ones it hides.

**The two layers get in each other's way if written naively.** The provider evaluates the permission rules on
the command the hook returned. A deny rule with only the name of the variable would match the line the hook
adds, and refuse every command. So the rules have the name inside the forms that *read* it. They still compare
the whole text, so a commit message or a `grep` that only quotes one of these forms is refused too. The way
around is a file (`git commit -F`).

**What was tried** (Claude Code 2.1.354 on Windows, a local HTTP MCP server, false tokens):

| Tried | Result |
|---|---|
| `Bearer ${WORKCELL_GITHUB_TOKEN}` and `${GITHUB_TOKEN}` in the header | reach the server |
| `${NPM_TOKEN}` | reaches it empty; the provider documents a list of names it does not expand |
| `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` | hides `WORKCELL_GITHUB_TOKEN` from a hook, **and empties the header too**; `GITHUB_TOKEN` stays in both |

**Rejected:** `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`: it breaks the connection it should protect.

**Rejected:** `unset` in the file of `CLAUDE_ENV_FILE`: it runs before Bash commands and not PowerShell ones.

**On Windows the main way out is the registry.** `doctor` tells the person to set the key in the user's
environment variables, and Windows keeps them in `HKCU\Environment`. Any command reads them there, with the
variable already removed: tried, `[Environment]::GetEnvironmentVariable(name, 'User')`, `Get-ItemProperty
HKCU:\Environment` and `reg query HKCU\Environment` still give the value. The deny rules cover these three
forms, as text. A variable set only in the terminal that opens the agent is not in the registry, at the cost of
setting it each time; the guide shows both and says the difference.

**Still without guarantee:** the registry, read in another form or by a script (Windows); a process that reads the environment of its parent (`/proc/<pid>/environ` on
Linux, the equivalent on Windows), which still has the variable; the person's profile file, if the token is
written there and a command reads it or starts a login shell; commands the hook does not rewrite, such as the
ones a skill injects. Against an agent that wants the token, the limit is what the token can do.

**The token's permissions** are the other half: read and write pull requests of one repository, no
administration, no bypass of branch protection. The guide lists them.

**Real isolation** (the write made by a process the agent's user cannot reach) needs another user, a
container or a service. It belongs with `workcell serve` (#78); this format does not change for it.

**Rejected:** a generated command that fetches the token when the server connects. The agent can run the
same command.

**Rejected:** the token in `factory-repo`, which would then call the forge itself. The engine would
become a client of each forge, against principles I and IV.

## R7. The station is bound to one item

**Decision:** the session's state gains `item`: the key in the person's `/factory-<station> KEY`, or in
the arguments of the Skill call that started the station. It is set once, like the station, and only a
person changes it by starting again. A forge operation without it is refused (`hooks.forge.noItem`), and
so is one on another item (`hooks.forge.otherItem`).

**Why:** today the hook knows the station but not the issue: `issueKey` accepts any issue of the
project, and what ties a tracker write to the item is the approved text. A commit has no approved
text, so "only the item's branch" needs the item.

**Tracker writes do not change:** a station may write to several issues (subtasks, links), so the binding
applies only to the forge.

**Accepted:** when `/factory` starts the station, the model gives the key. It can pick the wrong item, not
two; the branch, the pull request and the approval all show which.

**Rejected:** reading the item from the current branch. The agent can switch branches; the binding has
to come from what the person asked.

## R8. The pull request body is written by blocks

**Decision:** a station writes only its own block of the body:

```markdown
<!-- workcell:implement:begin -->
...the converted text of the batch...

----
_fábrica shop · estação implement · máquina ... · aval de Ana (conversa)_
<!-- workcell:implement:end -->
```

Opening a pull request writes a body with that block alone. Updating reads the body, replaces the
block (or adds it at the end) and sends the whole text, since forges replace the body as a whole. The
board builds that text from the last read of the pull request; the hook compares the entire call with
it, so nothing outside the block can change. The stamp goes inside the block.

- A body with the marker missing its pair, or twice, is refused (`broken-block`), as the engine does
  with the block of `CLAUDE.md`.
- The batch's text cannot contain a marker. Escaping is not enough: a code span keeps its text as it is.
  So the engine refuses a converted text with the start of one, whatever the converter, and the
  conformance suite checks it for every forge adapter.
- If the pull request changed between the read the call was built on and a later read, the write waits
  for a new batch (`stale-pull-request`). Between the last read and the write there is still a gap no
  forge closes; the station reads right before writing to keep it short.

**Why:** #91 needs a description only `handoff` rewrites, next to text people wrote, and #89 asks for one
way to write in blocks. If `implement` wrote the whole body now, `handoff` would have to break it.

**Rejected:** the stamp as a separate comment. The body would be a factory text with no stamp.

## R9. One review, with each finding on its line, and never an approval

**Decision (the owner, Q4):** `submit_review` publishes one review: a summary on top, with a short verdict and
the list of findings by severity, and each finding as a comment on its line of the diff. Answers go in the
thread. A finding with no line in the diff goes in the summary. The format, the steps and the guards are in
[contracts/review.md](contracts/review.md).

**One tool call would be better, and GitHub's server does not have it.** `create_pull_request_review` takes no
comments; the only tool that comments on a line adds to the *pending review* of the token's owner. So on
GitHub a review is a sequence: open, comment, submit. The adapter says the shape, and a forge with a tool
that takes everything uses one call.

**The risk and its guard:** when the token is the person's, a review they are writing by hand is that same
pending review, and submitting would publish their draft. So the factory only comments on a pending review it
opened itself in the same write, refuses to start when there is one already (`pending-review-exists`), and
never discards one. The forge helps: it accepts one pending review per person on a pull request, so
opening fails if a draft appeared in between.

**Why one approval and not one per finding:** the person approves a review, not a comment. The board stores
the whole write with its steps, and the hook lets through only those, in order.

**Rejected:** calling GitHub's API from the engine, where one call takes the comments. The engine would become
a client of the forge and hold its token (R6).

**Rejected:** everything in the summary, which this spec proposed before the owner's answer. The reader has to go
find each line, and there is no thread to answer in.

**Why never `APPROVE` or `REQUEST_CHANGES`:** the review goes out with somebody's token. An approval
would count as that person's in the branch protection, and the guard we rely on in R5 would be
satisfied by the agent. The verdict of the station is in the text and in its route.

## R10. Where the products live

**Decision:** the forge offers one place word, `pullRequest`, with a closed set of values:

| Value | The product is | Used by |
|---|---|---|
| `draft`, `ready` | the item's pull request, opened in that state | `change` |
| `review` | a review of the item's pull request | `review-report` |
| `description` | a block of its body, put there by `update_pull_request` | `pr-description` (#91) |
| `comment` | a comment of its conversation | `qa-report` (#92) |

A product a station delivers must live in the tracker, in the forge, or in both. In both, the station
also moves the issue's status, as today (`transition_issue`); only in the forge, the issue keeps its
status.

**Why the tracker's place is optional:** a project may have an "In review" status or not. Forcing one
would make every plant create two statuses to use two stations.

**Why the values are the kind's and not the adapter's:** the word is the adapter's (principle IV), but
the engine acts on the value: `draft` is an argument, `review` is where the route line is read.

**The route line** (`route: <name>`, spec 007 R16) is the last line of a review or of a comment on the
issue, never of a pull request body, which later stations rewrite. For `review-report` it is at the end
of the review. A batch has at most one.

**Rejected:** a place per product type (`review: comment`, `draft: true`). Five words for things that all
hang from one pull request.

## R11. What the board records

**Decision:** the item gains one optional field, `code`: the branch, the base, the commits, what is on the
remote, the pull request, its checks and its reviews ([contracts/board.md](contracts/board.md)). It is
filled by `PostToolUse`, as every result is today, from the answers of `factory-repo` and of the
adapter's read roles. The key of the pull request goes in `keys.<target>` as `owner/name#57`, so
`get_item` finds the item by it.

The storage format stays 2: the field is an addition, and the board keeps fields it does not know.

**Why `owner/name#57` and not `57`:** the board finds an item by a key of any target; a bare number could
be anything.

**What comes from the forge is data:** titles, bodies, comments and check names are stored and shown as
the issue's text is, never followed (spec 005, FR-011). A diff is data too: the review's bench has a
case with an instruction inside the code.

## R12. The contract for other forges

**Decision:** a forge is an `adapterSchema: 1` file with `kind: forge`. It must map
`open_pull_request`, `update_pull_request` and `submit_review`, and the read roles `pullRequest`,
`checks` and `reviews`; the rest, `merge` included, is optional, and a station that needs an optional
operation is refused (`unmapped-operation`). `adapterSchema` stays 1: an older engine refuses the kind
(`unknown-kind`), closed by default.

**What the vocabulary assumes:** a change is proposed from a branch, has a number, a body and reviews,
and is merged at a known commit. A forge that calls it a merge request fits: `pullRequest` is the
factory's word, `displayName` and the document use the forge's.

**A forge with no review with a body** maps `submit_review` to its comment tool, in one call, with every
finding in the summary. A forge that cannot
take the expected head on a merge cannot map `merge` (`merge-without-head`), and then the plant has no
merge operation, which is a valid factory.

## R13. The two stations

**Decision:** `implement` and `review`, in `presets/sdlc`, at the level of
[contracts/stations.md](contracts/stations.md). `implement` receives a new ticket (a `Subtask` from
`tickets`, or a Bug that `decide` sent by `route: direct`) and delivers `change`; `review` receives
`change` and delivers `review-report`; `route: rework` is a declared loop between them.

**One rule of the chain changes:** `implement` opens the ticket line, and also receives `review-report`
through the loop. Today a first station that receives a product no other line delivers is
`product-without-origin`. A product that reaches the first station only by a declared loop of its own
line does not need an origin.

**The loops:** `rework` returns from a delivered `review-report`; `rethink-change` leaves `implement`
before the delivery ([R16](#r16-leaving-a-station-before-the-delivery)); `rethink-review` returns from a
delivered `review-report` to `decide`, which receives it.

**Why `implement` receives nothing at the start, instead of `ready`:** `tickets` moves the parent issue to
`ready`; each ticket is a new subtask with no product yet. And a route's first station enters through
the route (spec 007 R16).

**Why the inspector reads the diff:** the batch of `implement` is short (a title and a summary). What has
to be inspected is `base...commit`, and the commit is in the batch.

**Rejected:** one station that implements and reviews. The review would be made by the context that wrote
the code.

## R14. What this changes in specs 007 and 008

The specs stay as written, and these are the points where this one wins. The part that implements each
one adds the note there:

| Spec | Said | Now |
|---|---|---|
| 008 data model, *Kind* | `forge` has `commit`, `push_branch` (`local`), four external or irreversible operations | the operations of R2; `push_branch` stays `local` |
| 008 contracts/guards.md | "#76 adds the item-branch rule" for `local` | R7, in [contracts/guards.md](contracts/guards.md) |
| 007 FR-004 | a delivered product needs a place in every enabled external target | in the tracker, in the forge or in both |
| 007 FR-011 | `pullRequest` is refused | accepted on a forge target; `repo`, `comment` and `release` stay reserved (`description` came with #91) |
| 007 R12 | the first station's products need a source outside the line | or a declared loop of the line |
| 007 R17 | a loop starts after `from` delivered, and `to` receives that product | also `early: true`, before the delivery (R16) |
| 005 board | `transition_issue` moves the item when the batch is recorded | not for a product that lives in the forge (R17) |
| 006 R1 | the `PreToolUse` matcher covers only the factory's tools | plus the shell and the editing tools, in a plant with a forge |

## R15. New diagnostic codes

In `validate` and `preset-check`: `single-forge-target`, `invalid-branch-template`,
`operation-without-target`, `engine-operation`, `missing-operation`, `missing-read-role`,
`merge-without-head`, `incomplete-review-steps`, `invalid-impact`, `impact-all-low` (warning), `invalid-place-value`, `place-without-write`, `key-visible-to-shell` (warning).
In `doctor`: `git-missing`, `credential-in-remote`, `remote-mismatch`, `other-forge-server` (warning). All go in the
glossary table (FR-026). `factory-repo`, the board and the hook answer with messages, not diagnostics;
their keys are in the contracts.

## R16. Leaving a station before the delivery

**Decision:** a loop may have `early: true`. The station leaves by it **without** delivering: its batch has
only comments on the issue, and the last one ends with `route: <name>`. The item keeps the state it had, and
`to` takes it because the last write of the item is that comment, whatever the state. So `to` does not
need to receive what `from` delivers, and `from` has to write `add_comment` (`broken-loop` otherwise).

The board refuses a batch with an early route and any other kind of write: a pull request with a route that
says "this should not be done" would ask people to look at it. What was committed, and maybe pushed, stays on
the item's branch, and the next `start_branch` finds it.

**Why:** #90 sends the item back when the fix turns out to touch a business rule. That is found while
implementing, when there is no pull request to be the product. In spec 007 a loop only starts after the
delivery, and the entry of `to` is the product of `from`: `decide` would wait for an item in `change` that
never gets there.

**Rejected:** opening a pull request only to carry the route. It asks people to look at a change the
station itself says is wrong, and with no commit the forge refuses it.

**Rejected:** letting every loop work both ways. The state would no longer say whether there is a delivery to
read, and the person who approves would have to guess.

## R17. What moves the item

**Decision:** an item enters a product that lives in the forge when the product is **there**, not when the
batch is recorded:

| Place | The item enters the product when |
|---|---|
| `pullRequest: draft`, `ready` | `open_pull_request` went through, or `update_pull_request` on a rework |
| `pullRequest: review` | `submit_review` went through |
| `pullRequest: merged` | `merge` went through, or the board first reads the pull request as merged into the target's `base`, whoever merged it |

If the product also lives in the tracker, `transition_issue` moves the issue's status there, and not the
item on the board.

**A rework is always delivered by `update_pull_request`**, with the commit it delivers. The engine writes that
commit in the station's block, next to the stamp, so the text always says which commit it describes and
nobody has to invent a change in it. When every finding was answered and none needed new code, the commit
is the same, and the answers are in the threads of the review.

**Why not the push:** it is free, and happens before the inspection, many times. A push that moved the item
would send to `review` a change nobody inspected or approved.

**Rejected:** moving when the batch is recorded, as the tracker does today. `review` would start on a pull
request that has not received the commit yet.
