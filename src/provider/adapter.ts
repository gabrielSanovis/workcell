/** Uma chamada pronta a um hook da fábrica: o programa, os argumentos e a entrada pelo stdin. */
export interface HookProbe {
  command: string;
  args: string[];
  input: string;
}

/** O que o hook devolveu ao ser chamado. */
export interface HookResult {
  status: number | null;
  stdout: string;
}

/** An MCP server as the provider would open it in a session. */
export interface McpServerConfig {
  /** The file that configures it, for the diagnostics. */
  where: string;
  /** The address and headers of an HTTP server, with the variables filled in; absent for a server the doctor does not open. */
  http?: { url: string; headers: Record<string, string> };
  /** Whether a header or an address parameter is named as a key; without one, the provider may sign in by itself in the session. */
  hasKey: boolean;
  /** The names of the environment variables the configuration uses. */
  variables: string[];
  /** The variables the configuration names and this environment does not have, or has empty. */
  missing: string[];
  /**
   * Why the provider sends a variable of this configuration empty although it is set: the check here,
   * which has the value, would say nothing of the session. `certain` when the provider documents the
   * variable; otherwise it may do so.
   */
  withheld?: { certain: boolean; reason: string };
  /** The values that must never be printed. */
  secrets: string[];
}

/** A question about one message of a session: did the person write it, with this line in it? */
export interface PersonMessageQuery {
  /**
   * The conversation file, as the hook input gives it; refused when it is not the session's. Left out for
   * a session other than the hook's: the provider looks for its file in the conversations folder of `env`.
   */
  transcript?: string;
  session: string;
  /** The message's identifier, as the hook input gives it. */
  message: string;
  /** One line, that must appear whole in the message (the spaces around it do not count). */
  line: string;
  env: NodeJS.ProcessEnv;
}

/**
 * Why a message was not confirmed; a stable code, for the caller to translate.
 * - `path-refused`: the file is outside the provider's conversations, or is not the session's;
 * - `missing`: the file does not exist (yet);
 * - `unreadable`: it could not be read, or has a damaged line on the way to the answer;
 * - `not-found`: no entry has the message's identifier;
 * - `not-person`: the entries that have it were not written by the person, or are a slash command;
 * - `other-session`: the entry says it is of another session;
 * - `unknown-format`: the entry has a shape the adapter does not know;
 * - `line-missing`: the message is the person's, but does not have the whole line.
 *
 * With `not-person` and `line-missing`, the message may not be the one that brought the line: for one sent while
 * the agent works, the hook may get the identifier of the message that started the turn.
 */
export type PersonMessageReason =
  | 'path-refused'
  | 'missing'
  | 'unreadable'
  | 'not-found'
  | 'not-person'
  | 'other-session'
  | 'unknown-format'
  | 'line-missing';

export type PersonMessageAnswer = { confirmed: true } | { confirmed: false; reason: PersonMessageReason };

interface HeadlessBase {
  /** The folder the run works in; the caller starts the program there. */
  dir: string;
  /** Text of the engine, never of an event. */
  prompt: string;
  model: string;
  effort: string;
  /** The provider's permission rules of this run. The project's `allow` may not count: the folder is new, and nobody said it is trusted. */
  allow: readonly string[];
  deny: readonly string[];
  /** Already filtered: the program gets exactly this. */
  env: NodeJS.ProcessEnv;
}

/** A call of the bench: a throwaway folder, no server, no factory hook. */
export interface BenchRequest extends HeadlessBase {
  tools: 'bench';
}

/** A run of the factory with nobody watching (spec 010, data-model.md#headless-run). */
export interface UnattendedRequest extends HeadlessBase {
  /** `station`: what the machine may do. `push`: only the servers' tools, with no shell, file tool or subagent. */
  tools: 'station' | 'push';
  /** A new UUID. */
  session: string;
  usd: number;
  /** The names, in the project's configuration, of the only MCP servers the run connects. */
  servers: readonly string[];
  /** With `hosts`, a shell only inside the provider's sandbox, with no network beyond them. */
  shell: 'none' | { hosts: readonly string[] };
  /** Paths the run cannot read nor change, and paths it cannot change; a relative one is of `dir`. */
  hidden: readonly string[];
  readOnly: readonly string[];
}

export type HeadlessRequest = BenchRequest | UnattendedRequest;

/** The program to start in the request's `dir`, with `input` as its stdin. */
export interface HeadlessCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  input: string;
}

/**
 * Why a run cannot start as asked; a stable code, for the caller to translate.
 * - `hooks-missing`: the project's configuration does not register the factory's hooks for the tools they guard, or
 *   turns hooks off;
 * - `no-limit`: `usd` is not a positive amount;
 * - `push-with-shell`: a push run never has one;
 * - `sandbox-unavailable`: this system has no sandbox for the shell;
 * - `sandbox-widened`: the project's configuration opens the sandbox, or has a key of it the engine does not know;
 * - `server-missing`: the project's configuration does not have one of `servers`;
 * - `path-not-closable`: a path of `hidden` or `readOnly` has characters that a rule reads in another way.
 */
export interface HeadlessRefusal {
  refused: 'hooks-missing' | 'no-limit' | 'push-with-shell' | 'sandbox-unavailable' | 'sandbox-widened' | 'server-missing' | 'path-not-closable';
}

export interface HeadlessResult {
  /** The agent's last answer. */
  text: string;
  /** The provider's estimate; absent when the output does not say it, which is not the same as zero. */
  costUsd?: number;
  /** The tools whose calls were refused, one entry per call. */
  denied: string[];
  /**
   * Absent only when the output says the run ended well. `budget`: the run's own limit; `usage-limit`: the
   * provider refuses requests for now, as when the plan's allowance ends; `unreadable`: not a result.
   */
  error?: { reason: 'budget' | 'usage-limit' | 'failed' | 'unreadable'; detail: string };
}

/**
 * O que depende do provedor de agente (o Claude Code hoje), no mesmo formato do adaptador do
 * tracker. O motor pede em termos da fábrica; o adaptador traduz. Começa pequeno: só o que o
 * código já usa.
 */
export interface ProviderAdapter {
  /** The file of a subagent the factory generates (e.g. an inspector), relative to the project root. */
  agentFile(name: string): string;
  /** The project's files that hold the provider's guards, as path patterns (spec 009, contracts/guards.md). */
  readonly guardFiles: readonly string[];
  /** O arquivo de configuração do agente em que ficam os hooks, relativo à raiz do projeto. */
  readonly settingsFile: string;
  /**
   * A chamada que o provedor faria ao hook da fábrica antes da ferramenta `tool`, lida da
   * configuração gerada no projeto, com a entrada de uma chamada na sessão `session`; `null` quando
   * a configuração não registra um hook da fábrica que cubra essa ferramenta.
   */
  toolHookProbe(dir: string, tool: string, session: string): HookProbe | null;
  /**
   * The call the provider would make to the factory hook at the start of a new session, read from the
   * project's generated configuration; `null` when the configuration does not register it.
   */
  sessionHookProbe(dir: string, session: string): HookProbe | null;
  /** The MCP server `name` a session in `dir` would open, or `undefined` when none is configured. */
  mcpServer(dir: string, name: string, env: NodeJS.ProcessEnv): McpServerConfig | undefined;
  /**
   * The permission rules that refuse a shell command that runs any of `commands` (a program and its
   * subcommand, `gh issue`), also by its path, through another program (`bash -c`) and with the Windows
   * `.exe`; not one that only quotes it. The provider matches them as text: a defense in depth, not a
   * boundary.
   */
  shellDenyRules(commands: readonly string[]): string[];
  /** The permission rules over the text of a shell command, `*` being anything; for whoever writes the pattern. */
  shellTextRules(texts: readonly string[]): string[];
  /** The tools that run a command of a shell. */
  readonly shellTools: readonly string[];
  /** The tools that change a file. */
  readonly editTools: readonly string[];
  /** The command of a call to a shell tool, and the shell that reads it; `undefined` without one. */
  shellCommand(tool: string, input: unknown): { text: string; dialect: 'posix' | 'powershell' } | undefined;
  /** The input of that call with another command, and the rest as it was. */
  withShellCommand(input: unknown, text: string): Record<string, unknown>;
  /** The file a call to an editing tool changes; `undefined` without one. */
  editedFile(tool: string, input: unknown): string | undefined;
  /** The line that, before a command of the shell tool `tool`, takes the variables out of what it inherits. */
  withoutVariablesLine(tool: string, names: readonly string[]): string;
  /** The permission rules that let that line pass alone and refuse the commands that read one of the variables. */
  variableRules(names: readonly string[]): { allow: string[]; deny: string[] };
  /**
   * Whether the person wrote the message in the main conversation, with the line in it. Never throws:
   * what it cannot confirm comes back with the reason.
   */
  personMessage(query: PersonMessageQuery): PersonMessageAnswer;
  /** Whether the session that starts, by the input of its hook, is a copy of another conversation. */
  isCopy(input: unknown): boolean;
  /** Se o provedor deixaria de rodar a ferramenta com esse resultado do hook. */
  refused(result: HookResult): boolean;
  /** How to ask the installed provider for its version: the program and the arguments. */
  readonly versionCommand: { command: string; args: string[] };
  /**
   * Why the installed version (the output of `versionCommand`) does not protect: before some version,
   * the provider lets the tool run when the hook cannot start (Node missing, for example), and the
   * failure is open (docs/specs/006-multiplataforma/research.md, R1). `null` when it protects or the
   * output cannot be read.
   */
  versionGap(output: string): string | null;
  /** The settings of a session whose shell only reaches these hosts; `mark` is what `scopeGap` finds in it. */
  scopeSettings(hosts: readonly string[], mark: string): Record<string, unknown>;
  /** The command a person starts that session with, `file` being the one with those settings. */
  scopeCommand(file: string): string;
  /**
   * Why the session of a hook, by its environment, does not have that scope: it did not start with the file, or a
   * settings file it also loads opens it. The settings an organization installs are not looked at.
   */
  scopeGap(dir: string, env: NodeJS.ProcessEnv, mark: string): { gap: 'not-started' } | { gap: 'widened'; file: string } | undefined;
  /** The call that starts a run without a session, or why this project or computer cannot give what was asked. */
  headlessRun(request: HeadlessRequest): HeadlessCommand | HeadlessRefusal;
  /** What the output of that program says. Never throws: what is not a result comes back as an error. */
  headlessResult(output: string): HeadlessResult;
  /**
   * Why the installed version (the output of `versionCommand`) does not serve runs without a person; `null`
   * when it does. Unlike `versionGap`, an output that cannot be read is a gap: nobody would see the failure.
   */
  headlessGap(output: string): string | null;
}
