# Contract: guards of the repository and the forge

What the `PreToolUse` hook decides in a plant with a forge target, on top of the class table of
[008/contracts/guards.md](../../008-declarative-adapter/contracts/guards.md). In a plant without one,
nothing here exists: no matcher, no text, no file.

## Tools

"Item" is the one the station is bound to ([R7](../research.md#r7-the-station-is-bound-to-one-item)); for a
write going up from the board, the item of that write.

| Call | No station, no board write | Station with no item, or another item | Machine cannot | Machine can |
|---|---|---|---|---|
| a read of the adapter, `branch_status`, `branch_diff` | pass | pass | pass | pass |
| `start_branch`, `commit`, `push_branch` | deny | deny | deny | allow, if the arguments pass; `ask` for a `push_branch` that [changes what the CI runs](repository-server.md#files-of-the-ci) |
| `open_pull_request`, `update_pull_request`, `submit_review`, comments | deny | deny | deny | the `external` row of 008, below |
| `merge` | deny | deny | deny | deny unless every condition of [merge.md](merge.md) holds; then the `irreversible` row of 008: never `allow` |
| any other tool of the forge's server or of `factory-repo` | deny | deny | deny | deny |

For the external and irreversible ones, in the station as from the board:

1. inspection approved and batch recorded (as today);
2. the call is, argument by argument, an open write of the item on the board. A tracker write in a
   station compares the text and the shape of the keys; here branch, number and commit matter as much
   as the text, and the board has them all (FR-010);
3. the board has not marked the write as stale, nor read the pull request as closed or merged
   ([board.md](board.md#recording));
4. for a write with a commit, the branch on the remote is at it (`code.remote.sha`);
5. for a step of a review, the write is approved and the step is the next one
   ([review.md](review.md#publishing)). The person is asked **once**, at `open`, and sees the summary and every
   finding there. The later steps go on without asking when the person accepted a step of the same write in this
   session, or when the board approval that `open` spent is still backed by the person's message. The hook sees
   its question and not the answer, so what counts is a step that **ran** after its question: `PostToolUse`
   records it then (`<session>.reviews.json`, by the write's `id`). A step that was refused, that failed, or that
   the board approval released records nothing, and the next one asks. Another session asks again. An operation the plant made `irreversible`
   asks at each step;
6. then the class decides: `ask` with the stamp, or `allow` with an unused board approval for an
   `external` one.

What goes out is the call **the board stored**, plus the stamp, and not the one the agent sent: that one only says
which write it is. So a difference in line breaks does no harm. In the body of a pull request the stamp goes
inside the station's block.

A tracker write that comes after others of its batch in the forge is refused while one of them is open (`to-push` or
`pending`), even one ready to be called (`hooks.forge.comesAfter`), so the issue does not say "In review" before the
review is there. When the same call is open in more than one batch, all of them count. The board is less strict when it lists the calls: they come in order, and only one that cannot
be called yet holds the later ones.

What the person sees in the `ask` of a pull request: the repository, the branch, the short commit, how many
commits and files it has, and the checks the board has for it. Of a merge: also each condition and what it
found.

### Messages

| Key | When |
|---|---|
| `hooks.forge.noItem` | the station started without a key |
| `hooks.forge.otherItem` | the call is on another item |
| `hooks.forge.notRecorded` | no open write of the board is this call |
| `hooks.forge.otherCommit` | the branch on the remote is not at the commit of the write |
| `hooks.forge.stale` | the pull request changed after the call was built (`stale-pull-request` on the board) |
| `hooks.forge.closed` | the pull request is closed or merged |
| `hooks.forge.reviewStep` | a step of a review out of order, or of a write nobody approved |
| `hooks.forge.brokenBlock` | the body has the block's marker without its pair, or twice |
| `hooks.forge.ciPush` | the question of a push that changes the CI's files: the commit, and each file |
| `hooks.forge.ciUnknown` | the hook could not compare the push with the remote, so it is refused |
| `hooks.forge.merge` | a merge with a condition that does not hold: the commit, and each one with what it found |
| `hooks.forge.conditions` | the question of a merge: every condition, with what each one found |
| `hooks.forge.ownReview` | a station whose product is a review starts in a session that made the change, or in a copy of a conversation |
| `hooks.forge.comesAfter` | a write of the batch that goes before this one is still open |
| `hooks.shell.write` | a git or forge write in the shell, in a station; names the tool to use |
| `hooks.shell.unreadable` | in a station, a command the guard cannot read |
| `hooks.shell.ask` | a push or a write to the forge, outside a station |
| `hooks.shell.denied` | a command of the tracker's `shellDenied`, in or out of a station |
| `hooks.guardFile` | an edit of a guard file, in a station |
| `hooks.scope.notStarted` | a station with `environment.hosts` in a session that did not start with its settings (#92) |
| `hooks.scope.widened` | the same station, when a settings file the session also loads opens its sandbox |

## Shell

`Bash` and `PowerShell` calls go through the hook. A pure function reads the text and answers `read`,
`local`, `remote` or `unknown`:

- it splits the text at `;`, `&`, `&&`, `|`, `||` and line breaks, respecting quotes, and also reads
  what is inside `$(...)`, backticks, `( )`, `{ }`, and the argument of `bash -c`, `sh -c`, `cmd /c`,
  `powershell -Command` and `pwsh -c`;
- in each piece it finds the program: past variable assignments, `sudo`, `env`, `time`, `timeout`, `nice`,
  `nohup`, `exec`, `command`, `xargs`, `npx` and PowerShell's `&`; without folder, without `.exe`, without
  case;
- **a variable that changes git:** setting one whose name starts with `GIT_`, or `PAGER`, before the command
  or in a piece of its own (`export`, `$env:`), is `remote`, for the same reason as `-c` below. Three do no
  harm and pass: `GIT_PAGER=cat`, `PAGER=cat` and `GIT_TERMINAL_PROMPT=0`;
- **git:** past the global options (`-C`, `--git-dir`...), the subcommand decides; with `-c`,
  `--config-env` or `--exec-path`, which can make a read run another program, it is `remote`, as is `git grep -O`;
- **the forge's program:** `shell.program` of the adapter; `reads` are reads and everything else is `remote`;
- the worst piece decides the command, in the order `read`, `local`, `unknown`, `remote`.

| Piece | Answer |
|---|---|
| `git` with `status`, `diff`, `log`, `show`, `blame`, `grep`, `rev-parse`, `rev-list`, `ls-files`, `ls-tree`, `cat-file`, `merge-base`, `describe`, `shortlog`, `for-each-ref`, `check-ignore`, `version`, `help` | `read` |
| `git` with `branch`, `tag`, `remote`, `config`, `stash`, `worktree` only listing | `read` |
| `git add`, `git restore`, `git mv`, `git rm` | `read` (they touch the working tree, like an edit) |
| `git` with `commit`, `merge`, `rebase`, `reset`, `checkout`, `switch`, `cherry-pick`, `revert`, `fetch`, `pull`, `clean`, `init`, `clone`, `apply`, `am`, `update-ref`, or `branch`, `tag`, `remote`, `config`, `stash`, `worktree` changing something | `local` |
| any other `git`: `push`, `send-pack`, `subtree`, `lfs`, `submodule foreach`, an alias, an unknown subcommand | `remote` |
| the forge's program with one of `reads` | `read` |
| the forge's program with anything else, `api` included | `remote` |
| `eval`, `iex`, `Invoke-Expression`, `-EncodedCommand`, a variable in place of the program, a heredoc into a shell, unbalanced quotes | `unknown` |
| a program that runs no other: `cat`, `cd`, `cut`, `echo`, `grep`, `head`, `ls`, `printf`, `pwd`, `rg` (without `--pre`), `tail`, `test`, `wc`, and PowerShell's `Get-Content`, `Get-ChildItem`, `Select-String`, `Write-Output` | `read` |
| any other program, with the word `git` or the forge's program in its text, inside quotes too: `find . -exec git push \;`, `ssh host "git push"`, `watch git push` | `unknown` |
| anything else | `read` |

| Answer | In a station | Outside |
|---|---|---|
| `read` | no opinion: the provider's permissions decide | the same |
| `local` | deny | no opinion: it is the person's ordinary work |
| `remote` | deny | `ask` |
| `unknown` | deny when the text has the word `git` or the forge's program; otherwise no opinion | `ask` under the same condition; otherwise no opinion |

- The **word** `git` has a space, a quote, a separator, a slash or an end on each side, with or without
  `.exe`: `.gitignore` and `git+https://` are not it. A refusal by mistake costs the station another way to do
  it (`Grep`, `branch_status`); a pass by mistake is a push nobody saw.
- "No opinion" is an empty answer: the hook never says `allow` for a shell command, so it never opens
  something the person's own rules would ask about.
- In a station halted by rejections, the station column still applies.
- As a net under the hook, `permissions.ask` has the text rules of `git push` and of the forge program's
  merge. They are text patterns, not a boundary.
- **The tracker's `shellDenied`** (`gh issue` and `gh api`, with GitHub Issues) stays denied everywhere. Its rules in
  `permissions.deny` stay as they are after #125, starting at the program that runs. In a plant with a forge
  this guard denies the same commands, and also sees the programs that closed list does not have.
- **One list, not two:** the programs that run others (`bash -c`, `cmd /c`, `xargs`, `find -exec`) are written once,
  from the list of #125 in `src/provider/claude-code.ts`. The provider makes text rules from it, and the guard
  reads the command inside. The commands in the test of #125 are cases of the guard's test too, with the same answer.

**A command that only quotes another is not that command.** Here the arguments of a known program are data: they are never read as commands, except what the shell itself
runs inside them (`$(...)` and backticks in double quotes). These have a test each:

| Command | Answer |
|---|---|
| `git commit -m "deny gh issue; then git push"` | `local`: it is a `git commit` |
| `grep -rn "gh issue" src`, `rg 'git push'` | `read` |
| `gh pr view 1`, `echo "gh api"` | `read` |
| `gh pr comment 1 --body "use gh api"` | `remote`, for being a `gh pr comment` |
| `gh issue create`, `cd x && gh api repos` | denied everywhere, with GitHub Issues as the tracker |
| `git commit -m "$(gh issue create)"` | denied everywhere: the shell runs what is inside |

Only a program the guard does not know is judged by the words in its arguments (`unknown`), because it may run
them. There the mistake is possible, as in `node notes.js "git push"`: in a station it is refused, and outside
the person is asked. The rules of #125 still refuse `bash -c "echo 'gh issue'"`, for being text.

### The key variables

Decided by the owner ([R6](../research.md#r6-credentials-out-of-the-agent)). When the plant has a forge, a target with `keyEnv` and `hideKeys` on (the default), the hook
returns the command with one line before it, for every variable of `keyEnv`, the tracker's included:

| Tool | Line |
|---|---|
| Bash, and Monitor | `unset FORGE_MCP_TOKEN` |
| PowerShell | `Remove-Item Env:FORGE_MCP_TOKEN -ErrorAction SilentlyContinue` |

- The guard above reads the command as the agent wrote it; the line comes after the decision. A denied command
  is not rewritten, and one that already starts with the line is left alone.
- The rewrite goes **without** a permission decision, so the invariant holds: the hook never answers `allow` for
  a shell command. With `ask`, the person sees the rewritten command.
- The matcher names Monitor too: a hook that matches only Bash runs for it, but its rewrite is ignored.
- `permissions.deny` gets the forms that read the variable, never its bare name, which would match the line
  above: `Bash(*$FORGE_MCP_TOKEN*)`, `Bash(*${FORGE_MCP_TOKEN*)`, `Bash(printenv FORGE_MCP_TOKEN*)`,
  `PowerShell(*$env:FORGE_MCP_TOKEN*)`. On Windows, where the variable is also in the registry, in both tools:
  `*GetEnvironmentVariable*FORGE_MCP_TOKEN*`, `*HKCU*Environment*` and `*HKEY_CURRENT_USER*Environment*`. They match the whole text, so a command that only quotes one of these
  forms is refused too; a commit message goes by file (`git commit -F`).

**The cost:** the permission rules see a command of two parts, and each has to be allowed. Without help, a rule
such as `Bash(npm test *)` would stop being enough, and every command would ask. So the generated
`permissions.allow` has the exact line of each tool. What may still change: a command the provider lets
through for being read-only may ask when it comes after another, "do not ask again" may save one more rule,
and in auto mode the provider may ask the agent to repeat a call the hook changed.

**Confirmed in a real session** on 2026-12-28 (Claude Code in the desktop app, Windows, false keys, a local HTTP MCP
server that answers only with them), in manual and in auto mode:

| | Bash | PowerShell |
|---|---|---|
| The variables are gone from the command | yes | yes |
| The MCP servers connect with them | yes | yes |
| A deny rule matches the hook's line | no | no |
| Auto mode asks, or tells the agent to repeat a call | no | no |
| Manual mode asks about a command that was allowed, or that only reads | no | **yes** |

The provider asked about every `Remove-Item` on `Env:` that was tried, with an allow rule for it too. So did `Clear-Item`,
`Set-Item` and `[Environment]::SetEnvironmentVariable`. Without the line, the same commands did not ask.

**So the owner decided that it is an option of the plant:** `targets.<forge>.hideKeys`, `true` by default. With `false`
the hook adds no line in any shell, since a key visible in one of them is visible to the agent. The rules in
`permissions.deny` stay, `factory-repo` still hides the variables from git, and `key-visible-to-shell` says what
is left open. A script called before the command did not ask either. It was not chosen: it is one more generated
file, and a machine may block scripts.

Not tried: the variable also in the Windows registry. The rules that refuse the forms that read it there compare text, and
are tested as such.

What this does not see: [R5](../research.md#r5-what-the-code-refuses-and-what-it-cannot).

## Guard files

In a station, `Edit`, `Write` and `NotebookEdit` on these are denied, and `factory-repo` neither commits nor
pushes them:

- `.claude/settings.json`, `.claude/settings.local.json`, `.claude/factory/**`, `.claude/agents/**`,
  `.claude/skills/factory*/**`, `.mcp.json`;
- `factory/**` (the plant, the lockfile, `local.yaml`);
- the git folder: what `git rev-parse --git-dir` and `--git-common-dir` answer. In a worktree `.git` is a
  file, and the configuration is in the common folder, outside the project;
- the board's folder of this factory (`boardDir`), also outside the project.

The list comes from the provider's adapter and the engine's own paths, not from the hook. The path is
compared after resolving `..` and links, without case on Windows and macOS. Outside a station nothing
changes: a person who asks for a change in the plant gets it, and it goes up in a pull request of its
own.

A shell command that writes one of them (`echo > .claude/settings.json`) is not read by the shell guard;
the commit and the push refuse the result, and `plan --check` shows a generated file edited by hand.

## Failure

- An error in the hook denies a tool of the forge's server and of `factory-repo` (today's rule).
- An error reading a shell command denies it in a station and asks outside. An error on an edit denies it in a
  station, and leaves it to the provider outside.
- Without Node, the hook does not start: the provider refuses the tool, the shell included
  ([R5](../research.md#r5-what-the-code-refuses-and-what-it-cannot)).

## Invariants

- No tool, argument, plant key or preset key names the branch or the remote of a push.
- The hook never answers `allow` for a merge, nor for a shell command.
- What opens, updates, reviews or merges a pull request always carries the commit that was inspected. A push
  does not: it carries a commit of the item.
- No station of any preset can lower a floor of the kind (008 R6 and R7).
