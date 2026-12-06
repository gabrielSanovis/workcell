import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACTORY_PATH_MARK } from '../generate/hooks.js';
import { SETTINGS } from '../generate/managed.js';
import type { HookProbe, ProviderAdapter } from './adapter.js';

interface Hook {
  type?: unknown;
  command?: unknown;
  args?: unknown;
}

interface HookEntry {
  matcher?: unknown;
  hooks?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Matcher do Claude Code: vazio ou `*` pega tudo; senão, expressão regular sobre o nome inteiro. */
function covers(matcher: unknown, tool: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool);
  } catch {
    return false;
  }
}

function readSettings(dir: string): Record<string, unknown> | null {
  try {
    const settings: unknown = JSON.parse(readFileSync(join(dir, SETTINGS), 'utf8'));
    return isObject(settings) ? settings : null;
  } catch {
    return null;
  }
}

/** O Claude Code: hooks no `.claude/settings.json`, na forma exec (`command` e `args`). */
export const claudeCode: ProviderAdapter = {
  toolHookProbe(dir, tool, session): HookProbe | null {
    const hooks = readSettings(dir)?.hooks;
    const entries = isObject(hooks) ? hooks.PreToolUse : undefined;
    if (!Array.isArray(entries)) return null;
    const factory = (entries as unknown[])
      .filter((e): e is HookEntry => isObject(e) && covers(e.matcher, tool))
      .flatMap((e) => (Array.isArray(e.hooks) ? (e.hooks as unknown[]) : []))
      .filter((h): h is Hook => isObject(h) && JSON.stringify(h).includes(FACTORY_PATH_MARK))[0];
    if (!factory || typeof factory.command !== 'string' || !Array.isArray(factory.args)) return null;
    const args = (factory.args as unknown[]).map((a) => String(a).replaceAll('${CLAUDE_PROJECT_DIR}', dir));
    const input = JSON.stringify({ session_id: session, hook_event_name: 'PreToolUse', cwd: dir, tool_name: tool, tool_input: {} });
    return { command: factory.command, args, input };
  },

  /**
   * Recusa é a saída 0 com `permissionDecision: deny` ou a saída 2 (erro que bloqueia). Qualquer
   * outra saída (1, por exemplo) é erro que não bloqueia: a ferramenta roda, diga o JSON o que disser.
   */
  refused({ status, stdout }) {
    if (status === 2) return true;
    if (status !== 0) return false;
    try {
      const out: unknown = JSON.parse(stdout);
      return isObject(out) && isObject(out.hookSpecificOutput) && out.hookSpecificOutput.permissionDecision === 'deny';
    } catch {
      return false;
    }
  },

  platformGap(platform) {
    if (platform === 'win32') return null;
    return 'os hooks e a linha de status gerados chamam o powershell.exe (Windows PowerShell), que só existe no Windows: neste sistema o Claude Code não os roda, as escritas no tracker passam sem estação, inspeção nem carimbo e o limite de US$ não vale. Por enquanto a fábrica só roda no Windows (fora dele: issue #48).';
  },
};
