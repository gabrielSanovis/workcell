import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { HOOKS_BUNDLE } from '../generate/hooks.js';
import { checkBoard } from './doctor-board.js';
import { MANIFEST } from '../generate/manifest.js';
import { t } from '../i18n/index.js';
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
 * doctor: o mesmo diagnóstico do início de sessão, no terminal (FR-023). Roda o hook de início de
 * sessão gerado em modo diagnóstico (só confere, não atualiza o clone), com o comando que o provedor
 * usa (o do `settings.json`), para que o terminal e a sessão nunca discordem. Depois confirma que o
 * hook de escrita bloqueia neste computador: um hook que não roda (sem o Node no PATH, por exemplo)
 * deixa a escrita passar se o provedor for antigo demais para recusar, e o início de sessão não avisa
 * porque também não roda.
 */
export async function runDoctor(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const provider = getProvider();
  if (!existsSync(join(opts.dir, HOOKS_BUNDLE))) {
    diag.error(HOOKS_BUNDLE, '', 'factory-not-installed', t('commands.doctor.notInstalled'));
    return { diag };
  }
  // TODO(provedor): o CLAUDE_PROJECT_DIR ainda é do Claude Code.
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
  // Com um Node antigo, o início de sessão já avisou; o board nem iniciaria.
  if (!diag.warnings.some((w) => w.code === 'node-outdated')) await checkBoard(opts.dir, env, diag);
  return { diag };
}

/**
 * O provedor antigo deixa a ferramenta rodar quando o hook nem começa (R1). Sem o programa do provedor
 * neste terminal (só o app de desktop, por exemplo), não há o que conferir.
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
