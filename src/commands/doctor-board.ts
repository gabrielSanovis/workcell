import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { isDeepStrictEqual } from 'node:util';
import { BOARD_BUNDLE, BoardConfigError, readBoardConfig } from '../board/config.js';
import { renderForHook } from '../board/render.js';
import { boardDir } from '../board/store.js';
import type { Diagnostics } from '../config/diagnostics.js';

/**
 * As checagens do board no `workcell doctor` (docs/specs/005-board-local/contracts/cli.md#factory-doctor):
 * o servidor responde, a pasta do board aceita gravação e o `board.mjs` converte o lote como o motor.
 * Rodam o bundle do projeto com o `node` do PATH, como o Claude Code e os hooks fazem.
 */

/** Lote de exemplo com o que todo destino converte: título, ênfase, lista e código. */
export const SAMPLE_LOTE =
  '<write op="add_comment" issue="EXEMPLO-1"><field name="comment"><h2>Exemplo</h2><p>Texto com <strong>ênfase</strong> e <code>código</code>.</p><ul><li>um</li><li>dois</li></ul></field></write>';

const TIMEOUT_MS = 20_000;

async function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} não respondeu em ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** O servidor do board inicia por stdio, responde ao `initialize` e lista as ferramentas. */
async function serverAnswers(dir: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const transport = new StdioClientTransport({ command: 'node', args: [BOARD_BUNDLE, 'serve'], cwd: dir, env: env as Record<string, string>, stderr: 'pipe' });
  const client = new Client({ name: 'factory-doctor', version: '1' });
  try {
    await withTimeout(client.connect(transport), 'o servidor do board');
    const { tools } = await withTimeout(client.listTools(), 'o servidor do board');
    return tools.some((t) => t.name === 'open_board') ? undefined : 'o servidor respondeu sem a ferramenta open_board';
  } catch (e) {
    return (e as Error).message;
  } finally {
    await client.close().catch(() => {});
  }
}

/** A pasta do board deste computador existe, ou pode ser criada, e aceita gravação. */
async function folderWritable(factory: string, env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const dir = boardDir(factory, env);
  const probe = join(dir, `.doctor-${process.pid}`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(probe, 'ok');
    await rm(probe, { force: true });
    return undefined;
  } catch (e) {
    return `${dir}: ${(e as Error).message}`;
  }
}

/** O `board.mjs` do projeto converte o lote de exemplo igual a este motor, para cada destino. */
function conversionMatches(dir: string, env: NodeJS.ProcessEnv, expected: unknown): string | undefined {
  const r = spawnSync('node', [BOARD_BUNDLE, 'render'], { cwd: dir, env, input: JSON.stringify({ lote: SAMPLE_LOTE }), encoding: 'utf8', timeout: TIMEOUT_MS });
  if (r.error) return r.error.message;
  let got: unknown;
  try {
    got = JSON.parse(r.stdout);
  } catch {
    return `o render não devolveu JSON (${(r.stderr || r.stdout).trim().split('\n')[0] ?? 'sem saída'})`;
  }
  return isDeepStrictEqual(got, expected) ? undefined : `o render devolveu ${JSON.stringify(got)}; o esperado era ${JSON.stringify(expected)}`;
}

export async function checkBoard(dir: string, env: NodeJS.ProcessEnv, diag: Diagnostics): Promise<void> {
  if (!existsSync(join(dir, BOARD_BUNDLE))) {
    diag.error(BOARD_BUNDLE, '', 'board-not-starting', 'o projeto não tem o board.mjs: rode workcell apply e commite o resultado');
    return;
  }
  let config;
  try {
    config = await readBoardConfig(dir);
  } catch (e) {
    if (!(e instanceof BoardConfigError)) throw e;
    diag.error(BOARD_BUNDLE, '', 'board-not-starting', e.message);
    return;
  }
  const childEnv = { ...env, CLAUDE_PROJECT_DIR: dir };
  const server = await serverAnswers(dir, childEnv);
  if (server) diag.error(BOARD_BUNDLE, '', 'board-not-starting', `o servidor do board não abriu (${server}): /factory não mostra o board. Confira o Node 24 e rode workcell apply`);
  const folder = await folderWritable(config.factory, env);
  if (folder) diag.error('board local', '', 'board-folder-not-writable', `a pasta do board não aceita gravação (${folder}): as estações não gravam o lote`);
  const conversion = conversionMatches(dir, childEnv, renderForHook(SAMPLE_LOTE, config.manifest));
  if (conversion) diag.error(BOARD_BUNDLE, '', 'conversion-mismatch', `a conversão do lote não bate com a do motor (${conversion}): rode workcell apply com a versão atual da fábrica`);
}
