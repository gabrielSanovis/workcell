import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { gitProgram } from '../util/git-program.js';
import { RepoError } from './error.js';

/**
 * Runs the installed git: always an argument list, never a shell, without the key variables of the
 * targets and without any question to the person (spec 009, contracts/repository-server.md#running-git).
 */

/** Variables that point git at another repository or index: a git hook that started this process would leave them set. */
const REPOSITORY_VARIABLES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX', 'GIT_LITERAL_PATHSPECS'];
/** With no terminal to answer, a question would only hang: a missing credential has to be an error. */
const NO_QUESTIONS = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never' };
const MAX_OUTPUT = 256 * 1024 * 1024;
const MAX_MESSAGE = 2000;
/** A shorter value would be found by chance in any text. */
const MIN_KEY_LENGTH = 8;

export const LOCAL_MS = 60_000;
/** The network, and a commit, which runs the project's own hooks. */
export const LONG_MS = 600_000;

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface GitOptions {
  input?: string;
  timeoutMs?: number;
}

export interface Git {
  /** Runs and gives the answer, whatever the exit code. */
  try: (args: readonly string[], opts?: GitOptions) => Promise<GitResult>;
  /** Runs and gives the output; another exit code is `repo.git`, with git's message cleaned. */
  run: (args: readonly string[], opts?: GitOptions) => Promise<string>;
  /** Takes credentials out of a text. */
  clean: (text: string) => string;
  /** The values of the key variables this process has. */
  keyValues: readonly string[];
}

function without(env: NodeJS.ProcessEnv, names: readonly string[]): NodeJS.ProcessEnv {
  // On Windows the name of a variable has no case.
  const drop = new Set(names.map((n) => n.toUpperCase()));
  return Object.fromEntries(Object.entries(env).filter(([name]) => !drop.has(name.toUpperCase())));
}

/** The user and the password of an address, and any value of a key variable, never leave this process. */
export function cleaner(keyValues: readonly string[]): (text: string) => string {
  return (text) => keyValues.reduce((all, value) => all.replaceAll(value, '***'), text).replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1');
}

/**
 * Stops git and what it started: the program that talks to the network is another process, and alone it could
 * finish a push after the answer said that it failed.
 */
function stopTree(child: ChildProcess, then: () => void): void {
  const { pid } = child;
  if (pid === undefined) return then();
  if (process.platform === 'win32') {
    const killer = spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => (child.kill(), then()));
    killer.on('close', then);
    return;
  }
  try {
    // git leads a group of its own (`detached`).
    process.kill(-pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  then();
}

function start(program: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, { input, timeoutMs = LOCAL_MS }: GitOptions): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { cwd, env, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    // Answers at once, and does not wait for a helper of git that kept the output open.
    let stopped = '';
    const stop = (why: string): void => {
      if (stopped !== '') return;
      stopped = why;
      stopTree(child, () => {
        child.stdout.destroy();
        child.stderr.destroy();
        done(null);
      });
    };
    const timer = setTimeout(() => stop(`git ${args.find((a) => !a.startsWith('-')) ?? ''}: no answer in ${timeoutMs / 1000} s`), timeoutMs);
    const done = (code: number | null, why = stopped): void => {
      clearTimeout(timer);
      resolve({ code: why === '' ? code : null, stdout: Buffer.concat(out).toString('utf8'), stderr: why || Buffer.concat(err).toString('utf8') });
    };
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) stop('the output of git is too large');
      else out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', (e) => done(null, e.message));
    child.on('close', (code) => done(code));
    // git may end before reading its input.
    child.stdin.on('error', () => undefined);
    child.stdin.end(input ?? '');
  });
}

export function createGit(cwd: string, env: NodeJS.ProcessEnv, keyVariables: readonly string[]): Git {
  const names = new Set(keyVariables.map((n) => n.toUpperCase()));
  const keyValues = Object.entries(env).flatMap(([name, value]) => (names.has(name.toUpperCase()) && value !== undefined && value.length >= MIN_KEY_LENGTH ? [value] : []));
  const childEnv = { ...without(env, [...keyVariables, ...REPOSITORY_VARIABLES]), ...NO_QUESTIONS };
  const clean = cleaner(keyValues);
  const program = gitProgram(cwd, childEnv);
  // `git replace` can swap the content of a commit for another one: what is checked must be what is sent.
  const run = async (args: readonly string[], opts: GitOptions = {}): Promise<GitResult> =>
    program === undefined ? { code: null, stdout: '', stderr: 'git was not found in PATH' } : start(program, ['--no-replace-objects', '--literal-pathspecs', ...args], cwd, childEnv, opts);
  return {
    clean,
    keyValues,
    try: run,
    run: async (args, opts) => {
      const { code, stdout, stderr } = await run(args, opts);
      if (code === 0) return stdout;
      throw new RepoError('repo.git', { message: clean((stderr.trim() || stdout.trim()).slice(0, MAX_MESSAGE)) });
    },
  };
}

/** The items of a `-z` output. */
export const nulList = (text: string): string[] => text.split('\0').filter((item) => item !== '');
