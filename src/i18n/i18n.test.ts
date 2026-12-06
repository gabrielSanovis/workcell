import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AREAS, CATALOGS, format, getLocale, LOCALES, setLocale, t } from './index.js';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

/**
 * O que ainda não passou pelo catálogo, uma pasta por fatia da issue #52: os hooks (b), os textos
 * gerados (c) e o board (d). Quando a fatia chegar, a pasta sai daqui e o teste passa a cobri-la. Os
 * hooks (b) já passaram: os .ps1 não entram nesta varredura, e o teste de baixo confere as chaves deles.
 */
const PENDING = ['board/', 'lote/', 'templates/station.ts'];
/** Fora da varredura: o catálogo e o que só roda em teste. */
const SKIP = ['i18n/', 'testing/'];

const placeholders = (text: string): string[] => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();

test('toda chave existe nos dois idiomas, com texto e os mesmos parâmetros', () => {
  const base = CATALOGS.en;
  for (const locale of LOCALES) {
    const catalog = CATALOGS[locale];
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(base).sort(), locale);
    for (const [key, text] of Object.entries(catalog)) {
      assert.ok(text.trim() !== '', `${locale}: ${key} vazio`);
      assert.deepEqual(placeholders(text), placeholders(base[key as keyof typeof base]), `${locale}: ${key}`);
    }
  }
});

test('nenhuma chave se repete entre as áreas do catálogo', () => {
  const seen = new Map<string, string>();
  for (const [area, messages] of Object.entries(AREAS)) {
    for (const key of Object.keys(messages.en)) {
      assert.equal(seen.get(key), undefined, `${key} está em ${seen.get(key)} e em ${area}`);
      seen.set(key, area);
    }
  }
});

test('t troca os parâmetros, no idioma do processo ou no pedido', () => {
  const before = getLocale();
  try {
    setLocale('pt-BR');
    assert.equal(t('check.unknownField', { allowed: 'a, b' }), 'campo desconhecido; os aceitos aqui são: a, b');
    assert.equal(t('check.unknownField', { allowed: 'a, b' }, 'en'), 'unknown field; the accepted ones here are: a, b');
    setLocale('en');
    assert.equal(t('check.required'), 'required field');
  } finally {
    setLocale(before);
  }
  assert.equal(format('{a} e {b} e {}', { a: 1 }), '1 e {b} e {}');
});

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    return e.isDirectory() ? files(full) : e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') ? [full] : [];
  });
}

const DEPTH: Record<string, number> = { '(': 1, '[': 1, '{': 1, ')': -1, ']': -1, '}': -1 };
const QUOTES = new Set(["'", '"', '`']);

/** Os argumentos de uma chamada que começa em `open` (o índice do `(`), respeitando textos e parênteses. */
function callArgs(src: string, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (QUOTES.has(c)) {
      i = skipString(src, i);
      continue;
    }
    depth += DEPTH[c] ?? 0;
    if (depth !== 0 && !(c === ',' && depth === 1)) continue;
    args.push(src.slice(start, i).trim());
    start = i + 1;
    if (depth === 0) return args;
  }
  return args;
}

/** O índice do fecho do texto que abre em `i`; num template, os `${}` de dentro podem ter outros textos. */
function skipString(src: string, i: number): number {
  const quote = src[i];
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === quote) return j;
    else if (quote === '`' && src[j] === '$' && src[j + 1] === '{') j = closeBrace(src, j + 1);
  }
  return src.length;
}

function closeBrace(src: string, open: number): number {
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "'" || src[j] === '"' || src[j] === '`') j = skipString(src, j);
    else if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return j;
  }
  return src.length;
}

/** Um texto para a pessoa: literal com espaço, fora dos `${}` (códigos e campos não têm espaço). */
function isProse(arg: string): boolean {
  if (!/^['"`]/.test(arg) || skipString(arg, 0) !== arg.length - 1) return false;
  return /\s/.test(arg.slice(1, -1).replace(/\$\{[^}]*\}/g, ''));
}

const withoutComments = (src: string): string => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

test('nenhum throw nem diagnóstico com texto escrito fora do catálogo', () => {
  const found: string[] = [];
  for (const file of files(SRC)) {
    const rel = relative(SRC, file).replace(/\\/g, '/');
    if ([...PENDING, ...SKIP].some((p) => rel.startsWith(p))) continue;
    const src = withoutComments(readFileSync(file, 'utf8'));
    for (const m of src.matchAll(/throw new \w*Error\(|\bdiag\.(?:error|warn)\(/g)) {
      const prose = callArgs(src, m.index + m[0].length - 1).filter(isProse);
      if (prose.length) found.push(`${rel}:${src.slice(0, m.index).split('\n').length}: ${prose[0]!.slice(0, 60)}`);
    }
  }
  assert.deepEqual(found, []);
});

test('os hooks em PowerShell usam só chaves hooks.* do catálogo, e toda chave hooks.* é usada', () => {
  const dir = join(SRC, 'templates/hooks');
  const used = new Set<string>();
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.ps1'))) {
    for (const m of readFileSync(join(dir, name), 'utf8').matchAll(/Get-Message '([^']+)'/g)) used.add(m[1]!);
  }
  const known = Object.keys(AREAS.hooks.en);
  assert.deepEqual([...used].filter((k) => !known.includes(k)), [], 'chave usada num hook e ausente do catálogo');
  assert.deepEqual(known.filter((k) => !used.has(k)), [], 'chave do catálogo que nenhum hook usa');
});
