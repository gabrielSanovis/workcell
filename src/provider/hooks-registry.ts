import type { ProviderAdapter } from './adapter.js';
import { personMessage } from './claude-code-transcript.js';

/**
 * The part of the provider the hooks use while they run. The whole adapter (`registry.ts`) brings the
 * generator and the configuration checks, which do not go into the hooks bundle.
 */
export type HooksProvider = Pick<ProviderAdapter, 'personMessage'>;

export function getHooksProvider(): HooksProvider {
  return { personMessage };
}
