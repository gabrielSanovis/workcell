import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { powershell } from '../util/powershell.js';

export { powershell };

/**
 * Por que pular os testes que rodam o PowerShell de verdade, ou `false` para rodá-los. O pre-push
 * liga `FACTORY_SKIP_POWERSHELL_TESTS`: cada teste desses abre um PowerShell (≈1 s no Windows), e
 * juntos eles somavam minutos ao push. Eles continuam no `npm test` e no CI.
 */
export function powershellSkip(): string | false {
  if (process.env.FACTORY_SKIP_POWERSHELL_TESTS === '1') return 'testes de PowerShell fora do pre-push (rodam no npm test e no pipeline)';
  return powershell() === null ? 'sem PowerShell neste ambiente' : false;
}

/**
 * Um PATH sem o Node em que o PowerShell dos testes ainda abre. No Windows, o System32; fora dele
 * (o pipeline), só a pasta do `pwsh` ($PSHOME): com o PATH do Windows o `pwsh` nem é encontrado.
 */
export function pathWithoutNode(): string {
  if (process.platform === 'win32') return 'C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0';
  const cmd = powershell();
  if (!cmd) throw new Error('nenhum PowerShell disponível');
  return spawnSync(cmd, ['-NoProfile', '-NonInteractive', '-Command', '$PSHOME'], { encoding: 'utf8' }).stdout.trim();
}

/** Um `node` falso na pasta, que só responde a versão: `node.cmd` no Windows, script executável fora dele. */
export async function fakeNode(dir: string, version: string): Promise<void> {
  if (process.platform === 'win32') {
    await writeFile(join(dir, 'node.cmd'), `@echo ${version}\r\n`);
    return;
  }
  await writeFile(join(dir, 'node'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
}

export interface HookRun {
  status: number | null;
  stdout: string;
  stderr: string;
  json: unknown;
}

/** Roda um script gerado em `.claude/factory/` do projeto, com a entrada do hook pelo stdin. */
export function runHook(project: string, relScript: string, input: unknown, env: Record<string, string> = {}): HookRun {
  const cmd = powershell();
  if (!cmd) throw new Error('nenhum PowerShell disponível');
  const result = spawnSync(cmd, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(project, relScript)], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: project, ...env },
  });
  const stdout = result.stdout ?? '';
  let json: unknown;
  try {
    json = stdout.trim() ? JSON.parse(stdout) : undefined;
  } catch {
    json = undefined;
  }
  return { status: result.status, stdout, stderr: result.stderr ?? '', json };
}
