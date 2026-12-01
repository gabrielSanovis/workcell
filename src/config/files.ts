import { parseDocument } from 'yaml';

/** Erro de sintaxe num arquivo de configuração, com a linha (1 em diante) quando se sabe. */
export class FileFormatError extends Error {
  constructor(
    readonly file: string,
    readonly line: number | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'FileFormatError';
  }
}

export function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function parseYamlText(text: string, file: string, lineOffset = 0): unknown {
  const doc = parseDocument(normalizeEol(text), { uniqueKeys: true, prettyErrors: true });
  const [first] = doc.errors;
  if (first) {
    const line = first.linePos?.[0]?.line;
    const at = line === undefined ? undefined : line + lineOffset;
    throw new FileFormatError(file, at, `YAML inválido${at === undefined ? '' : ` na linha ${at}`}: ${first.message.split('\n')[0]?.replace(/ at line \d+, column \d+:?$/, '')}`);
  }
  return doc.toJS();
}

export interface Frontmatter {
  data: unknown;
  body: string;
}

/** Markdown com cabeçalho YAML entre `---`. O corpo volta sem a linha em branco inicial. */
export function parseFrontmatter(text: string, file: string): Frontmatter {
  const normalized = normalizeEol(text);
  if (!normalized.startsWith('---\n')) throw new FileFormatError(file, 1, 'falta o cabeçalho entre linhas "---" no início do arquivo');
  const end = normalized.indexOf('\n---', 3);
  const close = end === -1 ? -1 : normalized.indexOf('\n', end + 4);
  const closesAtEof = end !== -1 && normalized.length === end + 4;
  if (end === -1 || (close !== end + 4 && !closesAtEof)) {
    throw new FileFormatError(file, undefined, 'o cabeçalho não fecha com uma linha "---"');
  }
  const data = parseYamlText(normalized.slice(4, end + 1), file, 1);
  const body = closesAtEof ? '' : normalized.slice(close + 1).replace(/^\n+/, '');
  return { data, body };
}
