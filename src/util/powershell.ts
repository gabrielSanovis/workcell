import { spawnSync } from 'node:child_process';

let shell: string | null | undefined;

/**
 * Where to look for PowerShell for the Windows installer tests, in order. On Windows, `powershell.exe`
 * (Windows PowerShell 5.1) comes before `pwsh`: it is what runs the installer on product and QA
 * computers. Outside Windows (the pipeline), there is only `pwsh`.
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
