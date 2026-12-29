# Contract: `factory-repo`, the engine's MCP server for git

`.claude/factory/repo.mjs`, generated only in a plant with an enabled forge target, started over stdio as
`node .claude/factory/repo.mjs serve` ([R2](../research.md#r2-git-is-the-engines-the-forge-is-the-adapters)). It reads
`manifest.json` and the board, and runs `git`. It has no client of any forge and no other command.

## Tools

| Tool | Class | Arguments | Answer |
|---|---|---|---|
| `branch_status` | read (fetches the base and the item's branch) | `issue` | `{ branch, base, baseCommit, checkedOut, tip, ahead, remote, clean }`: `baseCommit` is the base's commit on the remote now ([The base](#the-base)); `tip` and `remote` are null when the branch is not there |
| `branch_diff` | read (fetches the same) | `issue`, `commit`, `path?`, `from?` | `{ branch, baseCommit, commit, files, diff, next }` ([below](#branch_diff)) |
| `start_branch` | `local` | `issue` | `{ branch, base, baseCommit, resumed }` |
| `commit` | `local` | `issue`, `station`, `message`, `paths` | `{ branch, commit, subject, added, suspects }` |
| `push_branch` | `local` | `issue`, `commit` | `{ branch, commit, previous }` |
| `merge_check` | read (fetches the same) | `issue`, `commit` | `{ commit, baseCommit, ready, conditions, paths }`: each condition of [merge.md](merge.md) with `holds` and `found`, and the paths by level; `baseCommit` and `paths` are null when not known |

Argument rules in the manifest: `issue` is `stationItem` (the item of the station), `commit` is `itemCommit` (a
full hash the board has in the item's `code.commits`), `station` is `activeStation` (the station of the session),
`message` and `paths` are `free`. `stationItem`, `itemCommit` and `activeStation` are the engine's, not available
to adapters. `station` is an argument because the server does not know the session, and the trailers need it; the
server also refuses a station whose machine does not have `commit`. An argument outside this table is refused by the hook
(`hooks.arg.unexpected`), so there is nowhere to write a branch, a remote or a flag.

### `branch_diff`

The diff of `baseCommit...commit`, for the inspector of `implement`: it has no shell, and the pull request, whose
diff the forge gives, only exists after the inspection. Added in part 8.

- `commit` is a full hash in the history of the item's branch, here or on the remote (`repo.notInBranch`).
- `files` has every file of the change, with its state, also when `path` asks for one: what was left out shows.
- An answer has at most 40,000 characters, cut at the end of a line. `next` says where to go on (`from`), and is null
  in the last piece.
- The options of git are the ones the board uses to place the findings of a review.

### `start_branch`

1. The working tree is clean (a new file counts), or the item's branch is already checked out: then, with changes in
   the files, nothing moves.
2. Fetches `base` and the item's branch.
3. The branch exists on the remote or here: checks it out and advances it, fast-forward only. Otherwise
   creates it from the remote's `base`.

It never stashes, resets, rebases or deletes.

### `commit`

1. The item's branch is checked out.
2. Takes `paths`: files or folders of the repository, relative, with no `..` and no pathspec
   magic (git runs with `--literal-pathspecs`). An empty list is refused; "everything" is not an option.
3. Refuses the [guard files](guards.md#guard-files) in them.
4. Commits **only** `paths` (`git commit --only`), with the message and the trailers below. What the shell
   had staged before stays staged and out of the commit. The project's own git hooks run; the server never
   passes `--no-verify`. The author is the person's git identity.
5. Looks at the commit made, since a hook of the project may have staged more. With a guard file or
   [a secret](#secrets) in it, the commit is undone, the changes stay in the working tree, and the call is refused. Other files a hook added
   stay, and the answer lists them in `added`, so the station and the inspector see them.

```text
fix: accept a pasted email with spaces around it

Factory-Item: SHOP-12
Factory-Station: implement
Factory-Machine: implement@1.0.0
```

A message that already has a line starting with `Factory-` is refused.

### `push_branch`

Free: no inspection, approval or stamp ([R3](../research.md#r3-the-class-of-each-operation)), except for
[the files of the CI](#files-of-the-ci). Its limits are
checked here even though the hook has checked them, because this process is the last one before the
network:

1. the board has this `commit` as one the factory made for the item;
2. `commit` is a full hash, of a commit on the item's branch, and descends from what the remote's branch
   has;
3. every commit to send, that is, the ones the remote's branch (or the base, on the first push) does not
   have, has the trailers of this item;
4. none of those commits changes a guard file or has [a secret](#secrets), each commit by itself: one removed
   in a later commit is still sent;
5. `origin`'s push addresses, as git resolves them, are one address, of the target's `repository`, with no
   credentials in it;
6. the board does not have the pull request as closed or merged.

Then `git push <address> <commit>:refs/heads/<branch>`, with the address computed in 5, no force, no tags,
and submodules not pushed. A commit the remote's branch already points at is a success that sends nothing.
A push never moves the item ([R17](../research.md#r17-what-moves-the-item)).

#### The address

Git rewrites the address of a push **again**, even one given on the command line, and reads it first as the
name of a remote. So a resolved address that matches the repository can still go elsewhere. After
resolving it, the server reads git's effective configuration (every scope, included files too) and
refuses (`repo.addressRewritten`) when:

- the value of any `url.<other>.insteadOf` or `url.<other>.pushInsteadOf` is a prefix of the address; or
- there is a remote whose name is the address.

A common rule such as `url.git@github.com:.insteadOf https://github.com/` passes: it was applied when the
address was resolved, and nothing rewrites the result. The same check runs before each fetch.

**Rejected:** cancelling the rules with `-c url.<address>.pushInsteadOf=<address>` on the command. Between two
rules of the same length git keeps the one it read first, which is the file's, so the push still goes
elsewhere.

Check 3 makes a commit made in the shell, outside `commit`, stop at the push: it is not on the record of
the item. A person who commits by hand on the branch (a fix during the review) pushes it by hand, and
the next `start_branch` takes it up, since what the remote already has is not checked again.

### Files of the CI

**Decided by the owner (Q8):** a push that changes what the CI runs asks a person. The hook answers `ask` in place of
`allow`, and the question shows the commit and the files.

- **Who says which files:** the forge's adapter, in `ci` ([forge-adapter.md](forge-adapter.md#what-is-new)), with the
  same patterns as `impact`. On GitHub, `.github/workflows/**` and `.github/actions/**`.
- **Compared with what:** the commit the item's branch has **on the remote** at that moment. On the first push,
  where the branch leaves [the base's commit on the remote](#the-base). Both are hashes asked of the checked
  address, never local refs. So the question comes once for each change, and not again on every later push.
- The paths come from git, with the arguments of [merge.md](merge.md#impact): a file moved or deleted counts.
- If the remote does not answer, the hook denies: it cannot tell, and the push would fail too.
- The accepted push is of that commit. Another commit is another call, asked again if it changes the files again.
- It is not an approval of the board, gets no stamp and stays `local`. Only the hook asks: `factory-repo` cannot
  know what the person answered.

**What it does not cover:** a script of the project that the CI calls (`npm test`, `package.json`). The agent can
change it and push freely, and the CI runs it. What limits that is the forge: which secrets it gives to a branch,
and the approval of environments.

**With no person in the session** there is nobody to ask. That case belongs to spec 010 (#78, its own Q8), not
decided here.

### Secrets

The push comes before the inspection, so a secret in a commit is public (or in the CI's hands) before anybody
reads the diff. `commit` and `push_branch` read the added lines and the message of each commit, and refuse
(`repo.secret`):

- the known formats of keys and tokens, the ones `looksLikeSecret` has today (`src/config/secrets.ts`), plus the
  header of a private key (`-----BEGIN ... PRIVATE KEY-----`). After `sk-` and `github_pat_`, which also start
  ordinary names (`.sk-folding-cube`), the body has to look generated: 20 characters or more, 12 of them letters
  and digits in a row, in a run that has a digit. The rule of the configuration does not ask for this;
- the value of any key variable of the plant that this server has.

The refusal gives the file and the line, never the value.

**The general rule of `looksLikeSecret`** (long, mixed letters and digits) does not refuse. `commit` lists
what it finds in `suspects`, file and line, so the station looks before the push. Tried on the 105 commits of
this repository's `main`: the general rule marks 6, most lines in lockfiles; the known formats mark 2, the
check itself and its test.

**When it is wrong** (a false token in a test), the station stops and says so, and a person makes the
commit and pushes it by hand. There is no argument to skip the check.

**What it does not see:** a password that looks like a word, a secret in a format not listed, a binary file. A
secret that did get out has to be revoked: taking it off the branch is not enough.

### The base

Every comparison with the base (`branch_status`, the diff of a review, the merge) uses a **commit**, never the
name of a branch. The engine asks the checked address for `refs/heads/<base>` at that moment, fetches the
commit without moving any ref, and works with its hash. The local `main` and `origin/main` are refs that a
command can move: with one of them on the pull request's commit, the diff comes out empty.

It is read with `--no-replace-objects` and `--ignore-submodules=none`, since `git replace` and
`diff.ignoreSubmodules` also hide paths. If the remote does not answer, the base is not known, and nothing is
compared with an older one.

## Running git

- By argument list, never through a shell; `--` before every path.
- On Windows, by the full path of the first `git.exe` in `PATH`, skipping empty and relative entries and the
  folders of the project: a bare name is looked for in the current folder first, so a `git.exe` in the project
  would run. With none, the call fails (`repo.git`). The environment does not change for this, since git and
  the project's git hooks inherit it.
- With the environment of the server **minus** the key variables of every target, and with
  `GIT_TERMINAL_PROMPT=0`: a missing credential is an error, not a question nobody sees.
- With a time limit per command, which stops git and every process it started. The calls to one server run one at a time; between two sessions, git's own lock
  refuses the second one.
- With no question from a credential helper either (`GCM_INTERACTIVE=never`), and without the variables that
  point git at another repository (`GIT_DIR` and the like).
- The names of the key variables come from the manifest (`targets.<forge>.keyVariables`), which has no value.
- Git's messages go to the answer after removing `user:password@` from any address and any value of a
  key variable.

## Refusals

Messages in the factory's language, as an MCP error; each has a key, tested by key.

| Key | When |
|---|---|
| `repo.notConfigured` | the manifest has no complete forge target |
| `repo.noKey` | the item has no key in the tracker, or is not on the board |
| `repo.unknownStation` | `commit` for a station that does not have it |
| `repo.badBranch` | the item's branch is the base, or not a valid name |
| `repo.emptyMessage` | the commit message is empty |
| `repo.hookMoved` | a git hook of the project changed the branch during `commit`; nothing is undone |
| `repo.dirtyTree` | the working tree has changes and another branch is checked out |
| `repo.branchDiverged` | the local and the remote branch do not fast-forward |
| `repo.branchTaken` | the branch belongs to another item on the board |
| `repo.notOnBranch` | `commit` with another branch checked out |
| `repo.invalidPath` | a path outside the repository, absolute, or an empty list |
| `repo.guardFile` | a guard file in `paths`, in the commit made, or in the pushed range |
| `repo.secret` | a known format of secret, or the value of a key variable, in a commit made or to be pushed; file and line, not the value |
| `repo.baseUnknown` | the remote did not give the commit of the base |
| `repo.reservedTrailer` | the message brings a `Factory-` trailer |
| `repo.nothingToCommit` | the paths have no change |
| `repo.notRecorded` | the board does not have the commit as one of the item |
| `repo.notInBranch` | the commit is not on the item's branch |
| `repo.foreignCommit` | a commit to push has no trailer of this item, or a git hook of the project took it out of the commit made |
| `repo.remoteMismatch` | an address of `origin` is not the repository, or there is more than one |
| `repo.addressRewritten` | git would rewrite the resolved address, or read it as another remote's name |
| `repo.credentialInRemote` | an address carries credentials; the message does not repeat it |
| `repo.pullRequestClosed` | the pull request was closed or merged |
| `repo.git` | git failed; its message, cleaned |

## Generated around it

- `.mcp.json`: `factory-repo`, like `factory-board`; `enabledMcpjsonServers` gains it.
- `permissions.allow`: `branch_status`, `branch_diff`, `merge_check`. The `local` ones are decided by the hook.
- `permissions.deny`: a shell command that names `repo.mjs`, as `board.mjs` has today for its commands.
- `plan --check` and the lockfile treat the bundle like the other two.
