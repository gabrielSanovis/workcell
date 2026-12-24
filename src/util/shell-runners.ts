/**
 * The programs that run the command they get as arguments (`bash -c "..."`, `cmd /c ...`), written once:
 * the provider makes text rules from the names (`src/provider/claude-code.ts`), and the shell guard goes
 * by the kind (`src/hooks/shell-guard.ts`). The list is closed: the guard calls any other program that
 * names git or the forge's CLI `unknown`, and the text rules let it pass.
 */

/**
 * How the guard reads what a program runs:
 * - `script`: one argument is the text of a command (`bash -c "..."`);
 * - `prefix`: the command is the rest of the arguments (`sudo git push`);
 * - `eval`: it runs any text it gets, and the guard does not try to read it;
 * - `opaque`: it runs a command somewhere in its arguments, and the guard does not look for where.
 */
export type RunnerKind = 'script' | 'prefix' | 'eval' | 'opaque';

/** Unix programs, by name or by path (`/usr/bin/env`, `/bin/dash`). */
export const UNIX_RUNNERS: Readonly<Record<string, RunnerKind>> = {
  sh: 'script',
  bash: 'script',
  dash: 'script',
  zsh: 'script',
  ksh: 'script',
  env: 'prefix',
  sudo: 'prefix',
  xargs: 'prefix',
  nohup: 'prefix',
  watch: 'opaque',
  setsid: 'opaque',
  ionice: 'opaque',
  flock: 'opaque',
  eval: 'eval',
  exec: 'prefix',
  npx: 'prefix',
};

/** Windows programs, by name or by path, with or without `.exe` (`C:\Windows\System32\cmd.exe /c`). */
export const WINDOWS_RUNNERS: Readonly<Record<string, RunnerKind>> = {
  cmd: 'script',
  powershell: 'script',
  pwsh: 'script',
  bash: 'script',
  wsl: 'opaque',
  winpty: 'opaque',
};

/** PowerShell's own: the call operator (`& git push`), its `eval` (`iex`, `Invoke-Expression`) and `start`. */
export const POWERSHELL_RUNNERS: Readonly<Record<string, RunnerKind>> = {
  '&': 'prefix',
  iex: 'eval',
  'Invoke-Expression': 'eval',
  start: 'opaque',
};

/** A program that runs another only with some option: `find . -exec git push \;`. */
export const FIND_RUNNER = { program: 'find', option: '-exec' } as const;

const KINDS = new Map(
  [UNIX_RUNNERS, WINDOWS_RUNNERS, POWERSHELL_RUNNERS].flatMap((list) => Object.entries(list)).map(([name, kind]) => [name.toLowerCase(), kind]),
);

/** The kind of a runner, by its name in lower case, without folder and without `.exe`. */
export const runnerKind = (name: string): RunnerKind | undefined => KINDS.get(name);
