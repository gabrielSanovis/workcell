import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeEol } from '../config/files.js';

/**
 * sha256 do texto com fim de linha `\n`. Normalizar evita que um clone com `core.autocrlf` no
 * Windows pareça ter editado os arquivos gerados.
 */
export function sha256Text(content: string | Buffer): string {
  const text = typeof content === 'string' ? content : content.toString('utf8');
  return createHash('sha256').update(normalizeEol(text), 'utf8').digest('hex');
}

/** Caminhos relativos (com `/`) dos arquivos de uma pasta, em ordem, sem `node_modules` nem ocultos. */
export async function listFiles(root: string, sub = ''): Promise<string[]> {
  const entries = await readdir(join(root, sub), { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(root, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** sha256 estável do conteúdo de uma pasta: independe da ordem do disco e do fim de linha. */
export async function hashDir(root: string): Promise<string> {
  const h = createHash('sha256');
  for (const rel of await listFiles(root)) h.update(`${rel}\0${sha256Text(await readFile(join(root, rel)))}\n`);
  return h.digest('hex');
}
