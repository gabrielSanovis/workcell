import type { ProviderAdapter } from './adapter.js';
import { GUARD_FILES } from './claude-code-guard-files.js';
import { EDIT_TOOLS, editedFile, SHELL_TOOLS, shellCommand, withoutVariablesLine, withShellCommand } from './claude-code-shell.js';
import { scopeGap } from './claude-code-scope.js';
import { isCopy, personMessage } from './claude-code-transcript.js';

/**
 * The part of the provider the hooks and `factory-repo` use while they run. The whole adapter (`registry.ts`) brings the
 * generator and the configuration checks, which do not go into the hooks bundle.
 */
export type HooksProvider = Pick<
  ProviderAdapter,
  'personMessage' | 'isCopy' | 'scopeGap' | 'guardFiles' | 'shellTools' | 'editTools' | 'shellCommand' | 'withShellCommand' | 'editedFile' | 'withoutVariablesLine'
>;

export function getHooksProvider(): HooksProvider {
  return { personMessage, isCopy, scopeGap, guardFiles: GUARD_FILES, shellTools: SHELL_TOOLS, editTools: EDIT_TOOLS, shellCommand, withShellCommand, editedFile, withoutVariablesLine };
}
