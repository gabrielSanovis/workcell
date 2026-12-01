import { spawnSync } from 'node:child_process';

let shell: string | null | undefined;

/**
 * Onde procurar o PowerShell, na ordem. No Windows, o `powershell.exe` (Windows PowerShell 5.1)
 * vem antes do `pwsh`: é ele que o `settings.json` chama nos hooks e é o que produto e QA têm,
 * então o `doctor` e os testes rodam no mesmo motor que os hooks. Fora do Windows (o pipeline), só
 * há o `pwsh`.
 */
export function candidates(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['powershell.exe', 'pwsh'] : ['pwsh'];
}

/** O PowerShell que roda os scripts da fábrica neste computador; `null` quando não há nenhum. */
export function powershell(): string | null {
  if (shell !== undefined) return shell;
  shell = null;
  for (const candidate of candidates(process.platform)) {
    const probe = spawnSync(candidate, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0'], { encoding: 'utf8' });
    if (probe.status === 0) {
      shell = candidate;
      break;
    }
  }
  return shell;
}
