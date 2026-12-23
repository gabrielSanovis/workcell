import { execFile, spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { LoadDeps } from '../factory.js';
import { t } from '../i18n/index.js';
import type { GitRunner } from '../packs/packs.js';
import { remoteFetcher, type Runner } from '../preset/remote.js';

export interface CommandDeps {
  out: (text: string) => void;
  err: (text: string) => void;
  git: GitRunner;
  cacheDir: string;
  motorVersion: string;
  /**
   * Folder of the running engine's package (the one with its package.json). The doctor uses it to tell
   * a working tree or another install from the project's own `node_modules/workcell`. Without it (tests
   * that do not care), the doctor compares versions only.
   */
  engineRoot?: string;
  /** Ambiente passado aos scripts (doctor); sem ele, o do processo. */
  env?: NodeJS.ProcessEnv;
  /** Outros programas (npm, tar, claude); sem ele, os de verdade. */
  run?: Runner;
  /** HTTP for the target's MCP server (doctor); without it, the real one. */
  fetch?: typeof fetch;
}

/**
 * Programas de verdade. No Windows, `npm` e `claude` são .cmd e só rodam pelo shell: a linha vai
 * montada, com cada argumento entre aspas quando precisa, e textos longos (o prompt do `claude -p`)
 * vão pelo stdin. Os argumentos são do motor (nomes de ferramenta, modelo, versão), nunca da issue.
 */
export const realRun: Runner = (cmd, args, cwd, input, env) =>
  new Promise((done, fail) => {
    const win = process.platform === 'win32' && cmd !== 'tar';
    const line = [cmd, ...args.map((a) => (/[\s"&|<>^,]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a))].join(' ');
    const child = win ? spawn(line, { cwd, env, shell: true, stdio: ['pipe', 'pipe', 'pipe'] }) : spawn(cmd, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? done(out) : fail(new Error(t('commands.context.exited', { cmd, code: String(code), detail: err.trim() || out.trim() })))));
    child.stdin.end(input ?? '');
  });

/** Como o motor obtém o preset: pasta local, feed ou git (FR-002b). */
export function loadDeps(opts: CommandOptions, deps: CommandDeps): LoadDeps {
  return { motorVersion: deps.motorVersion, remote: remoteFetcher({ git: deps.git, run: deps.run ?? realRun, cacheDir: deps.cacheDir, projectRoot: opts.dir }) };
}

export interface CommandOptions {
  dir: string;
  json: boolean;
  check: boolean;
  /** Arquivo de saída (installer). */
  out?: string;
  /** O que o comando recebe: pacote ou `preset` (update), estação (bench). */
  target?: string;
  /** Versão pedida (update). */
  to?: string;
  /** Máquina a testar (bench); sem ela, a da configuração. */
  machine?: string;
  /** Rodadas por caso (bench). */
  runs?: number;
  /** Versão anterior do preset, como em preset.uses (preset-check). */
  previous?: string;
  /** Pacote a baixar de novo, aceitando outro commit na mesma tag (update). */
  refreshPack?: string;
}

const run = promisify(execFile);

/** `git` de verdade, sem prompt de credencial: quem configura já está autenticado (R5). */
export const realGit: GitRunner = async (args, cwd) => {
  const { stdout } = await run('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
};

/** Cache de pacotes de skills do usuário, fora de qualquer repositório. */
export function defaultCacheDir(env: Readonly<Record<string, string | undefined>>, home = homedir()): string {
  const base = env.LOCALAPPDATA ?? env.XDG_CACHE_HOME ?? join(home, '.cache');
  return join(base, 'workcell', 'packs');
}
