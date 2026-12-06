import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { FAKE_GITHUB_TOKEN, fakeGit, PROJECT_CONFIG_V2, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { Diagnostics } from './diagnostics.js';
import { parseFactoryConfig } from './factory-config.js';
import { parseLocalConfig } from './local-config.js';
import { detectLocale } from './locale.js';

const ENGLISH = PROJECT_CONFIG_V2.replace('locale: pt-BR\n', '');

async function project(t: Parameters<typeof tempDir>[0], files: Record<string, string>) {
  const root = await tempDir(t);
  await writeTree(root, files);
  const io = { out: '', err: '' };
  const deps = { out: (s: string) => (io.out += s), err: (s: string) => (io.err += s), git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0', platform: 'win32' as const };
  return { root, io, deps };
}

test('locale no factory.yaml: en ou pt-BR; sem ele, en; outro idioma é erro', () => {
  const parse = (text: string) => {
    const diag = new Diagnostics();
    return { config: parseFactoryConfig(text, diag), diag };
  };
  assert.equal(parse(PROJECT_CONFIG_V2).config?.locale, 'pt-BR');
  assert.equal(parse(ENGLISH).config?.locale, 'en');
  assert.equal(parse(ENGLISH.replace('name: exemplo\n', 'name: exemplo\nlocale: en\n')).config?.locale, 'en');
  const bad = parse(PROJECT_CONFIG_V2.replace('locale: pt-BR', 'locale: es'));
  assert.equal(bad.config, undefined);
  assert.deepEqual(bad.diag.errors.map((e) => `${e.field}|${e.code}`), ['locale|locale-invalido']);
  assert.match(bad.diag.errors[0]!.message, /en, pt-BR.*"es"/);
  for (const value of [`"${FAKE_GITHUB_TOKEN}"`, `[${FAKE_GITHUB_TOKEN}]`, `{ chave: ${FAKE_GITHUB_TOKEN} }`, '"um texto comprido demais para ser um idioma"']) {
    const hidden = parse(PROJECT_CONFIG_V2.replace('locale: pt-BR', `locale: ${value}`));
    const messages = hidden.diag.errors.filter((e) => e.code === 'locale-invalido').map((e) => e.message);
    assert.deepEqual(messages, ['the factory knows the languages en, pt-BR; this file declares another value'], value);
    assert.doesNotMatch(JSON.stringify(hidden.diag.toJson()), /abcdefghij|comprido/, value);
  }
});

test('locale no local.yaml: a pessoa pode sobrepor o idioma; valor inválido é erro', () => {
  const diag = new Diagnostics();
  assert.deepEqual(parseLocalConfig('person: Ana\nlocale: en\n', diag), { person: 'Ana', locale: 'en' });
  assert.deepEqual(diag.errors, []);
  const bad = new Diagnostics();
  parseLocalConfig('locale: fr\n', bad);
  assert.deepEqual(bad.errors.map((e) => e.code), ['locale-invalido']);
});

test('detectLocale: local.yaml vale sobre o factory.yaml; sem fábrica, arquivo quebrado ou idioma desconhecido, en', async (t) => {
  const empty = await project(t, {});
  assert.equal(await detectLocale(empty.root), 'en');
  const pt = await project(t, { 'factory/factory.yaml': PROJECT_CONFIG_V2 });
  assert.equal(await detectLocale(pt.root), 'pt-BR');
  const mine = await project(t, { 'factory/factory.yaml': PROJECT_CONFIG_V2, 'factory/local.yaml': 'locale: en\n' });
  assert.equal(await detectLocale(mine.root), 'en');
  const broken = await project(t, { 'factory/factory.yaml': 'name: [', 'factory/local.yaml': 'locale: xx\n' });
  assert.equal(await detectLocale(broken.root), 'en');
});

test('o CLI fala o idioma da fábrica: en sem locale, pt-BR com ele, e o da pessoa por cima', async (t) => {
  const en = await project(t, projectFixture(ENGLISH));
  assert.equal(await run(['validate', '--dir', en.root], en.deps), EXIT.ok, en.io.err);
  assert.match(en.io.out, /^workcell validate: ok \(factory exemplo, preset preset-exemplo@1\.2\.0, 2 stations\)/);
  const pt = await project(t, projectFixture(PROJECT_CONFIG_V2));
  assert.equal(await run(['validate', '--dir', pt.root], pt.deps), EXIT.ok, pt.io.err);
  assert.match(pt.io.out, /^workcell validate: ok \(fábrica exemplo/);
  const mine = await project(t, projectFixture(PROJECT_CONFIG_V2, { 'factory/local.yaml': 'locale: en\n' }));
  assert.equal(await run(['validate', '--dir', mine.root], mine.deps), EXIT.ok, mine.io.err);
  assert.match(mine.io.out, /^workcell validate: ok \(factory exemplo/);
  const wrong = await project(t, projectFixture(PROJECT_CONFIG_V2, { 'factory/local.yaml': 'person: Ana\nlocale: fr\n' }));
  for (const command of ['validate', 'apply']) {
    assert.equal(await run([command, '--dir', wrong.root, '--json'], wrong.deps), EXIT.failed, command);
    assert.deepEqual(JSON.parse(wrong.io.out).errors.map((e: { file: string; field: string; code: string }) => `${e.file}|${e.field}|${e.code}`), ['factory/local.yaml|locale|locale-invalido']);
    wrong.io.out = '';
  }
  assert.equal(await stat(join(wrong.root, '.claude')).catch(() => undefined), undefined, 'o apply não grava nada com o locale inválido');
  const bad = await project(t, projectFixture(ENGLISH.replace('  uses: ./factory/preset\n', '  uses: nada-disso\n')));
  assert.equal(await run(['validate', '--dir', bad.root], bad.deps), EXIT.failed);
  assert.doesNotMatch(bad.io.err, /[ãçõé]/);
  assert.equal(await run(['nada'], bad.deps, bad.root), EXIT.usage);
  assert.match(bad.io.err, /Usage: workcell/);
});
