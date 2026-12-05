import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FACTORY_PATH_MARK } from '../generate/hooks.js';
import { SETTINGS } from '../generate/managed.js';
import type { FactoryHookEvent, ProviderAdapter } from './adapter.js';

const EVENTS: Record<FactoryHookEvent, string> = { 'antes-da-ferramenta': 'PreToolUse' };

interface HookEntry {
  hooks?: { type?: string; command?: unknown; args?: unknown }[];
}

/** O Claude Code: hooks no `.claude/settings.json`, na forma exec (`command` e `args`). */
export const claudeCode: ProviderAdapter = {
  hookCommand(dir, event) {
    let settings: { hooks?: Record<string, HookEntry[]> };
    try {
      settings = JSON.parse(readFileSync(join(dir, SETTINGS), 'utf8')) as typeof settings;
    } catch {
      return null;
    }
    const entries = settings.hooks?.[EVENTS[event]];
    if (!Array.isArray(entries)) return null;
    const hook = entries.filter((e) => JSON.stringify(e).includes(FACTORY_PATH_MARK)).flatMap((e) => e.hooks ?? [])[0];
    if (!hook || typeof hook.command !== 'string' || !Array.isArray(hook.args)) return null;
    const args = hook.args.map((a) => String(a).replaceAll('${CLAUDE_PROJECT_DIR}', dir));
    return { command: hook.command, args };
  },

  platformGap(platform) {
    if (platform === 'win32') return null;
    return 'os hooks e a linha de status gerados chamam o powershell.exe (Windows PowerShell), que só existe no Windows: neste sistema o Claude Code não os roda, as escritas no tracker passam sem estação, inspeção nem carimbo e o limite de US$ não vale. Por enquanto a fábrica só roda no Windows (fora dele: issue #48).';
  },
};
