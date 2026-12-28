import { FIND_RUNNER, runnerKind } from '../util/shell-runners.js';
import { type Piece, readShell, type ShellDialect, type Word } from './shell-reader.js';

/**
 * What a shell command does to the repository and to the forge, from its text alone
 * (docs/specs/009-repository-forge/contracts/guards.md, "Shell"). A pure function: it runs nothing and reads
 * no file. It sees the command, not what a program does inside (`npm test` may push), and is not a
 * boundary against somebody who hides a command on purpose (research.md, R5).
 *
 * The arguments of a known program are data: `git commit -m "then git push"` is a commit.
 */

export type { ShellDialect } from './shell-reader.js';

/**
 * - `read`: no effect outside the working tree, or nothing to do with git or the forge;
 * - `local`: changes this computer's repository;
 * - `remote`: may write to a remote or to the forge;
 * - `unknown`: the guard cannot tell.
 */
export type ShellAnswer = 'read' | 'local' | 'unknown' | 'remote';

/** The forge's command line, from its adapter (`shell`): what is not one of `reads` is a write. */
export interface ForgeShell {
  program: string;
  /** Subcommands, as `change view`. */
  reads: readonly string[];
}

/** What the guard looks for besides git. */
export interface Watched {
  forge?: ForgeShell;
  /** Commands of the tracker refused wherever they run, by program and subcommand (`gh issue`). */
  denied?: readonly string[];
}

export interface CommandReading {
  answer: ShellAnswer;
  /** The first of the denied commands it runs. */
  denied?: string;
}

interface Context {
  dialect: ShellDialect;
  forge: ForgeShell | undefined;
  denied: readonly string[];
  depth: number;
  /** The same object for the whole command, and for the ones inside it. */
  found: { denied?: string };
}

/** From the mildest to the worst: the worst piece decides the command. */
const ORDER: readonly ShellAnswer[] = ['read', 'local', 'unknown', 'remote'];
const worst = (...answers: ShellAnswer[]): ShellAnswer => answers.reduce((a, b) => (ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a), 'read');

export function shellAnswer(text: string, dialect: ShellDialect, forge?: ForgeShell): ShellAnswer {
  return readCommand(text, dialect, forge ? { forge } : {}).answer;
}

/** The answer, and whether the command runs one of the denied ones, by the same reading. */
export function readCommand(text: string, dialect: ShellDialect, { forge, denied = [] }: Watched): CommandReading {
  const found: Context['found'] = {};
  const answer = readText(text, { dialect, forge, denied, depth: 0, found });
  return { answer, ...found };
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether the text has the program's name as a word: with a space, a quote, a separator, a slash or an end
 * on each side, with or without `.exe` (`.gitignore` and `git+https://` are not it). Also after `=`, since
 * `g=git; $g push` runs it.
 */
export function namesProgram(text: string, program: string): boolean {
  return new RegExp(`(?:^|[\\s"'\`;&|(){}<>/\\\\=])${escapeRegex(program)}(?:\\.exe)?(?=$|[\\s"'\`;&|(){}<>/\\\\])`, 'i').test(text);
}

function readText(text: string, ctx: Context): ShellAnswer {
  const { pieces, broken } = readShell(text, ctx.dialect, ctx.depth);
  return worst(broken ? 'unknown' : 'read', ...pieces.map((piece) => pieceAnswer(piece, ctx)));
}

// Variables

/** Variables of git that make a read run another program or go elsewhere, minus three harmless values. */
const HARMLESS: Readonly<Record<string, string>> = { GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' };

function changesGit(name: string, value: string): boolean {
  const upper = name.toUpperCase();
  return (upper.startsWith('GIT_') || upper === 'PAGER') && HARMLESS[upper] !== value;
}

const ASSIGNMENT = /^([A-Za-z_]\w*)(?:\[[^\]]*\])?\+?=([^]*)$/;
/** Programs that set the variables in their arguments (`export X=1`, `Set-Item Env:X 1`). */
const SETTERS = ['export', 'declare', 'typeset', 'readonly', 'local', 'set', 'setx', 'setenv', 'set-item', 'si', 'new-item', 'ni', 'set-content', 'sc'];

function setsGitVariable(args: Word[]): boolean {
  return args.some(({ value }) => {
    const [, name, set = ''] = /^(?:env:[\\/]*)?([A-Za-z_]\w*)(?:\+?=([^]*))?$/i.exec(value) ?? [];
    return name !== undefined && changesGit(name, set);
  });
}

// One command

/** An argument the text does not show. */
const LATER: Word = { value: '$()', raw: '$()', live: true, pattern: false };

/** Words of the shell's own grammar that come before a command. */
const KEYWORDS = ['if', 'then', 'elif', 'else', 'fi', 'do', 'done', 'while', 'until', 'esac', 'coproc', '!', '{', '}'];
/** The same, when what comes after is a name and a list, not a command (`for x in git push`). */
const HEADERS = ['for', 'case', 'select'];

/** Takes the shell's keywords and the variable assignments out of the front of a command. */
function unwrap(words: Word[]): { rest: Word[]; answer: ShellAnswer } {
  let answer: ShellAnswer = 'read';
  let i = 0;
  for (; i < words.length; i++) {
    const { value, raw } = words[i]!;
    // `function f { git push; }`
    if (raw === 'function') {
      i++;
      continue;
    }
    const [, name, set = ''] = ASSIGNMENT.exec(value) ?? [];
    if (name !== undefined && changesGit(name, set)) answer = 'remote';
    if (name === undefined && !KEYWORDS.includes(raw)) break;
  }
  return { rest: words.slice(i), answer };
}

/** Without folder, without `.exe` and without case. */
const baseName = (path: string): string =>
  path
    .replace(/["']/g, '')
    .split(/[\\/]/)
    .at(-1)!
    .replace(/^[=@]/, '')
    .toLowerCase()
    .replace(/\.(?:exe|cmd|bat|com)$/, '');

const isGit = (name: string): boolean => name === 'git' || name.startsWith('git-');

/**
 * The name of the program. In Bash, `C:\tools\gh.exe` without quotes loses its backslashes, but it is
 * what the agent meant: when the text as written names a program the guard looks for, that one counts.
 */
function programName(word: Word, ctx: Context): string {
  const [name, written] = [baseName(word.value), baseName(word.raw)];
  const special = (n: string): boolean => isGit(n) || n === ctx.forge?.program.toLowerCase() || deniedBy(n, ctx).length > 0 || runnerKind(n) !== undefined;
  return !special(name) && special(written) ? written : name;
}

/** The denied commands of a program, without its name. */
const deniedBy = (program: string, ctx: Context): string[][] =>
  ctx.denied.map((command) => command.toLowerCase().split(' ')).filter(([name]) => name === program).map(([, ...rest]) => rest);

const isOption = (word: Word | undefined): boolean => word !== undefined && word.value.startsWith('-');

/** The places where the subcommand may be: after the options, and after what may be the value of one (`--repo a/b issue`). */
function subcommandPlaces(args: Word[]): number[] {
  const places: number[] = [];
  for (let i = 0; i < args.length; i++) {
    if (isOption(args[i])) continue;
    places.push(i);
    if (!isOption(args[i - 1])) break;
  }
  return places;
}

/** An option before the subcommand does not hide it. */
function noteDenied(name: string, args: Word[], ctx: Context): void {
  const runs = (rest: string[], place: number): boolean => {
    const operands = args.slice(place).filter((a) => !isOption(a));
    return rest.every((part, i) => operands[i]?.value.toLowerCase() === part);
  };
  const places = subcommandPlaces(args);
  const hit = deniedBy(name, ctx).find((rest) => places.some((place) => runs(rest, place)));
  if (hit) ctx.found.denied ??= [name, ...hit].join(' ');
}

function pieceAnswer(piece: Piece, ctx: Context): ShellAnswer {
  if (!piece.assigned.length) return commandAnswer(piece.words, piece, ctx);
  const variables = piece.assigned.filter((name) => /^env:/i.test(name)).map((name) => name.slice(4));
  const value = piece.words.length === 1 && !piece.words[0]!.live ? piece.words[0]!.value : '';
  const answer = variables.some((name) => changesGit(name, value)) ? 'remote' : 'read';
  // `$x = "text"` keeps the text; `$x = git push` runs it.
  const isText = /^["'@]/.test(piece.words[0]?.raw ?? '');
  return worst(answer, isText ? 'read' : commandAnswer(piece.words, piece, ctx));
}

function commandAnswer(words: Word[], piece: Piece, ctx: Context): ShellAnswer {
  const { rest, answer } = unwrap(words);
  const [program, ...args] = rest;
  return program ? worst(answer, programAnswer(program, piece.open ? [...args, LATER] : args, piece, ctx)) : answer;
}

function programAnswer(program: Word, args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  const name = programName(program, ctx);
  // In PowerShell a variable is a value: it only names a program after `&` or `.`.
  if (ctx.dialect === 'powershell' && program.raw.startsWith('$') && !piece.called) return otherAnswer(name, args, piece, ctx);
  if (isComputed(program, name)) return 'unknown';
  noteDenied(name, args, ctx);
  if (isGit(name)) return gitAnswer(name === 'git' ? args : [{ ...program, value: name.slice('git-'.length) }, ...args]);
  if (ctx.forge && name === ctx.forge.program.toLowerCase()) return forgeAnswer(args, ctx.forge);
  return runnerAnswer(name, args, piece, ctx) ?? otherAnswer(name, args, piece, ctx);
}

/** The name of the program is only known when the command runs: `$x push`, `gi? push`. */
function isComputed(program: Word, name: string): boolean {
  return (program.live && name.includes('$')) || (program.pattern && !['[', '[[', '?'].includes(program.value));
}

// Git

type GitRule = (args: Word[]) => ShellAnswer;

/** The options of a subcommand that can only list, and what may come with them. */
interface Listing {
  /** Short options without a value, one letter each. */
  short: string;
  /** Long options without a separate value; with `=value` they are the same. */
  long: string[];
  /** Options whose value is the next argument. */
  valued: string[];
  /** Options that make it list even with an argument: `git branch --list x`. */
  filters: string[];
}

const LISTING_LONG = ['--column', '--no-column', '--color', '--no-color', '--ignore-case', '--omit-empty'];
const LISTING_FILTERS = ['-l', '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at'];
const BRANCH: Listing = {
  short: 'arvli',
  long: [...LISTING_LONG, ...LISTING_FILTERS, '--all', '--remotes', '--verbose', '--show-current', '--abbrev', '--no-abbrev'],
  valued: ['--sort', '--format'],
  filters: LISTING_FILTERS,
};
const TAG: Listing = { short: 'lin', long: [...LISTING_LONG, ...LISTING_FILTERS], valued: ['--sort', '--format'], filters: [...LISTING_FILTERS, '-n'] };
const CONFIG_READS = ['-l', '--list', '--get', '--get-all', '--get-regexp', '--get-urlmatch', '--get-color', '--get-colorbool'];
const CONFIG: Listing = {
  short: 'lz',
  long: [
    ...CONFIG_READS,
    ...['--global', '--system', '--local', '--worktree', '--includes', '--no-includes', '--null', '--name-only', '--show-origin', '--show-scope', '--show-names'],
    ...['--bool', '--int', '--bool-or-int', '--bool-or-str', '--path', '--expiry-date', '--all', '--regexp'],
  ],
  valued: ['-f', '--file', '--blob', '--type', '--default', '--value', '--url'],
  filters: CONFIG_READS,
};

/** The arguments and the listing options, or `null` with an option the list does not have. */
function listing(args: Word[], known: Listing): { operands: Word[]; filtered: boolean } | null {
  const operands: Word[] = [];
  let filtered = false;
  for (let i = 0; i < args.length; i++) {
    const option = args[i]!.value.replace(/^(--[^=]+)=[^]*$/, '$1');
    if (!option.startsWith('-')) operands.push(args[i]!);
    else if (known.valued.includes(option)) i += args[i]!.value.includes('=') ? 0 : 1;
    else if (!known.long.includes(option) && !isShort(option, known.short)) return null;
    filtered ||= known.filters.includes(option.replace(/^(-n)\d+$/, '$1')) || (/^-\w*l/.test(option) && known.filters.includes('-l'));
  }
  return { operands, filtered };
}

const isShort = (option: string, letters: string): boolean => new RegExp(`^-[${letters}]+\\d*$`).test(option);

/** `branch` and `tag`: without a filter, an argument is the name of a new one. */
const listsOnly =
  (known: Listing): GitRule =>
  (args) => {
    const found = listing(args, known);
    return found && (found.filtered || !found.operands.length) ? 'read' : 'local';
  };

/** `git config user.name` reads, and `git config user.name x` writes. */
const configRule: GitRule = (args) => {
  const [verb, ...rest] = args;
  if (verb && ['get', 'list'].includes(verb.value)) return listing(rest, CONFIG) ? 'read' : 'local';
  const found = listing(args, CONFIG);
  if (!found) return 'local';
  if (found.filtered) return 'read';
  const [key, ...more] = found.operands;
  return key && !more.length && !key.live && key.value.includes('.') ? 'read' : 'local';
};

/** Subcommands with verbs of their own: `git stash list`. */
const verbs =
  (reads: string[], alone: ShellAnswer = 'local'): GitRule =>
  (args) => {
    const verb = args.find((a) => !['-v', '--verbose'].includes(a.value));
    if (!verb) return alone;
    return !verb.live && reads.includes(verb.value) ? 'read' : 'local';
  };

/** Options that make a subcommand run another program, for the same reason as `git -c`. */
const RUNS_PROGRAM: Readonly<Record<string, RegExp>> = {
  // `-O` alone or among other letters, not the value of `-e`, `-f`, `-A`, `-B`, `-C` or `-m`.
  grep: /^(?:-[^-efABCm]*O|--op)/,
  rebase: /^(?:-[^-]*x|--ex)/,
  clone: /^(?:-[^-]*[uc]|--up|--conf|ext::)/,
  fetch: /^(?:--upl|ext::)/,
  pull: /^(?:--upl|ext::)/,
};

const GIT_READS = [
  ...['status', 'diff', 'log', 'show', 'blame', 'grep', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file', 'merge-base'],
  ...['describe', 'shortlog', 'for-each-ref', 'check-ignore', 'version', 'help'],
  // They touch the working tree, like an edit.
  ...['add', 'restore', 'mv', 'rm'],
];
const GIT_LOCALS = [
  ...['commit', 'merge', 'rebase', 'reset', 'checkout', 'switch', 'cherry-pick', 'revert', 'fetch', 'pull', 'clean', 'init', 'clone'],
  ...['apply', 'am', 'update-ref'],
];
const GIT_RULES = new Map<string, GitRule>([
  ...GIT_READS.map((name): [string, GitRule] => [name, () => 'read']),
  ...GIT_LOCALS.map((name): [string, GitRule] => [name, () => 'local']),
  ['branch', listsOnly(BRANCH)],
  ['tag', listsOnly(TAG)],
  ['config', configRule],
  ['remote', verbs(['show', 'get-url'], 'read')],
  ['stash', verbs(['list', 'show'])],
  ['worktree', verbs(['list'])],
]);

/** Options before the subcommand. One that is in neither list (`-c`, `--exec-path`) is `remote`. */
const GIT_VALUED = ['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--attr-source'];
const GIT_FLAGS = [
  ...['-p', '--paginate', '-P', '--no-pager', '--bare', '--no-replace-objects', '--no-optional-locks', '--no-lazy-fetch', '--no-advice'],
  ...['--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs'],
];
/** What git itself turns into `git version` and `git help`. */
const GIT_INFO = ['-v', '--version', '-h', '--help'];

/** How many arguments a global option takes, itself included; 0 when it is not known. */
function globalWidth(value: string): number {
  if (GIT_VALUED.includes(value)) return 2;
  const known = GIT_FLAGS.includes(value) || GIT_VALUED.some((option) => option.startsWith('--') && value.startsWith(`${option}=`));
  return known ? 1 : 0;
}

function gitAnswer(args: Word[]): ShellAnswer {
  let i = 0;
  while (args[i]?.value.startsWith('-')) {
    const { value } = args[i]!;
    if (GIT_INFO.includes(value)) return 'read';
    const width = globalWidth(value);
    if (!width) return 'remote';
    i += width;
  }
  return subcommandAnswer(args[i]?.value ?? '', args.slice(i + 1));
}

function subcommandAnswer(name: string, args: Word[]): ShellAnswer {
  const rule = GIT_RULES.get(name);
  if (!rule) return 'remote';
  const end = args.findIndex((a) => a.value === '--');
  const flags = end < 0 ? args : args.slice(0, end);
  return flags.some((a) => RUNS_PROGRAM[name]?.test(a.value)) ? 'remote' : rule(args);
}

// The forge

function forgeAnswer(args: Word[], forge: ForgeShell): ShellAnswer {
  const isRead = forge.reads.some((read) => read.split(' ').every((part, i) => args[i]?.value === part && !args[i].live));
  return isRead ? 'read' : 'remote';
}

// Programs that run others

/** The options of a program that runs the rest of its arguments, up to the command. */
interface PrefixOptions {
  /** Letters of the options without a value, and of the ones with it. */
  flags: string;
  valued: string;
  long: string[];
  longValued: string[];
  /** Arguments of its own before the command (the time of `timeout`). */
  operands: number;
}

const options = (flags: string, valued = '', long: string[] = [], longValued: string[] = [], operands = 0): PrefixOptions => ({ flags, valued, long, longValued, operands });

/** `time`, `timeout`, `nice` and `command` are not in the shared list: the provider takes them out itself before it compares a rule. */
const PREFIXES: Readonly<Record<string, PrefixOptions>> = {
  sudo: options('AbBEeHiKklnPSsv', 'ughpCrtTUDR', ['--background', '--preserve-env', '--set-home', '--login', '--non-interactive', '--stdin', '--shell'], ['--user', '--group', '--host', '--prompt', '--chdir', '--chroot']),
  env: options('i0v', 'uC', ['--ignore-environment', '--null', '--debug'], ['--unset', '--chdir']),
  time: options('pvalq', 'fo', ['--portability', '--verbose', '--append', '--quiet'], ['--format', '--output']),
  timeout: options('vfp', 'sk', ['--foreground', '--preserve-status', '--verbose'], ['--signal', '--kill-after'], 1),
  nice: options('0123456789', 'n', [], ['--adjustment']),
  nohup: options(''),
  exec: options('cl', 'a'),
  command: options('p'),
  xargs: options(
    '0rtpxoeil',
    'adEILnPsJRS',
    ['--null', '--no-run-if-empty', '--verbose', '--interactive', '--exit', '--open-tty', '--replace', '--max-lines', '--eof'],
    ['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--process-slot-var'],
  ),
  npx: options('yq', 'p', ['--yes', '--no', '--no-install', '--quiet', '--ignore-existing', '--prefer-offline', '--offline'], ['--package']),
};

/** How many arguments an option takes, itself included; 0 when the guard does not know it. */
function optionWidth(value: string, known: PrefixOptions): number {
  if (value.startsWith('--')) {
    const [name = '', set] = value.split('=');
    if (known.longValued.includes(name)) return set === undefined ? 2 : 1;
    return known.long.includes(name) ? 1 : 0;
  }
  const letters = value.slice(1);
  const at = [...letters].findIndex((c) => !known.flags.includes(c));
  if (at < 0) return 1;
  if (!known.valued.includes(letters[at]!)) return 0;
  return at === letters.length - 1 ? 2 : 1;
}

/** The command after the options of a program that runs it, or `null` with an option the guard does not know. */
function afterOptions(args: Word[], known: PrefixOptions): Word[] | null {
  let i = 0;
  while (args[i]?.value.startsWith('-')) {
    if (args[i]!.value === '--') {
      i++;
      break;
    }
    const width = optionWidth(args[i]!.value, known);
    if (!width) return null;
    i += width;
  }
  return args.slice(i + known.operands);
}

/** `xargs` adds arguments the text does not have, at the end or in place of the text of `-I`. */
function withLaterArguments(args: Word[], command: Word[]): Word[] {
  if (!command.length) return command;
  const own = args.slice(0, args.length - command.length).map((a) => a.value);
  const at = own.findIndex((v) => /^-(?:I|i|J|-replace)/.test(v));
  const attached = at < 0 ? '' : own[at]!.replace(/^(?:--replace=?|-[IiJ])/, '');
  const mark = attached || (own[at] === '-I' || own[at] === '-J' ? own[at + 1] : '') || '{}';
  return at < 0 ? [...command, LATER] : command.map((w) => (w.value.includes(mark) ? { ...w, value: w.value.replaceAll(mark, '$()'), live: true } : w));
}

function prefixAnswer(name: string, args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  // `command -v git` only says where it is.
  if (name === 'command' && /^-[vV]/.test(args[0]?.value ?? '')) return 'read';
  const command = afterOptions(args, PREFIXES[name]!);
  if (!command) return 'unknown';
  return commandAnswer(name === 'xargs' ? withLaterArguments(args, command) : command, piece, ctx);
}

function runnerAnswer(name: string, args: Word[], piece: Piece, ctx: Context): ShellAnswer | undefined {
  if (Object.hasOwn(PREFIXES, name)) return prefixAnswer(name, args, piece, ctx);
  if (name === '.' || name === 'source') return sourceAnswer(args, piece, ctx);
  const kind = runnerKind(name);
  if (kind === 'script') return worst(piece.inlineInput ? 'unknown' : 'read', scriptAnswer(name, args, piece, ctx));
  return kind && 'unknown';
}

/** `. script.sh`, and in PowerShell `. git push`, the same as `& git push`. */
function sourceAnswer(args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  if (!args[0] || args[0].live) return 'unknown';
  return ctx.dialect === 'powershell' ? commandAnswer(args, { ...piece, called: true }, ctx) : otherAnswer('.', args, piece, ctx);
}

/** The text of a command given as an argument. With a part only known when it runs, it may be any command. */
function innerAnswer(script: Word[], dialect: ShellDialect, ctx: Context): ShellAnswer {
  const text = script.map((w) => w.value).join(' ');
  if (text.trim() === '' || text.trim() === '-') return 'unknown';
  return worst(script.some((w) => w.live) ? 'unknown' : 'read', readText(text, { ...ctx, dialect, depth: ctx.depth + 1 }));
}

function scriptAnswer(name: string, args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  if (name === 'cmd') return cmdAnswer(args, ctx);
  if (name === 'powershell' || name === 'pwsh') return powershellAnswer(args, piece, ctx);
  return posixShellAnswer(args, piece, ctx);
}

const SHELL_FLAGS = ['--login', '--norc', '--noprofile', '--posix', '--verbose', '--restricted'];

/** How many arguments an option of a Unix shell takes, itself included; 0 for one after which the guard cannot tell what runs (`-s`, `--rcfile`). */
function shellWidth(value: string): number {
  if (value.startsWith('--')) return SHELL_FLAGS.includes(value) ? 1 : 0;
  if (!/^[-+][a-z]+$/i.test(value) || value.includes('s')) return 0;
  return /o$/i.test(value) ? 2 : 1;
}

/** `bash -c "..."`, `bash -lc "..."`, `bash script.sh`; without any, it runs what comes in the input. */
function posixShellAnswer(args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  let isText = false;
  let i = 0;
  while (/^[-+]./.test(args[i]?.value ?? '')) {
    const { value } = args[i]!;
    const width = value === '--' ? 1 : shellWidth(value);
    if (!width) return 'unknown';
    i += width;
    if (value === '--') break;
    isText ||= !value.startsWith('--') && value.includes('c');
  }
  return operandAnswer(args[i], isText, args, piece, ctx);
}

/** The first argument of a Unix shell after the options: the text of a command (`-c`) or a file. */
function operandAnswer(operand: Word | undefined, isText: boolean, args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  if (!operand) return 'unknown';
  if (isText) return innerAnswer([operand], 'posix', ctx);
  return operand.live || operand.value === '-' ? 'unknown' : otherAnswer('', args, piece, ctx);
}

/** `cmd /d /c ...`, also with the text glued to the option (`/c"git push"`) and with the `//c` of Git Bash. */
function cmdAnswer(args: Word[], ctx: Context): ShellAnswer {
  const at = args.findIndex((a) => /^\/{1,2}[ck]/i.test(a.value));
  if (at < 0 || args.slice(0, at).some((a) => !/^\/{1,2}[a-z](?::\w+)?$/i.test(a.value))) return 'unknown';
  const glued = { ...args[at]!, value: args[at]!.value.replace(/^\/{1,2}[ck]/i, '') };
  return innerAnswer([glued, ...args.slice(at + 1)], 'cmd', ctx);
}

const PS_FLAG = /^(?:nop\w*|noni\w*|nol\w*|noe\w*|sta|mta|l|login)$/;
const PS_VALUED = /^(?:ex\w*|ep|w\w*|v\w*|i\w*|o\w*|config\w*|settings\w*|cus\w*)$/;

/** Any beginning of `-Command`, and `-CommandWithArgs`: what comes next is the command. */
const isCommandOption = (option: string): boolean => 'command'.startsWith(option) || option === 'cwa' || option === 'commandwithargs';

/** `powershell -NoProfile -Command ...`: options by any beginning of their name; `-EncodedCommand` is not read. */
function powershellAnswer(args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  for (let i = 0; i < args.length; i++) {
    const option = /^[-\u2013-\u2015/](\w+)$/.exec(args[i]!.value.toLowerCase())?.[1];
    if (option === undefined) return innerAnswer(args.slice(i), 'powershell', ctx);
    if (isCommandOption(option)) return innerAnswer(args.slice(i + 1), 'powershell', ctx);
    if ('file'.startsWith(option)) return args[i + 1]?.live ? 'unknown' : otherAnswer('', args, piece, ctx);
    if (PS_VALUED.test(option)) i++;
    else if (!PS_FLAG.test(option)) return 'unknown';
  }
  return 'unknown';
}

// Any other program

/** Programs that run no other: what they get is data. */
const DATA_PROGRAMS = [
  ...['cat', 'cd', 'cut', 'echo', 'grep', 'head', 'ls', 'printf', 'pwd', 'rg', 'tail', 'test', '[', '[[', 'wc'],
  ...['get-content', 'get-childitem', 'select-string', 'write-output'],
];
/** Options of `rg` that run a program for each file, or for the name of the computer. */
const RG_RUNS = /^--(?:pre|hostname-bin)(?:=|$)/;
/** PowerShell's ways to run a text, or to set a variable, that are not a command. */
const PS_CALL = /\.invoke\w*$|\]::(?:create|setenvironmentvariable)$/;

function runsAnother(name: string, args: Word[]): boolean {
  if (name === 'rg') return args.some((a) => RG_RUNS.test(a.value));
  if (name === FIND_RUNNER.program) return args.some((a) => a.value.startsWith(FIND_RUNNER.option) || a.value.startsWith('-ok'));
  return PS_CALL.test(name);
}

function otherAnswer(name: string, args: Word[], piece: Piece, ctx: Context): ShellAnswer {
  if (SETTERS.includes(name) && setsGitVariable(args)) return 'remote';
  if (runsAnother(name, args)) return 'unknown';
  if (DATA_PROGRAMS.includes(name) || HEADERS.includes(name)) return 'read';
  // It may run its arguments: as written, and as they are without the quotes (`g"i"t push`).
  const text = `${piece.text}\n${piece.words.map((w) => w.value).join(' ')}`;
  return ['git', ...(ctx.forge ? [ctx.forge.program] : [])].some((program) => namesProgram(text, program)) ? 'unknown' : 'read';
}
