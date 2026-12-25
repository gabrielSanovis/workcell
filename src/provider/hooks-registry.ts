import type { ProviderAdapter } from './adapter.js';
import { GUARD_FILES } from './claude-code-guard-files.js';
import { personMessage } from './claude-code-transcript.js';

/**
 * The part of the provider the hooks and `factory-repo` use while they run. The whole adapter (`registry.ts`) brings the
 * generator and the configuration checks, which do not go into the hooks bundle.
 */
export type HooksProvider = Pick<ProviderAdapter, 'personMessage' | 'guardFiles'>;

export function getHooksProvider(): HooksProvider {
  return { personMessage, guardFiles: GUARD_FILES };
}
