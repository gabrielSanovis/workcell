import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { canonicalCode, CODES_WITHOUT_LEGACY, LEGACY_CODES, legacyCode } from './codes.js';
import { Diagnostics } from './diagnostics.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

test('codes are English kebab-case, one new code per old one', () => {
  const codes = Object.values(LEGACY_CODES);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) assert.match(code, /^[a-z]+(-[a-z0-9]+)*$/);
  for (const code of codes) assert.equal(code in LEGACY_CODES, false, `${code} is also an old code`);
});

test('the old code is an alias: it becomes the new one and goes out as legacyCode', () => {
  assert.equal(canonicalCode('hook-nao-bloqueia'), 'hook-not-blocking');
  assert.equal(canonicalCode('hook-not-blocking'), 'hook-not-blocking');
  assert.equal(canonicalCode('something-else'), 'something-else');
  assert.equal(legacyCode('hook-not-blocking'), 'hook-nao-bloqueia');
  assert.equal(legacyCode('hook-nao-bloqueia'), 'hook-nao-bloqueia');
  assert.equal(legacyCode('something-else'), undefined);
  // Nada herdado de Object.prototype vira alias.
  for (const inherited of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(canonicalCode(inherited), inherited);
    assert.equal(legacyCode(inherited), undefined);
  }
  const proto = new Diagnostics();
  proto.error('f', '', 'constructor', 'm');
  assert.deepEqual(proto.toJson().errors, [{ file: 'f', field: '', code: 'constructor', message: 'm' }]);

  // O doctor roda o session-start.ps1 que o projeto já tem: até o próximo apply, ele manda o código antigo.
  const d = new Diagnostics();
  d.error('git', '', 'mudanca-local', 'm');
  d.warn('git', '', 'node-ausente', 'w');
  d.warn('x', '', 'no-alias', 'w');
  assert.equal(d.errors[0]!.code, 'local-changes');
  assert.equal(d.has('mudanca-local'), true);
  assert.equal(d.has('local-changes'), true);
  assert.deepEqual(d.toJson(), {
    formatVersion: 1,
    ok: false,
    errors: [{ file: 'git', field: '', code: 'local-changes', message: 'm', legacyCode: 'mudanca-local' }],
    warnings: [
      { file: 'git', field: '', code: 'node-missing', message: 'w', legacyCode: 'node-ausente' },
      { file: 'x', field: '', code: 'no-alias', message: 'w' },
    ],
  });
});

test('docs/glossary.md lists the same codes as LEGACY_CODES', async () => {
  const doc = await readFile(join(ROOT, 'docs/glossary.md'), 'utf8');
  const rows = [...doc.matchAll(/^\| `([a-z0-9-]+)` \| `([a-z0-9-]+)` \|$/gm)].map((m) => [m[2]!, m[1]!]);
  assert.deepEqual(Object.fromEntries(rows.sort()), Object.fromEntries(Object.entries(LEGACY_CODES).sort()));
});

test('docs/glossary.md lists the codes without a legacy code, and they are not in LEGACY_CODES', async () => {
  const doc = await readFile(join(ROOT, 'docs/glossary.md'), 'utf8');
  const rows = [...doc.matchAll(/^\| `([a-z0-9-]+)` \| — \|$/gm)].map((m) => m[1]!);
  assert.deepEqual(rows.sort(), [...CODES_WITHOUT_LEGACY].sort());
  const known = new Set([...Object.keys(LEGACY_CODES), ...Object.values(LEGACY_CODES)]);
  for (const code of CODES_WITHOUT_LEGACY) assert.equal(known.has(code), false, code);
});

test('every code a command or the session-start hook emits is in a table', async () => {
  const files = (await readdir(join(ROOT, 'src'), { recursive: true })).filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f));
  const known = new Set([...Object.values(LEGACY_CODES), ...CODES_WITHOUT_LEGACY]);
  const found = new Set<string>();
  for (const f of files) {
    const text = await readFile(join(ROOT, 'src', f), 'utf8');
    // diag.error/diag.warn in the commands; this.add('error' | 'warn', ...) in the session-start hook, which the doctor passes on.
    for (const m of text.matchAll(/\.(?:error|warn)\([^;]*?'([a-z]+(?:-[a-z0-9]+)+)'/g)) found.add(m[1]!);
    for (const m of text.matchAll(/\badd\('(?:warn|error)', '([a-z0-9-]+)'/g)) found.add(m[1]!);
  }
  assert.ok(found.has('engine-mismatch'), 'the scan finds the doctor codes');
  assert.ok(found.has('generated-mismatch'), 'the scan finds the session-start codes');
  assert.deepEqual([...found].filter((c) => !known.has(c)).sort(), []);
});

test('no source file emits an old code', async () => {
  const files = (await readdir(join(ROOT, 'src'), { recursive: true })).filter((f) => /\.(ts|ps1)$/.test(f) && !/\.test\.ts$/.test(f) && !f.endsWith('codes.ts'));
  const old = new RegExp(`['"\`](${Object.keys(LEGACY_CODES).join('|')})['"\`:*]`);
  for (const f of files) assert.doesNotMatch(await readFile(join(ROOT, 'src', f), 'utf8'), old, f);
});

test('every "code: message" error the board and hooks send uses a code from the table', async () => {
  const files = (await readdir(join(ROOT, 'src'), { recursive: true })).filter((f) => /\.(ts|ps1)$/.test(f) && !/\.test\.ts$/.test(f));
  const known = new Set(Object.values(LEGACY_CODES));
  const found: string[] = [];
  for (const f of files) {
    for (const m of (await readFile(join(ROOT, 'src', f), 'utf8')).matchAll(/['"`]([a-z]+(?:-[a-z]+)+): /g)) found.push(`${f}: ${m[1]}`);
  }
  assert.ok(found.length >= 3, 'the scan finds the known prefixes');
  assert.deepEqual(found.filter((x) => !known.has(x.slice(x.lastIndexOf(' ') + 1))), []);
});
