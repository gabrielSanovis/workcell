import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { HOOK_PATHS } from '../generate/hooks.js';
import { checkBoard } from './doctor-board.js';
import { MANIFEST } from '../generate/manifest.js';
import { ExternalError } from '../preset/resolve.js';
import { getProvider } from '../provider/registry.js';
import { powershell } from '../util/powershell.js';
import type { CommandDeps, CommandOptions } from './context.js';
import { type Outcome, warnPlatformGap } from './run.js';

interface Check {
  level: 'error' | 'warn';
  code: string;
  where: string;
  message: string;
}

const SCRIPT = HOOK_PATHS['session-start.ps1'];
const WRITE_HOOK = HOOK_PATHS['pre-tool-use.ps1'];

/**
 * doctor: o mesmo diagnóstico do início de sessão, no terminal (FR-023). Roda o próprio
 * `session-start.ps1` gerado em modo diagnóstico (só confere, não atualiza o clone), para que o
 * terminal e a sessão nunca discordem. Depois confirma que o hook de escrita bloqueia neste
 * computador: um hook que não roda (política que bloqueia scripts, PowerShell restrito) deixa a
 * escrita passar sem estação, inspeção nem carimbo, e o início de sessão não avisa porque também
 * não roda. O hook de escrita roda com o comando que o provedor vai usar (o do `settings.json`), não
 * com o PowerShell que o doctor achou: fora do Windows o `powershell.exe` não existe (issue #47).
 */
export async function runDoctor(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  warnPlatformGap(diag, deps);
  if (!existsSync(join(opts.dir, SCRIPT))) {
    diag.error(SCRIPT, '', 'factory-not-installed', 'o projeto não tem os hooks da fábrica: rode workcell apply e commite o resultado');
    return { diag };
  }
  // TODO(provedor): o CLAUDE_PROJECT_DIR e a entrada do início de sessão ainda são do Claude Code,
  // e o script roda pelo PowerShell detectado, não pelo comando do settings.json (issue #48).
  const env = { ...(deps.env ?? process.env), CLAUDE_PROJECT_DIR: opts.dir };
  const shell = deps.powershell !== undefined ? deps.powershell : powershell();
  if (!shell) {
    // Sem PowerShell para o diagnóstico, o hook de escrita ainda é sondado pelo comando do provedor:
    // fora do Windows, a pessoa precisa ver que os hooks não rodam, não só que falta o pwsh.
    checkWriteHookBlocks(opts.dir, env, diag);
    if (diag.ok) throw new ExternalError('o workcell doctor precisa do PowerShell (powershell.exe no Windows ou pwsh)');
    return { diag };
  }
  const result = runScript(shell, join(opts.dir, SCRIPT), { session_id: 'doctor', hook_event_name: 'SessionStart', cwd: opts.dir, source: 'startup' }, { ...env, FACTORY_DOCTOR: '1' });
  for (const c of readChecks(result.stdout, result.stderr)) (c.level === 'error' ? diag.error : diag.warn).call(diag, c.where, '', c.code, c.message);
  checkWriteHookBlocks(opts.dir, env, diag);
  // Sem Node (ou com um antigo), o início de sessão já avisou; o board nem iniciaria.
  const noNode = diag.warnings.some((w) => w.code === 'node-missing' || w.code === 'node-outdated');
  if (!noNode) await checkBoard(opts.dir, env, diag);
  return { diag };
}

function runScript(shell: string, script: string, input: unknown, env: NodeJS.ProcessEnv): { stdout: string; stderr: string } {
  return runCommand(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], JSON.stringify(input), env);
}

/** Roda um programa com a entrada pelo stdin; um programa que nem abre volta sem status e com o motivo no stderr. */
function runCommand(command: string, args: string[], input: string, env: NodeJS.ProcessEnv, cwd?: string): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(command, args, { input, encoding: 'utf8', env, ...(cwd ? { cwd } : {}) });
  if (r.error) return { status: null, stdout: '', stderr: `${command} não rodou: ${r.error.message}` };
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
    diag.error(WRITE_HOOK, '', 'hook-not-blocking', `a configuração do agente (${provider.settingsFile}) não registra o hook de escrita da fábrica para ${tool}: as escritas no tracker passariam sem estação, inspeção nem carimbo. Rode workcell apply e commite o resultado.`);
    return;
  }
  const r = runCommand(hook.command, hook.args, hook.input, env, dir);
  if (!provider.refused(r)) {
    const exit = r.status === null ? '' : `saída ${r.status}`;
    const detail = [exit, r.stderr.trim().split('\n')[0] || r.stdout.trim().split('\n')[0]].filter(Boolean).join(': ') || 'sem saída';
    diag.error(WRITE_HOOK, '', 'hook-not-blocking', `o hook de escrita não recusou uma escrita sem estação neste computador (${detail}): as escritas no tracker passariam sem estação, inspeção nem carimbo. Confira se o ${hook.command} existe e roda scripts aqui (política de execução, modo de linguagem restrito) e fale com quem configura a fábrica.`);
  }
}

function readChecks(stdout: string, stderr: string): Check[] {
  try {
    return (JSON.parse(stdout) as { checks: Check[] }).checks;
  } catch {
    throw new ExternalError(`o diagnóstico da fábrica não rodou: ${stderr.trim() || stdout.trim() || 'sem saída'}`);
  }
}
