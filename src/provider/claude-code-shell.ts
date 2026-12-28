/**
 * Claude Code's shells and editing tools, and what keeps the key variables of the plant away from a command
 * (spec 009, contracts/guards.md#the-key-variables). Apart from the generator, so the hook can use it too.
 */

/** The shells with permission rules of their own; Monitor runs Bash and follows the rules of Bash. */
const SHELLS = ['Bash', 'PowerShell'] as const;
export const SHELL_TOOLS: readonly string[] = [...SHELLS, 'Monitor'];
export const EDIT_TOOLS: readonly string[] = ['Edit', 'Write', 'NotebookEdit'];

const textOf = (input: unknown, field: string): string | undefined => {
  const value = typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[field] : undefined;
  return typeof value === 'string' ? value : undefined;
};

/** The command of a call to a shell tool; Bash is a Unix shell on Windows too. */
export function shellCommand(tool: string, input: unknown): { text: string; dialect: 'posix' | 'powershell' } | undefined {
  const text = SHELL_TOOLS.includes(tool) ? textOf(input, 'command') : undefined;
  return text === undefined ? undefined : { text, dialect: tool === 'PowerShell' ? 'powershell' : 'posix' };
}

/** The same call with another command. */
export const withShellCommand = (input: unknown, text: string): Record<string, unknown> => ({ ...(input as Record<string, unknown>), command: text });

/** The file a call to an editing tool changes. */
export const editedFile = (tool: string, input: unknown): string | undefined => (EDIT_TOOLS.includes(tool) ? textOf(input, 'notebook_path') ?? textOf(input, 'file_path') : undefined);

/** The line that goes before a command, so that it does not inherit the variables. */
export function withoutVariablesLine(tool: string, names: readonly string[]): string {
  if (tool === 'PowerShell') return `Remove-Item ${names.map((name) => `Env:${name}`).join(', ')} -ErrorAction SilentlyContinue`;
  return `unset ${names.join(' ')}`;
}

/**
 * The line above, allowed as it is, and the forms of a command that read a variable, refused. Never the bare
 * name, which the line has: a deny rule that matched it would refuse every command. On Windows the variable is
 * also in the registry.
 */
export function variableRules(names: readonly string[]): { allow: string[]; deny: string[] } {
  if (names.length === 0) return { allow: [], deny: [] };
  const registry = [...names.map((name) => `*GetEnvironmentVariable*${name}*`), '*HKCU*Environment*', '*HKEY_CURRENT_USER*Environment*'];
  return {
    allow: SHELLS.map((tool) => `${tool}(${withoutVariablesLine(tool, names)})`),
    deny: [
      ...names.flatMap((name) => [`Bash(*$${name}*)`, `Bash(*\${${name}*)`, `Bash(printenv ${name}*)`, `PowerShell(*$env:${name}*)`]),
      ...shellTextRules(registry),
    ],
  };
}

/** The permission rules of a command's text, `*` being anything, one per shell. */
export const shellTextRules = (texts: readonly string[]): string[] => SHELLS.flatMap((tool) => texts.map((text) => `${tool}(${text})`));
