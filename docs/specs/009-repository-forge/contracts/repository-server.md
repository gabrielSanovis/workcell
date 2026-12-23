# Contract: `factory-repo`, the engine's MCP server for git

`.claude/factory/repo.mjs`, generated only in a plant with an enabled forge target, started over stdio as
`node .claude/factory/repo.mjs serve` ([R2](../research.md#r2-git-is-the-engines-the-forge-is-the-adapters)). It reads
`manifest.json` and the board, and runs `git`. It has no client of any forge and no other command.

## Tools

| Tool | Class | Arguments | Answer |
|---|---|---|---|
| `branch_status` | read (fetches the base and the item's branch) | `issue` | branch, base, tip, commits ahead of the base, what the remote has, whether the tree is clean |
| `start_branch` | `local` | `issue` | `{ branch, base, baseCommit, resumed }` |
| `commit` | `local` | `issue`, `message`, `paths` | `{ branch, commit, subject, added }` |
| `push_branch` | `local` | `issue`, `commit` | `{ branch, commit, previous }` |
| `merge_check` (part 9) | read | `issue`, `commit` | each condition of [merge.md](merge.md), whether it holds, and the paths by level |

Argument rules in the manifest: `issue` is `stationItem` (the item of the station), `commit` is `itemCommit` (a
full hash the board has in the item's `code.commits`), `message` and `paths` are `free`. `stationItem` and
`itemCommit` are the engine's, not available to adapters. An argument outside this table is refused by the hook
(`hooks.arg.unexpected`), so there is nowhere to write a branch, a remote or a flag.

### `start_branch`

1. The working tree is clean, or the item's branch is already checked out (then it does nothing).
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
5. Looks at the commit made, since a hook of the project may have staged more. With a guard file in it, the
   commit is undone, the changes stay in the working tree, and the call is refused. Other files a hook added
   stay, and the answer lists them in `added`, so the station and the inspector see them.

```text
fix: accept a pasted email with spaces around it

Factory-Item: SHOP-12
Factory-Station: implement
Factory-Machine: implement@1.0.0
```

A message that already has a line starting with `Factory-` is refused.

### `push_branch`

Free: no inspection, approval or stamp ([R3](../research.md#r3-the-class-of-each-operation)). Its limits are
checked here even though the hook has checked them, because this process is the last one before the
network:

1. the board has this `commit` as one the factory made for the item;
2. `commit` is a full hash, of a commit on the item's branch, and descends from what the remote's branch
   has;
3. every commit to send, that is, the ones the remote's branch (or the base, on the first push) does not
   have, has the trailers of this item;
4. none of those commits changes a guard file;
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

## Running git

- By argument list, never through a shell; `--` before every path.
- With the environment of the server **minus** the key variables of every target, and with
  `GIT_TERMINAL_PROMPT=0`: a missing credential is an error, not a question nobody sees.
- With a time limit per command; one at a time per repository.
- Git's messages go to the answer after removing `user:password@` from any address and any value of a
  key variable.

## Refusals

Messages in the factory's language, as an MCP error; each has a key, tested by key.

| Key | When |
|---|---|
| `repo.noKey` | the item has no key in the tracker |
| `repo.dirtyTree` | the working tree has changes and another branch is checked out |
| `repo.branchDiverged` | the local and the remote branch do not fast-forward |
| `repo.branchTaken` | the branch belongs to another item on the board |
| `repo.notOnBranch` | `commit` with another branch checked out |
| `repo.invalidPath` | a path outside the repository, absolute, or an empty list |
| `repo.guardFile` | a guard file in `paths`, in the commit made, or in the pushed range |
| `repo.reservedTrailer` | the message brings a `Factory-` trailer |
| `repo.nothingToCommit` | the paths have no change |
| `repo.notRecorded` | the board does not have the commit as one of the item |
| `repo.notInBranch` | the commit is not on the item's branch |
| `repo.foreignCommit` | a commit to push has no trailer of this item |
| `repo.remoteMismatch` | an address of `origin` is not the repository, or there is more than one |
| `repo.addressRewritten` | git would rewrite the resolved address, or read it as another remote's name |
| `repo.credentialInRemote` | an address carries credentials; the message does not repeat it |
| `repo.pullRequestClosed` | the pull request was closed or merged |
| `repo.git` | git failed; its message, cleaned |

## Generated around it

- `.mcp.json`: `factory-repo`, like `factory-board`; `enabledMcpjsonServers` gains it.
- `permissions.allow`: `branch_status`, `merge_check`. The `local` ones are decided by the hook.
- `permissions.deny`: a shell command that names `repo.mjs`, as `board.mjs` has today for its commands.
- `plan --check` and the lockfile treat the bundle like the other two.
