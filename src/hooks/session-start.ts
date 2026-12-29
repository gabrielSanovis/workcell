import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MIN_NODE_MAJOR } from '../board/hook-commands.js';
import { gitProgram } from '../util/git-program.js';
import { getHooksProvider } from '../provider/hooks-registry.js';
import { sha256Text } from '../util/hash.js';
import { boardPath, type HookIO, isEnforced, isRecord, list, type Loose, message, projectDir, readJsonFile, readLocalConfig, readManifest, readPayload, s, statePaths, writeJsonFile } from './common.js';
import { forgeOf } from './forge-guard.js';

/**
 * The factory's SessionStart hook: checks whether the computer has main's factory, whether the MCP
 * server key variable exists, and whether the generated files match the lockfile, and warns about
 * deprecated stations and disabled limits. Never blocks the session (FR-023, FR-024a, FR-002f, FR-034,
 * contracts/hooks.md).
 *
 * With FACTORY_DOCTOR=1 (`workcell doctor`), prints the checks as JSON and does not update the clone.
 */

const FACTORY_PATHS = ['factory', '.claude', 'docs/agents', '.mcp.json', 'CLAUDE.md'];
const MAIN_BRANCH = 'main';
/**
 * On some git servers, Git Credential Manager takes 8 to 10 s to authenticate each fetch (measured on
 * a real project); 15 s leaves room without holding the session forever when there is no network.
 */
const FETCH_TIMEOUT_SECONDS = 15;

/** What the factory status line calls: only it records the session cost. */
export const STATUSLINE_MARK = '.claude/factory/hooks.mjs';

export interface Check {
  /** error (must be fixed) or warn (just so you know). */
  level: 'error' | 'warn';
  code: string;
  /** The file or the part to look at. */
  where: string;
  message: string;
}

interface GitResult {
  code: number;
  out: string;
  err: string;
}

/** The user's folder, like PowerShell's `$HOME`: on Windows, the profile; elsewhere, HOME. */
const userHome = (env: NodeJS.ProcessEnv): string => (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || homedir();

/** Whether Node is older than the minimum for the board and the stations (spec 005, R7). */
export function nodeTooOld(version: string): boolean {
  const m = /^v?(\d+)\./.exec(version);
  return m !== null && Number(m[1]) < MIN_NODE_MAJOR;
}

/** The generated files and the pack skill copies, with the hash the lockfile stores. */
function expectedHashes(lock: Loose): Record<string, string> {
  const expected: Record<string, string> = {};
  for (const [path, hash] of Object.entries(lock.generated ?? {})) expected[path] = s(hash);
  for (const pack of Object.values<Loose>(lock.packs ?? {})) {
    for (const [path, hash] of Object.entries(pack?.files ?? {})) expected[`.claude/skills/${path}`] = s(hash);
  }
  return expected;
}

/** Two folder paths are the same project: slashes, a trailing slash and, on Windows, letter case do not count. */
function samePath(a: string, b: string): boolean {
  const norm = (p: string) => {
    const unix = p.replaceAll('\\', '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? unix.toLowerCase() : unix;
  };
  return norm(a) === norm(b);
}

/**
 * Another MCP server reaches the target: the same URL, or what the adapter says reaches that tracker
 * (any GitHub MCP server, remote or local, for a GitHub target).
 */
function reachesTarget(server: Loose, target: Loose): boolean {
  const url = s(server?.url);
  if (url !== '' && url === s(target?.mcpUrl)) return true;
  const pattern = s(target?.otherServerPattern);
  if (pattern === '') return false;
  const command = [s(server?.command), ...list(server?.args).map(s)].join(' ');
  return new RegExp(pattern, 'i').test(`${url} ${command}`);
}

class SessionStart {
  private readonly issues: Check[] = [];
  private readonly notes: string[] = [];
  private readonly doctor: boolean;
  private project = '';
  private manifest: Loose = null;
  private localConfig: Record<string, string> = {};

  constructor(
    private readonly io: HookIO,
    private readonly nodeVersion: string,
  ) {
    this.doctor = io.env.FACTORY_DOCTOR === '1';
  }

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  private add(level: Check['level'], code: string, where: string, text: string): void {
    this.issues.push({ level, code, where, message: text });
  }

  /** git with a time limit and no credential prompt: session start cannot be left waiting. */
  private git(args: string[], timeoutMs = 5000): GitResult | null {
    const program = gitProgram(this.project, this.io.env);
    if (program === undefined) return null;
    const r = spawnSync(program, args, {
      cwd: this.project,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      env: { ...this.io.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
    });
    if (r.error || r.status === null) return null;
    return { code: r.status, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
  }

  private gitOk(args: string[], timeoutMs?: number): GitResult | null {
    const r = this.git(args, timeoutMs);
    return r !== null && r.code === 0 ? r : null;
  }

  /** A clone behind main in the factory paths (R9). Whoever uses the installer's clone gets the update. */
  private checkUpToDate(): void {
    if (!this.gitOk(['rev-parse', '--is-inside-work-tree']) || !this.gitOk(['remote', 'get-url', 'origin'])) return;
    const fetch = this.git(['fetch', '--quiet', 'origin', MAIN_BRANCH], FETCH_TIMEOUT_SECONDS * 1000);
    if (fetch === null || fetch.code !== 0) return this.fetchFailed(fetch);
    const behind = this.gitOk(['rev-list', '--count', `HEAD..origin/${MAIN_BRANCH}`, '--', ...FACTORY_PATHS]);
    const count = behind ? Number(behind.out) : 0;
    if (!count) return;
    if (this.localConfig.role !== 'reader') return this.add('error', 'factory-outdated', 'git', this.msg('hooks.session.behind', { count, branch: MAIN_BRANCH }));
    this.updateReader(count);
  }

  private fetchFailed(fetch: GitResult | null): void {
    const relogin = this.msg('hooks.session.relogin');
    if (fetch === null) return this.add('warn', 'offline', 'git', this.msg('hooks.session.gitTimeout', { seconds: FETCH_TIMEOUT_SECONDS, relogin }));
    if (/Cannot prompt|could not read (Username|Password)|Authentication failed|terminal prompts disabled/i.test(fetch.err)) {
      return this.add('warn', 'git-not-logged-in', 'git', this.msg('hooks.session.noLogin', { branch: MAIN_BRANCH, relogin }));
    }
    this.add('warn', 'offline', 'git', this.msg('hooks.session.noNetwork', { branch: MAIN_BRANCH }));
  }

  /** The installer's clone (role: reader) updates itself, only with a clean tree and on main. */
  private updateReader(count: number): void {
    const params = { count, branch: MAIN_BRANCH };
    const dirty = this.gitOk(['status', '--porcelain']);
    const branch = this.git(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (!dirty || dirty.out !== '' || branch?.out !== MAIN_BRANCH) return this.add('error', 'local-changes', 'git', this.msg('hooks.session.localChanges', params));
    if (this.doctor) return this.add('error', 'factory-outdated', 'git', this.msg('hooks.session.behindDoctor', params));
    if (this.gitOk(['pull', '--ff-only', '--quiet', 'origin', MAIN_BRANCH], 30_000)) this.notes.push(this.msg('hooks.session.updated', params));
    else this.add('error', 'update-failed', 'git', this.msg('hooks.session.updateFailed', params));
  }

  private checkLockfile(): void {
    const lock = readJsonFile(join(this.project, 'factory/factory.lock.json'));
    if (lock === null) return this.add('error', 'missing-lockfile', 'factory/factory.lock.json', this.msg('hooks.session.lockMissing'));
    const expected = expectedHashes(lock);
    const differ = Object.keys(expected).filter((path) => {
      const full = join(this.project, path);
      return !existsSync(full) || sha256Text(readFileSync(full)) !== expected[path];
    });
    if (differ.length === 0) return;
    let shown = differ.slice(0, 3).join(', ');
    if (differ.length > 3) shown = this.msg('hooks.session.andMore', { shown, count: differ.length - 3 });
    this.add('error', 'generated-mismatch', 'factory/factory.lock.json', this.msg('hooks.session.generatedDiffers', { files: shown }));
  }

  private readConfig(path: string): Loose {
    try {
      return readJsonFile(path);
    } catch {
      return null;
    }
  }

  /** Only the factory status line records the session cost. If the project has another, the US$ limit does not apply. */
  private checkCostMeasured(): void {
    if (!isEnforced(this.manifest, this.localConfig, this.io.env) || this.manifest.limits?.usdPerRun === undefined || this.manifest.limits?.usdPerRun === null) return;
    const settings = this.readConfig(join(this.project, '.claude/settings.json'));
    if (!s(settings?.statusLine?.command).includes(STATUSLINE_MARK)) this.add('warn', 'cost-not-measured', '.claude/settings.json', this.msg('hooks.session.costNotMeasured'));
  }

  /** The MCP server groups of the project (.mcp.json) and of the user (~/.claude.json), with where they are. */
  private serverGroups(): { where: string; servers: Record<string, Loose> }[] {
    const sources = [
      { where: '.mcp.json', path: join(this.project, '.mcp.json') },
      { where: '~/.claude.json', path: join(userHome(this.io.env), '.claude.json') },
    ];
    return sources.flatMap(({ where, path }) => {
      const config = this.readConfig(path);
      if (!isRecord(config)) return [];
      // The user scope and this project's local scope; another project's servers are not active here.
      const groups = [config.mcpServers, ...Object.entries<Loose>(config.projects ?? {}).filter(([dir]) => samePath(dir, this.project)).map(([, p]) => p?.mcpServers)];
      return groups.filter(isRecord).map((servers) => ({ where, servers }));
    });
  }

  /**
   * Another MCP server pointing to the same tracker is outside the factory hooks (the matcher only sees
   * the configured server): writes through it go out without station, inspection, or stamp. The servers of
   * the factory's own targets do not count: the tracker and the forge may be of the same service.
   */
  private checkOtherServers(groups: { where: string; servers: Record<string, Loose> }[]): void {
    const targets = Object.values<Loose>(this.manifest.targets ?? {});
    const own = new Set(targets.map((target) => s(target.mcpServer)));
    for (const target of targets) {
      const isForge = target.kind === 'forge';
      for (const { where, servers } of groups) {
        for (const [name, server] of Object.entries(servers)) {
          if (!own.has(name) && reachesTarget(server, target)) {
            this.add('warn', isForge ? 'other-forge-server' : 'other-tracker-server', where, this.msg(isForge ? 'hooks.session.otherForgeServer' : 'hooks.session.otherServer', { server: name, where, target: target.mcpServer }));
          }
        }
      }
    }
  }

  /** Each target needs its MCP server configured: without it, nothing goes up and reading the source fails. */
  private checkTargetServers(groups: { where: string; servers: Record<string, Loose> }[]): void {
    const known = new Set(groups.flatMap((g) => Object.keys(g.servers)));
    for (const [name, target] of Object.entries<Loose>(this.manifest.targets ?? {})) {
      const server = s(target?.mcpServer);
      if (!known.has(server)) this.add('warn', 'target-without-server', '.mcp.json', this.msg('hooks.session.targetNoServer', { target: name, server }));
    }
  }

  /**
   * Node 24 or newer: the board and the batch conversion run on it (spec 005, R7). The hook already
   * runs on Node; without it, it does not even start, and the write to the target is refused by the
   * provider's `onFailure`.
   */
  private checkNode(version: string): void {
    if (!nodeTooOld(version)) return;
    const howTo = this.msg('hooks.session.nodeHowTo');
    this.add('warn', 'node-outdated', this.msg('hooks.where.computer'), this.msg('hooks.session.nodeOld', { version, howTo }));
  }

  /** A board in a newer format than this factory's bundle knows: it opens read-only. */
  private checkBoard(): void {
    const info = this.readConfig(join(boardPath(this.manifest, this.io.env), 'board.json'));
    const known = Number(this.manifest.board?.maxFormat ?? this.manifest.board?.format);
    if (info !== null && Number(info?.format) > known) this.add('warn', 'board-outdated', this.msg('hooks.where.board'), this.msg('hooks.session.boardNewer', { format: info.format }));
  }

  private checkEnvironment(): void {
    const keys = new Set([this.manifest.keyEnv, ...Object.values<Loose>(this.manifest.targets ?? {}).map((target) => target?.keyEnv)].map(s));
    for (const keyEnv of keys) if (keyEnv !== '' && !this.io.env[keyEnv]) this.add('error', 'key-env-unset', this.msg('hooks.where.env'), this.msg('hooks.session.keyMissing', { env: keyEnv }));
    this.checkNode(this.nodeVersion);
    this.checkBoard();
    const groups = this.serverGroups();
    this.checkTargetServers(groups);
    if (s(this.localConfig.person) === '') this.add('error', 'missing-name', 'factory/local.yaml', this.msg('hooks.session.noPerson'));
    if (!isEnforced(this.manifest, this.localConfig, this.io.env)) this.add('warn', 'limits-disabled', 'factory/local.yaml', this.msg('hooks.session.limitsOff'));
    this.checkCostMeasured();
    this.checkOtherServers(groups);
    for (const d of list(this.manifest.deprecated)) {
      const replaced = d.replacedBy ? this.msg('hooks.session.replacedBy', { station: d.replacedBy }) : '';
      this.add('warn', 'deprecated-station', '.claude/factory/manifest.json', this.msg('hooks.session.deprecated', { station: d.station, since: d.since, removedIn: d.removedIn, replaced, reason: d.reason }));
    }
  }

  /** Before anything that takes time: a review of this session does not count for a merge. It stays marked when it is resumed. */
  private markCopy(payload: Loose): void {
    if (this.doctor || forgeOf(this.manifest) === null || !getHooksProvider().isCopy(payload)) return;
    writeJsonFile(statePaths(this.project, payload.session_id).forked, { forked: true });
  }

  run(): void {
    const payload = readPayload(this.io);
    this.project = projectDir(this.io, payload);
    this.manifest = readManifest(this.project);
    if (this.manifest === null) return;
    this.localConfig = readLocalConfig(join(this.project, 'factory/local.yaml'));
    this.markCopy(payload);
    this.checkUpToDate();
    this.checkLockfile();
    this.checkEnvironment();
    if (this.doctor) {
      this.io.out(JSON.stringify({ factory: this.manifest.factory, checks: this.issues, notes: this.notes }));
      return;
    }
    this.io.out(JSON.stringify({ systemMessage: this.summary(), hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: this.context() } }));
  }

  private summary(): string {
    const head = this.msg('hooks.session.head', { factory: this.manifest.factory, preset: `${s(this.manifest.preset?.name)}@${s(this.manifest.preset?.version)}` });
    if (this.issues.length === 0) {
      return this.notes.length > 0 ? this.msg('hooks.session.notes', { head, notes: this.notes.join('; ') }) : this.msg('hooks.session.ready', { head });
    }
    const lines = [...this.notes, ...this.issues.map((i) => i.message)].map((l) => `- ${l}`);
    return `${this.msg('hooks.session.warnings', { head, count: this.issues.length })}\n${lines.join('\n')}`;
  }

  private context(): string {
    const summary = this.summary();
    return this.issues.some((i) => i.code === 'missing-name') ? `${summary}\n${this.msg('hooks.session.askName')}` : summary;
  }
}

/** Session start; `nodeVersion` is that of the Node running the hook (tests pass another). */
export function sessionStart(io: HookIO, nodeVersion = process.version): void {
  new SessionStart(io, nodeVersion).run();
}
