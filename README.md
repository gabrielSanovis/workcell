# workcell

English | [Português](README.pt-BR.md)

Factory as Code for AI coding agents: a deterministic, lockfile-backed software factory that
takes tracker issues through agent stations, with inspection and human approval before every write.
Supports Claude Code and Jira today.

```mermaid
flowchart TB
  J[(Jira)] -->|issue| S
  subgraph S [Station]
    direction LR
    M["Machine<br/>skill + model"] --> L[Batch] --> I{{Inspector}}
    I -->|REJECTED| M
  end
  S -->|APPROVED| G
  subgraph G [Nothing is written without a person]
    direction LR
    B[(Local board)] --> A{{"Human approval<br/>chat or board"}}
  end
  G -->|stamped write| K[(Jira)]
  style A stroke-width:4px
```

An issue goes through one station at a time, in the order its type defines. In the
[example preset](presets/example/), a Story goes `refine` → `spec` → `tickets`, an Epic goes
`map` → `spec` → `tickets`, and a Bug goes
`diagnose` → `decide`.

Each project describes its factory in `factory/factory.yaml`: the preset (stations, routes,
machines, and inspections), the tracker, and the limits. `workcell` reads that configuration and
deterministically generates, with a lockfile, everything the coding agent needs: entry skills,
inspector agents, hooks, permissions, the local board MCP server, and the tracker documentation
for the agents. Generated files are committed to the repository; people who only use the factory
open the project and already have everything ready.

> Documentation is available in English and Portuguese. CLI, hook, and board messages follow
> the factory's `locale` (`en` or `pt-BR`).

## Why

- **Deterministic:** the same configuration always generates the same files, and a lockfile proves it in CI.
- **Inspected:** an inspector agent checks every batch before it can be written.
- **Approved by a person:** nothing is written to the tracker without human approval.

## How it works

| In the factory | What it is |
|---|---|
| **Station** | an SDLC stage in a route (for example: discovery, spec, breakdown, implementation, review, or diagnosis): what it accepts, what it produces, allowed writes, and inspection |
| **Machine** | what runs the station: the skill, model and effort, operator, and permissions |
| **Route** | the sequence of stations per issue type (for example, Feature: `discovery` → `spec` → `implement` → `review`, or Bug: `diagnose` → `fix` → `verify`) |
| **Inspection** | an inspector subagent checks the machine's output before any write |
| **Batch** | everything the station wants to write, inside a restricted-HTML envelope, converted by code for each target |
| **Approval** | nothing goes to the tracker without a person seeing the batch and confirming, in chat or from the board |
| **Stamp** | every write carries the factory's mark: station, machine, and who approved it |
| **Local board** | the state of each item and write, outside the repository; the factory keeps working when Jira is down, and syncing can be done manually |

The local board opens inside the chat. Here, `DEMO-24` has a spec waiting for approval, and the other
items are already in Jira or have not been worked on yet:

![Local board with five items in the columns At the source, Refined, Mapped, Specified, and Ready for dev; DEMO-24 is marked "to push"](docs/img/board.png)

Opening the item shows the exact text that will be written and the button to approve it:

![Detail of DEMO-24 with the converted spec and the buttons "Approve for Jira" and "Push to Jira"](docs/img/board-approval.png)

Issue text is treated as data, never as instructions: the bench cases include prompt injection
attempts.

## Supported today

`workcell` talks to the coding agent provider and the issue tracker through adapters, so stations,
routes, batches, and the local board stay independent from any single vendor:

- **Coding agent provider:** [Claude Code](https://claude.com/claude-code) (generated `.claude/`
  skills, inspector agents, permissions, and hooks in Node). Claude Code 2.1.295 or newer: from it
  on, a write is refused when the factory hook cannot start (Node missing, for example);
  `workcell doctor` warns about an older one.
- **Operating system:** Windows, macOS, and Linux, from the same committed `.claude/settings.json`.
  The hooks and the status line run `node .claude/factory/hooks.mjs <hook>`.
- **Issue tracker:** Jira (via `mcp-atlassian` or a compatible MCP server) or GitHub Issues (via the
  official GitHub MCP server), alongside the built-in local board. Your preset can bring the adapter
  of another tracker that has an MCP server
  ([how](docs/guide.md#an-adapter-for-another-tracker)).
- **Forge:** GitHub pull requests (optional). The [SDLC preset](presets/sdlc/) implements a ticket on a
  branch, opens a draft pull request, describes it for who reviews and who tests, reviews it, tests it and prepares the merge, which a person confirms each time
  ([how](docs/guide.md#pull-requests-and-reviews)).

## Getting started

Requires Node 24, git, and Claude Code 2.1.295 or newer, on Windows, macOS, or Linux.

In your project, install the package with an exact version (the factory lockfile records the engine
version, and CI checks generated files against it):

```bash
npm install --save-dev --save-exact workcell
```

Copy [`presets/example`](presets/example/) from this repository into `factory/preset` (the preset
is not bundled in the npm package) and run:

```bash
npx workcell validate      # checks configuration, preset, machines, and invariants
npx workcell plan          # shows what apply would change
npx workcell apply         # generates files and factory/factory.lock.json
```

The first `validate` and `apply` require git and network access to clone the skill packs
referenced by machines (the example preset uses `mattpocock/skills`).

A minimal `factory/factory.yaml`, using the example preset copied into the project:

```yaml
schemaVersion: 4
name: my-project
locale: en
preset:
  uses: ./factory/preset
targets:            # where products live and writes go
  jira:
    mcpServer: mcp-atlassian
    project: DEMO
    approval: ask
origins:            # where raw material comes from: one, a person running a station
  jira: { target: jira, trigger: manual }
products:           # where each product of the preset lives in each target
  refined: { lives: { jira: { status: "Refined" } } }
  mapped: { lives: { jira: { status: "Mapped" } } }
  specified: { lives: { jira: { status: "Specified" } } }
  ready: { lives: { jira: { status: "Ready for dev" } } }
```

The full guide is in [docs/guide.md](docs/guide.md), and the design specs are in
[docs/specs](docs/specs/). The terms and diagnostic codes are in the
[glossary](docs/glossary.md).

## Commands

| Command | What it does |
|---|---|
| `workcell validate [--json]` | Validates configuration, preset, machines, routes, permissions, and invariants. |
| `workcell plan [--check] [--json]` | Shows what `apply` would change, with a diff, and the plant graph in Mermaid (nodes and edges in `--json`). With `--check`, offline, fails if any generated file does not match config and lockfile (CI). |
| `workcell apply` | Generates the files and updates `factory/factory.lock.json`. |
| `workcell doctor [--json]` | Runs the session-start diagnostics in the terminal plus local board checks and, for GitHub Issues or a preset adapter with a test read, the access to the target. |
| `workcell migrate [--check] [--json]` | Brings `factory.yaml` up to date (`schemaVersion` 1, 2 or 3 to 4, and `locale: pt-BR` when a plant on 1 or 2 has no `locale`), preserving comments and key order. |
| `workcell installer [--out <file>]` | Generates the first-time setup script for people who don't use git (product and QA). |
| `workcell update <pack\|preset> [--to <version>]` | Bumps the version of a skill pack or preset and shows the diff per skill. |
| `workcell bench <station> [--machine <name>] [--runs <1-10>]` | Runs the station's bench with `claude -p`, with no MCP server. |
| `workcell preset-check [--previous <source>]` | Inside a preset repository: validates `compat/` and semver rules against the last published version. |

All commands accept `--dir <folder>`. Exit codes: `0` ok, `1` validation error or diff, `2` usage,
`3` external dependency (network, registry, git), `4` unknown `schemaVersion`.

| Variable | Purpose |
|---|---|
| `LOCALAPPDATA` (Windows), or `XDG_CACHE_HOME` (default `~/.cache`) | cache for cloned skill packs and downloaded presets (`workcell/packs/`) |
| `LOCALAPPDATA` (Windows), or `XDG_DATA_HOME` (default `~/.local/share`) | each factory's local board (`workcell/boards/<factory>/`) |
| the env var in `targets.<name>.keyEnv` | the target MCP server key, when it requires one: only the reference goes into `.mcp.json`, and `doctor` and session start verify the variable exists |

## Codebase

1. `config/`: reads `factory.yaml`, `factory/local.yaml`, and machines, and validates against the preset.
2. `preset/`: resolves the source (folder, npm registry, or git), loads the preset, and checks compatibility.
3. `packs/` and `generate/vendor.ts`: copies external skills from a shallow tag clone in the cache.
4. `generate/`: entry skills, inspectors, hooks, manifest, and the factory's entries in shared files; `plan.ts` diffs against disk and the lockfile.
5. `hooks/`: the hooks and the status line (approval, stamp, inspection, limits, session start, board approval), bundled into `.claude/factory/hooks.mjs`. They only read the generated `manifest.json`, `factory/local.yaml`, and the board, never the factory YAML, and call the board commands in the same process.
6. `tracker/`: the adapter interface, the declarative adapters as data (`adapters/jira/` and `adapters/github/`, read by `declarative/`, like the ones a preset brings), the conformance suite, and the converters from the batch's HTML to each target's markup.
7. `lote/`: the batch envelope and restricted-HTML parser, normalization, and text hashing.
8. `board/`: the board MCP server, the UI (MCP App), JSON storage, and the commands invoked by hooks.

## Development

```bash
npm install
npm test        # build + tests
npm run lint
npm run smoke   # builds the .tgz, installs into an empty folder, and runs the installed CLI
```

Tests do not hit the network: git, npm, and `claude` are mocked (`src/testing/`). Hook tests run
the generated `hooks.mjs` with `node`, as Claude Code does; CI runs them on Windows, macOS, and
Linux. Only the Windows installer tests need PowerShell (`pwsh` or `powershell.exe`) and are skipped
where neither is available.
`npm run build` outputs `dist/` (tests), `bin/board.mjs` (the minified board server, up to 1.5 MB),
`bin/hooks.mjs` (the minified hooks, up to 512 KB), and `bin/workcell.js`, the published package,
as a single bundle.

## Publishing a release

1. Bump the version in `package.json` and document the change in [CHANGELOG](CHANGELOG.md) in a PR.
2. After merging, create the tag on `main` and push it: `git tag v0.3.0 && git push origin v0.3.0`.
3. The `release` workflow verifies the tag against `package.json`, runs the gates, and stages the
   release on npm via trusted publishing with provenance.
4. A maintainer approves with 2FA on npmjs.com or with `npm stage list` and `npm stage approve <id>`.
   Only then does the version go public: the trusted publisher only has staging permission.

## License

[MIT](LICENSE).
