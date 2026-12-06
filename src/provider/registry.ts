import type { ProviderAdapter } from './adapter.js';
import { claudeCode } from './claude-code.js';

/** O provedor de agente da fábrica. Só há o Claude Code; um segundo entra com um adaptador novo. */
export function getProvider(): ProviderAdapter {
  return claudeCode;
}

export type { HookProbe, HookResult, ProviderAdapter } from './adapter.js';
