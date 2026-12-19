import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { normalizeEol } from '../config/files.js';

// ignoreBOM: o BOM fica no texto (os .ps1 gerados têm BOM), como no Buffer.toString de antes.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** O conteúdo como texto, ou `undefined` se for binário (tem byte 0 ou não é UTF-8 válido). */
function asText(content: Buffer): string | undefined {
  if (content.includes(0)) return undefined;
  try {
    return UTF8.decode(content);
  } catch {
    return undefined;
  }
}

/**
 * sha256 do texto com fim de linha `\n`. Normalizar evita que um clone com `core.autocrlf` no
 * Windows pareça ter editado os arquivos gerados. Arquivo binário entra byte a byte: decodificar e
 * normalizar faria duas imagens diferentes terem o mesmo hash.
 */
export function sha256Text(content: string | Buffer): string {
  const text = typeof content === 'string' ? content : asText(content);
  if (text === undefined) return createHash('sha256').update(content).digest('hex');
  return createHash('sha256').update(normalizeEol(text), 'utf8').digest('hex');
}

/**
 * Caminhos relativos (com `/`) dos arquivos de uma pasta, em ordem. Ficam de fora `node_modules`,
 * os arquivos e pastas ocultos (que começam com ponto) e os links simbólicos.
 */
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

/**
 * sha256 estável do conteúdo de uma pasta: independe da ordem do disco e do fim de linha.
 * With `files`, only those (relative to `root`) count, e.g. the ones git does not ignore.
 */
export async function hashDir(root: string, files?: readonly string[]): Promise<string> {
  const h = createHash('sha256');
  for (const rel of files ? [...files].sort() : await listFiles(root)) h.update(`${rel}\0${sha256Text(await readFile(join(root, rel)))}\n`);
  return h.digest('hex');
}
