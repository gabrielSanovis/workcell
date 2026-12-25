import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikeSecret, Reader, rejectSecrets } from './check.js';
import { FAKE_GITHUB_TOKEN } from '../testing/fixtures.js';
import { Diagnostics } from './diagnostics.js';
import { hasKnownSecret } from './secrets.js';
import { compareVersions, isValidRange, parseVersion, satisfies } from './semver.js';

test('valores com cara de segredo', () => {
  for (const s of [
    FAKE_GITHUB_TOKEN,
    'sk-ant-api03-xxxx',
    ['xoxb', '1234', '5678'].join('-'),
    'AKIAABCDEFGHIJKLMNOP',
    '8f14e45fceea167a5a36dedd4bea2543',
    'aB3dE5gH7jK9mN1pQ3sT5vX7',
    'q3xw7hdmz5lrbk2yv9u6tjc4ne8paf0sgo1ihbn5dk3mxw2zr4yq',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc',
  ]) {
    assert.equal(looksLikeSecret(s), true, s);
  }
});

test('nomes, endereços, versões e textos comuns não são segredo', () => {
  for (const s of [
    'TRACKER_MCP_KEY',
    'FACTORY_ENFORCE_LIMITS',
    '@acme/factory-preset@1.0.0',
    './presets/exemplo',
    'https://mcp.example.com/jira-mcp/mcp',
    'Pronto para dev',
    'tickets-mattpocock',
    'uma sessão de trabalho',
    'refinar-com-perguntas-v2',
  ]) {
    assert.equal(looksLikeSecret(s), false, s);
  }
});

test('in code, a name that starts like a key is not one, and a key is', () => {
  for (const line of [
    '.sk-folding-cube { }',
    'import x from "sk-learn-helpers"',
    '<div class="sk-loading-spinner">',
    '.sk-cube-grid-loading-animation-2 { }',
    'const github_pat_expires_at = 90;',
  ]) {
    assert.equal(hasKnownSecret(line), false, line);
  }
  const body = 'aB3dE5gH7jK9mN1pQ3sT5vX7';
  const keys = [
    ['sk', body + body],
    ['sk', '8f14e45fceea167a5a36dedd4bea2543'],
    ['sk', 'proj', `${body}_${body}-${body}`],
    ['sk', 'ant', 'api03', `${body}-${body}_${body}-AA`],
    ['sk', 'or', 'v1', '8f14e45fceea167a5a36dedd4bea2543'.repeat(2)],
  ].map((parts) => parts.join('-'));
  for (const key of [...keys, ['github', 'pat', body.slice(0, 22), body + body].join('_')]) {
    for (const line of [key, `const key = "${key}";`, `https://x.example/?token=${key}`]) assert.equal(hasKnownSecret(line), true, line);
  }
});

test('in the configuration, a short value that starts with sk- still counts', () => {
  assert.equal(looksLikeSecret(['sk', 'folding', 'cube'].join('-')), true);
  assert.equal(looksLikeSecret(`x=${['sk', 'folding', 'cube'].join('-')}`), true);
});

test('rejectSecrets aponta o caminho do campo', () => {
  const d = new Diagnostics();
  rejectSecrets(d, 'f.yaml', { a: { b: ['ok', FAKE_GITHUB_TOKEN] }, n: 1 });
  assert.deepEqual(d.errors.map((e) => [e.field, e.code]), [['a.b[1]', 'secret']]);
});

test('Reader registra tipos inválidos e obrigatórios sem lançar', () => {
  const d = new Diagnostics();
  const r = new Reader(d, 'f.yaml');
  assert.equal(r.string(undefined, 'a'), undefined);
  assert.equal(r.string('', 'b'), undefined);
  assert.equal(r.string(undefined, 'c', false), undefined);
  assert.equal(r.string('x', 'd'), 'x');
  assert.equal(r.record([], 'e'), undefined);
  assert.deepEqual(r.record({ k: 1 }, 'f'), { k: 1 });
  assert.equal(r.record(null, 'f2', false), undefined);
  assert.equal(r.stringList(['a', 1], 'g'), undefined);
  assert.deepEqual(r.stringList(['a'], 'h'), ['a']);
  assert.equal(r.stringList(undefined, 'h2', false), undefined);
  assert.equal(r.positive(0, 'i'), undefined);
  assert.equal(r.positive(2.5, 'j'), 2.5);
  assert.equal(r.positive(undefined, 'j2', false), undefined);
  assert.equal(r.boolean('true', 'k'), undefined);
  assert.equal(r.boolean(false, 'l'), false);
  assert.equal(r.boolean(undefined, 'l2', false), undefined);
  assert.equal(r.envName('MINHA CHAVE', 'm'), undefined);
  assert.equal(r.envName('MINHA_CHAVE', 'n'), 'MINHA_CHAVE');
  assert.deepEqual(d.errors.map((e) => `${e.field}:${e.code}`), [
    'a:required-field',
    'b:invalid-type',
    'e:invalid-type',
    'g:invalid-type',
    'i:invalid-value',
    'k:invalid-type',
    'm:expected-variable-name',
  ]);
});

test('onlyKeys separa invariante de campo desconhecido', () => {
  const d = new Diagnostics();
  new Reader(d, 'f.yaml').onlyKeys({ name: 1, approval: false, extra: 1 }, 'x', ['name']);
  assert.deepEqual(d.errors.map((e) => `${e.field}:${e.code}`), ['x.approval:invariant', 'x.extra:unknown-field']);
});

test('versões e faixas', () => {
  assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3]);
  assert.equal(parseVersion('1.2'), undefined);
  assert.equal(parseVersion('01.2.3'), undefined);
  assert.equal(compareVersions([1, 2, 3], [1, 3, 0]), -1);
  assert.equal(compareVersions([2, 0, 0], [1, 9, 9]), 1);
  assert.equal(compareVersions([1, 0, 0], [1, 0, 0]), 0);
  assert.equal(isValidRange('>=0.1.0 <1.0.0'), true);
  assert.equal(isValidRange('^1.0.0'), false);
  assert.equal(satisfies('0.1.0', '>=0.1.0 <1.0.0'), true);
  assert.equal(satisfies('1.0.0', '>=0.1.0 <1.0.0'), false);
  assert.equal(satisfies('0.5.0', '>0.1.0 <=0.5.0'), true);
  assert.equal(satisfies('0.5.0', '0.5.0'), true);
  assert.equal(satisfies('0.5.0', '=0.4.0'), false);
  assert.equal(satisfies('x', '>=0.1.0'), false);
});
