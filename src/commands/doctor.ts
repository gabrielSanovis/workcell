import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { HOOKS_BUNDLE } from '../generate/hooks.js';
import { checkBoard } from './doctor-board.js';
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
 * does not warn because it does not run either.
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
  // With an old Node, session start already warned; the board would not even start.
  if (!diag.warnings.some((w) => w.code === 'node-outdated')) await checkBoard(opts.dir, env, diag);
  return { diag };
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
 * - Otherwise the versions are compared with the `motor` in the lockfile. When the running engine is the
 *   installed one, the lockfile is the side that is behind (a bot bumped devDependencies without
 *   `workcell apply`); when the project does not install workcell, the message names both ways.
 *
 * A warning, not an error: generated files that differ already fail `plan --check`, and an engine
 * developer runs the working tree on purpose. Without a lockfile, or with one that does not read, there
 * is no version to compare; `plan` reports the lockfile itself.
 */
type EngineWarning = { key: MessageKey; params: Record<string, string> };

async function checkEngine(dir: string, deps: CommandDeps, diag: Diagnostics): Promise<void> {
  const engine = deps.engineRoot === undefined ? undefined : realPath(deps.engineRoot);
  const installedDir = realPath(join(dir, 'node_modules', 'workcell'));
  const found = engineOrigin(deps.motorVersion, engine, installedDir) ?? (await engineVersion(dir, deps.motorVersion, engine !== undefined && engine === installedDir));
  if (found) diag.warn(LOCK_FILE, 'motor', 'engine-mismatch', t(found.key, found.params));
}

/** Where the running engine comes from: a working tree, or another copy than the project's own. */
function engineOrigin(running: string, engine: string | undefined, installedDir: string | undefined): EngineWarning | undefined {
  if (engine === undefined) return undefined;
  if (existsSync(join(engine, 'src'))) return { key: 'commands.doctor.engineWorkingTree', params: { running, path: engine } };
  if (installedDir === undefined || installedDir === engine) return undefined;
  return { key: 'commands.doctor.engineNotInstalled', params: { running, path: engine, installed: packageVersion(installedDir) ?? '?' } };
}

/** The running engine's version against the lockfile's `motor`; which side to fix depends on whether it is the installed one. */
async function engineVersion(dir: string, running: string, isInstalled: boolean): Promise<EngineWarning | undefined> {
  const recorded = (await readLock(dir, new Diagnostics()))?.motor;
  if (typeof recorded !== 'string' || recorded === running) return undefined;
  return { key: isInstalled ? 'commands.doctor.engineLockBehind' : 'commands.doctor.engineMismatch', params: { running, recorded } };
}

function realPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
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
  const manifest = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as { targets: Record<string, { writeTools: Record<string, unknown> }> };
  const tool = Object.values(manifest.targets).flatMap((t) => Object.keys(t.writeTools)).sort()[0]!;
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
