# Contract: the forge target in the plant

Only what changes from [007/contracts/configuration.md](../../007-plant-products/contracts/configuration.md).
`schemaVersion` stays 4.

## `factory/factory.yaml`

```yaml
targets:
  local: {}
  jira:                              # the tracker: exactly one, unchanged
    mcpServer: mcp-atlassian
    mcpUrl: "https://mcp.example.com/jira-mcp/mcp"
    keyEnv: TRACKER_MCP_KEY
    project: SHOP
  code:                              # the forge: at most one
    type: github-forge               # an adapter of kind `forge`, built-in or from the preset
    mcpServer: github-code
    mcpUrl: "https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral&tools=add_issue_comment"
    keyEnv: FORGE_MCP_TOKEN          # optional; warning key-visible-to-shell
    hideKeys: true                   # optional; this is the default
    repository: acme/shop
    base: main                       # required: there is no default for the branch to protect
    branch: "factory/{key}"          # optional; this is the default
    approval: ask
    impact:                          # optional: what the factory may merge (merge.md)
      low: ["docs/**"]
      medium: ["src/i18n/**"]

origins:
  jira: { target: jira, trigger: manual }     # always the tracker

products:
  ready:
    lives: { jira: { status: "Ready for dev" } }
  change:
    lives:
      code: { pullRequest: draft }            # the forge alone is enough
  review-report:
    lives:
      code: { pullRequest: review }
      jira: { status: "In review" }           # optional: also moves the issue
```

With GitHub Issues as the tracker, the plant has two blocks and two servers: `github` (`type: github`,
`/mcp/x/issues`) and `code` (`type: github-forge`, `/mcp/x/pull_requests`). Both may name the same
`repository` and the same `keyEnv`.

## Rules

- **`base`:** the branch pull requests target. The factory never writes to it.
- **`branch`:** a fixed prefix ending in `/`, then text with exactly one `{key}`. The key goes in lower case
  with everything outside `[a-z0-9-]` as `-`: `SHOP-12` → `factory/shop-12`. The board refuses to give
  one branch to two items.
- **`repository`:** compared, case ignored, with what the adapter's `remotes` patterns extract from the
  address of the git remote.
- **The git remote** is `origin`. Its fetch and push addresses, after git's own rewriting
  (`insteadOf`, `pushInsteadOf`, `pushurl`), must each be one address of `repository`, and one git does
  not send elsewhere ([repository-server.md](repository-server.md#the-address)). `validate` does
  not look at the clone; `doctor` and `factory-repo` do.
- **`impact`:** [merge.md](merge.md#impact). A path in no level is `high`.
- **`keyEnv`:** a name of the factory's own, such as `WORKCELL_GITHUB_TOKEN`. The provider sends some well-known
  names empty in the header (`NPM_TOKEN`), and other tools of the shell use the others (`GITHUB_TOKEN`).
- **`hideKeys`:** whether the hook takes the key variables of every target out of each shell command. In PowerShell, outside auto
  mode, it makes the provider ask about each command ([guards.md](guards.md#the-key-variables)); `false` avoids it and leaves
  the keys visible to any program the agent runs.
- **`products.<p>.lives.<forge>`:** `{ pullRequest: draft | ready | description | review | comment | merged }`, without `byType`.
- **Not in this version** (`unknown-field`): `targets.<forge>.remote`, `forks`, `mergeMethod`.

## Codes

| Code | When |
|---|---|
| `single-external-target` (today's) | not exactly one enabled target of kind `tracker` |
| `single-forge-target` | more than one enabled target of kind `forge` |
| `single-origin` (today's) | an origin on a forge target |
| `invalid-branch-template` | `branch` has no prefix, not exactly one `{key}`, or gives an invalid branch or the base |
| `operation-without-target` | a station writes, or a machine can do, an operation of a kind with no enabled target |
| `unsupported-place` (today's) | a word other than `pullRequest` on a forge target, or `pullRequest` on a tracker |
| `invalid-place-value` | a `pullRequest` value outside the set |
| `invalid-impact` | a level other than `low`, `medium` and `high`, or an invalid pattern |
| `impact-all-low` (warning) | a `low` pattern matches everything |
| `place-without-write` | the product lives in the pull request, and the station that delivers it does not write the operation that puts it there |
| `production-scope`, `scope-too-wide`, `missing-hosts` | `stations.<id>.environment` ([stations.md](stations.md#the-environment)): production, a host that is not an exact name, and another computer without its hosts |
| `unmapped-product` (today's) | a delivered product with no place in the tracker nor in the forge |
| `key-visible-to-shell` (warning) | a forge target with `keyEnv` |

`workcell doctor`, in a project with a forge target:

| Code | When |
|---|---|
| `git-missing` | `git` does not start |
| `remote-mismatch` | an address of `origin` is not the target's `repository`, or git would send it elsewhere |
| `credential-in-remote` | an address of `origin` carries a user with a password, or a token |
| `other-forge-server` (warning) | another MCP server of the session reaches the forge; the factory's own servers do not count |

`doctor` also reminds the person, with no code, of what it cannot check: the protection of `base` and the
permissions of the token.
