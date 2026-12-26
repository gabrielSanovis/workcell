import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { HOOKS_BUNDLE } from '../generate/hooks.js';
import { checkBoard } from './doctor-board.js';
import { checkForge } from './doctor-forge.js';
import { checkTarget } from './doctor-target.js';
import { readLock } from '../generate/lock.js';
import { MANIFEST } from '../generate/manifest.js';
import { LOCK_FILE } from '../generate/types.js';
import { type MessageKey, t } from '../i18n/index.js';
import { ExternalError } from '../preset/resolve.js';
import { getProvider } from '../provider/registry.js';
import { type CommandDeps, type CommandOptions, realRun } from './context.js';
import type { Outcome } from './run.js';

interface Check {
  level: 'error' | 'warn';
  code: string;
  where: string;
  message: string;
}

/**
 * doctor: the same diagnostics as session start, in the terminal (FR-023). Runs the generated session
 * start hook in diagnostic mode (it only checks, it does not update the clone), with the command the
 * provider uses (the one in `settings.json`), so the terminal and the session never disagree. Then
 * confirms that the write hook blocks on this computer: a hook that does not run (Node missing from the
 * PATH, for example) lets the write through if the provider is too old to refuse it, and session start
 * does not warn because it does not run either. The target's MCP server and the key's access to it are
 * checked only here (issue #117): they need the network, and a session start must not wait for it.
 */
export async function runDoctor(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const provider = getProvider();
  if (!existsSync(join(opts.dir, HOOKS_BUNDLE))) {
    diag.error(HOOKS_BUNDLE, '', 'factory-not-installed', t('commands.doctor.notInstalled'));
    return { diag };
  }
  await checkEngine(opts.dir, deps, diag);
  // TODO(provedor): CLAUDE_PROJECT_DIR is still Claude Code's.
  const env = { ...(deps.env ?? process.env), CLAUDE_PROJECT_DIR: opts.dir };
  const session = provider.sessionHookProbe(opts.dir, 'doctor');
  if (!session) {
    diag.error(HOOKS_BUNDLE, '', 'hook-not-blocking', t('commands.doctor.sessionHookNotRegistered', { settings: provider.settingsFile }));
    return { diag };
  }
  const result = runCommand(session.command, session.args, session.input, { ...env, FACTORY_DOCTOR: '1' }, opts.dir);
  if (result.status === null) {
    diag.error(provider.settingsFile, '', 'node-missing', t('commands.doctor.hookDidNotStart', { detail: result.stderr.trim(), command: session.command }));
    return { diag };
  }
  for (const c of readChecks(result.stdout, result.stderr)) (c.level === 'error' ? diag.error : diag.warn).call(diag, c.where, '', c.code, c.message);
  checkWriteHookBlocks(opts.dir, env, diag);
  await checkProviderVersion(opts.dir, deps, diag);
  await checkTarget(opts.dir, env, deps.fetch ?? fetch, diag);
  const notes = await checkForge(opts.dir, env, diag);
  // With an old Node, session start already warned; the board would not even start.
  if (!diag.warnings.some((w) => w.code === 'node-outdated')) await checkBoard(opts.dir, env, diag);
  return { diag, ...(notes.length > 0 ? { notes } : {}) };
}

/**
 * The factory runs on the published engine pinned by the project, the one that generated its files
 * (issue #85). The doctor checks where the running engine comes from, not only its version: a clone of
 * workcell has the last published version in its package.json plus unreleased changes, so a broken
 * engine change would pass for the published one.
 *
 * - The running engine is a working tree (its folder has `src/`, which the package does not ship), even
 *   through `npm link`: run the installed package.
 * - The project installs workcell and the running engine is another one (a global install, or `npx`
 *   fetching the latest version because of a missing `npm ci`): run the installed one.
 * - The running engine is the installed one, but not the version the project's package.json pins (a
 *   `git pull` that bumped it, without `npm ci`): run `npm ci`. `workcell apply` here would regenerate
 *   the factory with the old engine.
 * - Otherwise the versions are compared with the `motor` in the lockfile. When the running engine is the
 *   installed one at the pinned version, the lockfile is the side that is behind (a bot bumped
 *   devDependencies without `workcell apply`); in any other case the message names both ways.
 *
 * A warning, not an error: generated files that differ already fail `plan --check`, and an engine
 * developer runs the working tree on purpose. Without a lockfile, or with one that does not read, there
 * is no version to compare; `plan` reports the lockfile itself.
 */
type EngineWarning = { key: MessageKey; params: Record<string, string> };

async function checkEngine(dir: string, deps: CommandDeps, diag: Diagnostics): Promise<void> {
  const running = deps.motorVersion;
  const engine = deps.engineRoot === undefined ? undefined : realPath(deps.engineRoot);
  const installedDir = realPath(join(dir, 'node_modules', 'workcell'));
  const isInstalled = engine !== undefined && installedDir !== undefined && samePath(engine, installedDir);
  const pinned = isInstalled ? pinnedVersion(dir) : undefined;
  const found =
    engineOrigin(running, engine, installedDir) ??
    (pinned !== undefined && pinned !== running ? { key: 'commands.doctor.engineInstallStale', params: { running, pinned } } : undefined) ??
    (await engineVersion(dir, running, pinned === running));
  if (found) diag.warn(LOCK_FILE, 'motor', 'engine-mismatch', t(found.key, found.params));
}

/** Where the running engine comes from: a working tree, or another copy than the project's own. */
function engineOrigin(running: string, engine: string | undefined, installedDir: string | undefined): EngineWarning | undefined {
  if (engine === undefined) return undefined;
  if (existsSync(join(engine, 'src'))) return { key: 'commands.doctor.engineWorkingTree', params: { running, path: engine } };
  if (installedDir === undefined || samePath(installedDir, engine)) return undefined;
  return { key: 'commands.doctor.engineNotInstalled', params: { running, path: engine, installed: packageVersion(installedDir) ?? '?' } };
}

/** The running engine's version against the lockfile's `motor`; the lockfile is behind only when the engine is the installed, pinned one. */
async function engineVersion(dir: string, running: string, installedAsPinned: boolean): Promise<EngineWarning | undefined> {
  const recorded = (await readLock(dir, new Diagnostics()))?.motor;
  if (typeof recorded !== 'string' || recorded === running) return undefined;
  return { key: installedAsPinned ? 'commands.doctor.engineLockBehind' : 'commands.doctor.engineMismatch', params: { running, recorded } };
}

/** The exact version of workcell in the project's devDependencies (or dependencies); a range is not a pin. */
function pinnedVersion(dir: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { devDependencies?: Record<string, unknown>; dependencies?: Record<string, unknown> };
    const spec = pkg.devDependencies?.workcell ?? pkg.dependencies?.workcell;
    return typeof spec === 'string' && /^=?v?\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(spec.trim()) ? spec.trim().replace(/^=?v?/, '') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The native realpath gives the case the file system keeps, so `c:\proj` and `C:\proj` meet; the
 * comparison is also case-insensitive on Windows, for paths the native call cannot normalize.
 */
function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function packageVersion(dir: string): string | undefined {
  try {
    const version = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An old provider lets the tool run when the hook cannot start (R1). Without the provider's program in
 * this terminal (desktop app only, for example), there is nothing to check.
 */
async function checkProviderVersion(dir: string, deps: CommandDeps, diag: Diagnostics): Promise<void> {
  const provider = getProvider();
  const { command, args } = provider.versionCommand;
  let output: string;
  try {
    output = await (deps.run ?? realRun)(command, args, dir);
  } catch {
    return;
  }
  const gap = provider.versionGap(output);
  if (gap) diag.warn(provider.settingsFile, '', 'provider-fails-open', gap);
}

/** Roda um programa com a entrada pelo stdin; um programa que nem abre volta sem status e com o motivo no stderr. */
function runCommand(command: string, args: string[], input: string, env: NodeJS.ProcessEnv, cwd?: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(command, args, { input, encoding: 'utf8', env, ...(cwd ? { cwd } : {}) });
  if (r.error) return { status: null, stdout: '', stderr: t('commands.doctor.didNotRun', { command, detail: r.error.message }) };
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * Uma escrita no tracker sem estação ativa tem de ser recusada; qualquer outra coisa é o hook não
 * protegendo. Roda o hook da fábrica que o provedor chamaria para essa ferramenta (o do
 * `settings.json`, cujo matcher a cobre), e quem diz se o resultado recusa é o adaptador.
 */
function checkWriteHookBlocks(dir: string, env: NodeJS.ProcessEnv, diag: Diagnostics): void {
  const provider = getProvider();
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as { targets: Record<string, { kind?: string; writeTools: Record<string, unknown> }> };
  const tool = Object.values(manifest.targets).filter((t) => t.kind !== 'forge').flatMap((t) => Object.keys(t.writeTools)).sort()[0]!;
  const hook = provider.toolHookProbe(dir, tool, 'doctor-sem-estacao');
  if (!hook) {
    diag.error(HOOKS_BUNDLE, '', 'hook-not-blocking', t('commands.doctor.hookNotRegistered', { settings: provider.settingsFile, tool }));
    return;
  }
  const r = runCommand(hook.command, hook.args, hook.input, env, dir);
  if (!provider.refused(r)) {
    const exit = r.status === null ? '' : t('commands.doctor.exitStatus', { status: r.status });
    const detail = [exit, r.stderr.trim().split('\n')[0] || r.stdout.trim().split('\n')[0]].filter(Boolean).join(': ') || t('commands.doctor.noOutput');
    diag.error(HOOKS_BUNDLE, '', 'hook-not-blocking', t('commands.doctor.hookDoesNotBlock', { detail, command: hook.command }));
  }
}

function readChecks(stdout: string, stderr: string): Check[] {
  try {
    return (JSON.parse(stdout) as { checks: Check[] }).checks;
  } catch {
    throw new ExternalError(t('commands.doctor.scriptFailed', { detail: stderr.trim() || stdout.trim() || t('commands.doctor.noOutput') }));
  }
}
