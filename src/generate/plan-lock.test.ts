import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Diagnostics } from '../config/diagnostics.js';
import { loadModel, PROJECT_CONFIG_V2, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { sha256Text } from '../util/hash.js';
import { readLock } from './lock.js';
import { applyBlock, BLOCK_BEGIN, BLOCK_END, SharedFileError } from './managed.js';
import { computePlan, type Plan } from './plan.js';
import { LOCK_FILE, type Lock, type OwnedFile } from './types.js';
import type { Vendored } from './vendor.js';

/** O plano e o lockfile: criar, alterar, adotar, remover, conflito, --check e lockfile adulterado. */

// O bundle do board só existe depois do empacotamento: aqui ele é um texto fixo.
(globalThis as { FACTORY_BOARD_SOURCE?: string }).FACTORY_BOARD_SOURCE = '// board de teste\n';

const NO_PACKS: Vendored = { files: [], packs: {}, roots: [] };

async function project(t: Parameters<typeof tempDir>[0]): Promise<string> {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG_V2));
  return root;
}

async function plan(root: string, vendored = NO_PACKS, mode: 'apply' | 'check' = 'apply') {
  const diag = new Diagnostics();
  const model = await loadModel(root);
  const oldLock = await readLock(root, diag);
  return { plan: await computePlan({ model, vendored, oldLock, mode }, diag), diag };
}

/** Grava o que o plano manda, como o apply. */
async function apply(root: string, p: Plan): Promise<void> {
  for (const w of p.writes) {
    if (w.content === null) await rm(join(root, w.path), { force: true });
    else {
      await mkdir(dirname(join(root, w.path)), { recursive: true });
      await writeFile(join(root, w.path), w.content);
    }
  }
}

const kinds = (p: Plan) => p.changes.map((c) => `${c.kind} ${c.path}`);

test('primeiro plano cria tudo; depois do apply, o --check não acusa nada', async (t) => {
  const root = await project(t);
  const first = await plan(root);
  assert.deepEqual(first.diag.errors, []);
  assert.ok(first.plan.changes.every((c) => c.kind === 'criar'), kinds(first.plan).join('\n'));
  assert.ok(kinds(first.plan).includes(`criar ${LOCK_FILE}`));
  await apply(root, first.plan);
  const check = await plan(root, NO_PACKS, 'check');
  assert.deepEqual([check.diag.errors, check.plan.changes], [[], []]);
});

test('arquivo gerado editado à mão vira alterar; arquivo manual no lugar de um gerado é conflito', async (t) => {
  const root = await project(t);
  const first = await plan(root);
  await apply(root, first.plan);
  const generated = Object.keys(first.plan.lock.generated).find((p) => p.startsWith('.claude/skills/'))!;
  await writeFile(join(root, generated), 'editado\n');
  assert.deepEqual(kinds((await plan(root)).plan), [`alterar ${generated}`]);
  const fresh = await project(t);
  await writeTree(fresh, { [generated]: 'escrito à mão\n' });
  assert.deepEqual((await plan(fresh)).diag.errors.map((e) => `${e.file}|${e.code}`), [`${generated}|conflito-com-arquivo-manual`]);
});

test('skill citada que já existia é adotada; o pacote que sai leva as cópias junto', async (t) => {
  const root = await project(t);
  const body = 'v1\n';
  const skill: OwnedFile = { path: '.claude/skills/perguntas/SKILL.md', content: Buffer.from(body), sha256: sha256Text(body), origin: 'pacote' };
  const withPack: Vendored = { files: [skill], packs: { exemplo: { source: 's', ref: 'v1', commit: 'c', files: { 'perguntas/SKILL.md': skill.sha256 } } }, roots: ['perguntas'] };
  await writeTree(root, { '.claude/skills/perguntas/SKILL.md': 'versão minha\n' });
  const adopt = await plan(root, withPack);
  assert.deepEqual(adopt.diag.errors, []);
  assert.ok(kinds(adopt.plan).includes('adotar .claude/skills/perguntas/SKILL.md'));
  await apply(root, adopt.plan);
  assert.ok(kinds((await plan(root)).plan).includes('remover .claude/skills/perguntas/SKILL.md'));
});

test('lockfile adulterado com caminho fora das pastas da fábrica é recusado, sem remover nada', async (t) => {
  const root = await project(t);
  await apply(root, (await plan(root)).plan);
  const lock = JSON.parse(await readFile(join(root, LOCK_FILE), 'utf8')) as Lock;
  for (const bad of ['../vitima.txt', 'src/index.ts', 'C:/x', '.claude/skills/../../x', '.claude\\skills\\x']) {
    await writeFile(join(root, LOCK_FILE), JSON.stringify({ ...lock, generated: { ...lock.generated, [bad]: 'x' } }));
    const diag = new Diagnostics();
    assert.equal(await readLock(root, diag), undefined, bad);
    assert.deepEqual(diag.errors.map((e) => e.code), ['lockfile-invalido'], bad);
  }
  await writeFile(join(root, LOCK_FILE), JSON.stringify({ ...lock, packs: { x: { source: 's', ref: 'r', commit: 'c', files: { '../../x': 'h' } } } }));
  assert.equal(await readLock(root, new Diagnostics()), undefined);
  // Um JSON do projeto em managed faria o plano tirar chaves dele (dependencies, scripts).
  await writeFile(join(root, LOCK_FILE), JSON.stringify({ ...lock, managed: { ...lock.managed, 'package.json': ['dependencies', 'scripts'] } }));
  assert.equal(await readLock(root, new Diagnostics()), undefined);
});

test('mesmo caminho de duas origens com conteúdo diferente, ou skill com nome da fábrica: erro, não plano que nunca converge', async (t) => {
  const root = await project(t);
  const file = (path: string, body: string): OwnedFile => ({ path, content: Buffer.from(body), sha256: sha256Text(body), origin: 'pacote' });
  const twice: Vendored = { files: [file('.claude/skills/perguntas/SKILL.md', 'A'), file('.claude/skills/perguntas/SKILL.md', 'B')], packs: {}, roots: [] };
  assert.deepEqual((await plan(root, twice)).diag.errors.map((e) => e.code), ['arquivo-repetido']);
  const same: Vendored = { files: [file('.claude/skills/perguntas/SKILL.md', 'A'), file('.claude/skills/perguntas/SKILL.md', 'A')], packs: {}, roots: [] };
  assert.deepEqual((await plan(root, same)).diag.errors, []);
  const reserved: Vendored = { files: [file('.claude/skills/factory-refinar/SKILL.md', 'x'), file('.claude/skills/factory/SKILL.md', 'x')], packs: {}, roots: [] };
  assert.deepEqual((await plan(root, reserved)).diag.errors.map((e) => e.code), ['nome-reservado', 'nome-reservado']);
});

test('bloco do CLAUDE.md: CRLF fica CRLF e igual não muda; marcadores desbalanceados são recusados', () => {
  const crlf = '# Projeto\r\n\r\nTexto meu.\r\n';
  const once = applyBlock(crlf, 'regras da fábrica');
  assert.doesNotMatch(once, /[^\r]\n/);
  assert.equal(applyBlock(once, 'regras da fábrica'), once);
  const lf = once.replace(/\r\n/g, '\n');
  assert.equal(applyBlock(lf, 'regras da fábrica'), lf);
  for (const broken of [
    `# P\n${BLOCK_BEGIN}\nvelho\n\n## Minhas regras\nnão apagar\n`,
    `# P\n${BLOCK_END}\n`,
    `# P\n${BLOCK_END}\nx\n${BLOCK_BEGIN}\n`,
    `${BLOCK_BEGIN}\na\n${BLOCK_END}\n${BLOCK_BEGIN}\nb\n${BLOCK_END}\n`,
  ]) {
    assert.throws(() => applyBlock(broken, 'novo'), SharedFileError, broken);
  }
});
