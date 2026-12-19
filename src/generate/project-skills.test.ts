import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Diagnostics } from '../config/diagnostics.js';
import { parseFactoryConfig } from '../config/factory-config.js';
import { loadFactory } from '../factory.js';
import { loadModel, PROJECT_CONFIG_V3, projectFixture, skill, tempDir, writeTree } from '../testing/fixtures.js';
import { readLock } from './lock.js';
import { sha256Text } from '../util/hash.js';
import { computePlan, type Plan } from './plan.js';
import { generateSkills } from './skills.js';
import { LOCK_FILE } from './types.js';
import type { Vendored } from './vendor.js';
import type { GitRunner } from '../packs/packs.js';

/** Project skills the plant attaches to stations, on top of the machine's skill (issue #84). */

(globalThis as { FACTORY_BOARD_SOURCE?: string }).FACTORY_BOARD_SOURCE = '// test board\n';

const NO_PACKS: Vendored = { files: [], packs: {}, roots: [] };
const RULES = '.claude/skills/project-rules';
const STYLE = '.claude/skills/house-style';

const withStations = (stations: string) => `${PROJECT_CONFIG_V3}stations:\n${stations}`;
const TWO_SKILLS = withStations(`  tickets: { projectSkills: [./${RULES}/, ${STYLE}, ${RULES}] }\n`);

const SKILL_FILES = {
  [`${RULES}/SKILL.md`]: skill('project-rules', 'Keep the provider behind its adapter.'),
  [`${STYLE}/SKILL.md`]: skill('house-style', 'Write in English.'),
};

function parse(text: string) {
  const diag = new Diagnostics();
  const config = parseFactoryConfig(text, diag);
  return { config, codes: diag.errors.map((e) => `${e.field}|${e.code}`) };
}

async function project(t: Parameters<typeof tempDir>[0], config = TWO_SKILLS, extra: Record<string, string> = SKILL_FILES): Promise<string> {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(config, extra));
  return root;
}

async function plan(root: string, mode: 'apply' | 'check' = 'apply', more: { git?: GitRunner; vendored?: Vendored } = {}) {
  const diag = new Diagnostics();
  const model = await loadModel(root);
  const oldLock = await readLock(root, diag);
  return { plan: await computePlan({ model, vendored: more.vendored ?? NO_PACKS, oldLock, mode, git: more.git }, diag), diag };
}

async function loadErrors(root: string): Promise<string[]> {
  const diag = new Diagnostics();
  await loadFactory(root, { motorVersion: '0.1.0' }, diag);
  return diag.errors.map((e) => `${e.field}|${e.code}`);
}

async function apply(root: string, p: Plan): Promise<void> {
  for (const w of p.writes) {
    if (w.content === null) await rm(join(root, w.path), { force: true });
    else {
      await mkdir(dirname(join(root, w.path)), { recursive: true });
      await writeFile(join(root, w.path), w.content);
    }
  }
}

test('projectSkills: read per station, normalized and without repeats', () => {
  const { config, codes } = parse(TWO_SKILLS);
  assert.deepEqual(codes, []);
  assert.deepEqual(config?.stations.tickets, { with: {}, projectSkills: [RULES, STYLE] });
});

test('projectSkills: an empty list or no key leaves the station as before', () => {
  assert.deepEqual(parse(withStations('  tickets: { projectSkills: [] }\n')).config?.stations.tickets, { with: {} });
  assert.deepEqual(parse(withStations('  tickets: { machine: tickets-mattpocock }\n')).config?.stations.tickets, { with: {}, machine: 'tickets-mattpocock' });
});

test('projectSkills: a path outside the project or a non-list is an error', () => {
  const bad = parse(withStations('  tickets: { projectSkills: [../other/skill, /abs/skill, ok/skill] }\n'));
  assert.deepEqual(bad.codes, ['stations.tickets.projectSkills[0]|invalid-path', 'stations.tickets.projectSkills[1]|invalid-path']);
  assert.deepEqual(parse(withStations('  tickets: { projectSkills: .claude/skills/x }\n')).codes, ['stations.tickets.projectSkills|invalid-type']);
});

test('validate: each project skill needs a SKILL.md', async (t) => {
  const root = await project(t, TWO_SKILLS, { [`${RULES}/SKILL.md`]: skill('project-rules', 'x'), [`${STYLE}/README.md`]: 'no skill here\n' });
  const diag = new Diagnostics();
  const model = await loadFactory(root, { motorVersion: '0.1.0' }, diag);
  assert.equal(model, undefined);
  assert.deepEqual(diag.errors.map((e) => `${e.file}|${e.field}|${e.code}`), ['factory/factory.yaml|stations.tickets.projectSkills|missing-skill']);
  assert.match(diag.errors[0]!.message, /house-style/);
});

test('validate: projectSkills on a station the preset does not have is an error', async (t) => {
  const root = await project(t, withStations(`  nowhere: { projectSkills: [${RULES}] }\n`));
  const diag = new Diagnostics();
  await loadFactory(root, { motorVersion: '0.1.0' }, diag);
  assert.deepEqual(diag.errors.map((e) => `${e.field}|${e.code}`), ['stations.nowhere|unknown-station']);
});

test('station skill: the machine skill first, then the project skills in the plant order', async (t) => {
  const files = generateSkills(await loadModel(await project(t)));
  const tickets = files.find((f) => f.path === '.claude/skills/factory-tickets/SKILL.md')!.content;
  const machine = tickets.indexOf('.claude/skills/fatiador/SKILL.md');
  const rules = tickets.indexOf(`\`${RULES}/SKILL.md\``);
  const style = tickets.indexOf(`\`${STYLE}/SKILL.md\``);
  assert.ok(machine > 0 && machine < rules && rules < style, tickets);
  assert.match(tickets, /skills do projeto, nesta ordem/);
  const refinar = files.find((f) => f.path === '.claude/skills/factory-refinar/SKILL.md')!.content;
  assert.doesNotMatch(refinar, /skills do projeto/);
});

test('lockfile: one hash per project skill; editing one makes plan --check report the lockfile', async (t) => {
  const root = await project(t);
  const first = await plan(root);
  assert.deepEqual(first.diag.errors, []);
  assert.deepEqual(Object.keys(first.plan.lock.projectSkills ?? {}), [STYLE, RULES]);
  await apply(root, first.plan);
  const clean = await plan(root, 'check');
  assert.deepEqual([clean.diag.errors, clean.plan.changes], [[], []]);

  await writeFile(join(root, RULES, 'notes.md'), 'A new file in the skill.\n');
  const check = await plan(root, 'check');
  assert.deepEqual(check.plan.changes.map((c) => `${c.kind} ${c.path}`), [`alterar ${LOCK_FILE}`]);
  assert.match(check.plan.changes[0]!.diff ?? '', new RegExp(`"${RULES.replace(/\./g, '\\.')}"`));
  assert.notEqual(check.plan.lock.projectSkills?.[RULES], first.plan.lock.projectSkills?.[RULES]);
  assert.equal(check.plan.lock.projectSkills?.[STYLE], first.plan.lock.projectSkills?.[STYLE]);
});

test('lockfile: without project skills there is no projectSkills key', async (t) => {
  const root = await project(t, PROJECT_CONFIG_V3, {});
  const { plan: p } = await plan(root);
  assert.equal('projectSkills' in p.lock, false);
});

test('lockfile: files git ignores in a project skill do not enter its hash', async (t) => {
  const root = await project(t);
  const before = (await plan(root)).plan.lock.projectSkills?.[RULES];
  await writeTree(root, { [`${RULES}/scripts/check.py`]: 'print(1)\n', [`${RULES}/scripts/__pycache__/check.cpython-312.pyc`]: 'bytecode\n' });
  // Fake `git ls-files`: tracked and untracked files, without the ignored `__pycache__` (no real git, principle VII).
  const calls: string[][] = [];
  const git: GitRunner = async (args) => {
    calls.push(args);
    return [`${RULES}/SKILL.md`, `${RULES}/scripts/check.py`, `${STYLE}/SKILL.md`].map((p) => `${p}\0`).join('');
  };
  const withGit = (await plan(root, 'apply', { git })).plan.lock.projectSkills!;
  assert.deepEqual(calls[0]!.slice(0, 5), ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  await writeTree(root, { [`${RULES}/scripts/__pycache__/check.cpython-312.pyc`]: 'other bytecode\n' });
  assert.equal((await plan(root, 'apply', { git })).plan.lock.projectSkills![RULES], withGit[RULES], 'the ignored file does not count');
  assert.notEqual(withGit[RULES], before, 'the new tracked script counts');
  // Without git (or outside a repository) every file counts.
  const failing: GitRunner = async () => {
    throw new Error('not a git repository');
  };
  assert.notEqual((await plan(root, 'apply', { git: failing })).plan.lock.projectSkills![RULES], withGit[RULES]);
});

test('validate: projectSkills cannot point at a folder the engine writes', async (t) => {
  const engine = ['.claude/skills/fatiador', '.claude/skills/factory-tickets', '.claude/skills/factory', '.claude/skills', '.claude', 'factory', 'docs/agents', 'docs', '.claude/agents/x'];
  for (const dir of engine) {
    const root = await project(t, withStations(`  tickets: { projectSkills: [${dir}] }\n`), { ...SKILL_FILES, [`${dir}/SKILL.md`]: skill('x', 'x') });
    assert.deepEqual(await loadErrors(root), ['stations.tickets.projectSkills|reserved-name'], dir);
  }
  // A project skill whose name only starts like a machine's is fine.
  const root = await project(t, withStations('  tickets: { projectSkills: [.claude/skills/fatiador-rules] }\n'), { '.claude/skills/fatiador-rules/SKILL.md': skill('x', 'x') });
  assert.deepEqual(await loadErrors(root), []);
});

test('plan: projectSkills cannot point at a skill a pack only pulls in as a dependency', async (t) => {
  const dep = '.claude/skills/pesquisa';
  const root = await project(t, withStations(`  tickets: { projectSkills: [${dep}] }\n`), { [`${dep}/SKILL.md`]: skill('pesquisa', 'x') });
  const content = Buffer.from(skill('pesquisa', 'x'));
  const vendored: Vendored = { files: [{ path: `${dep}/SKILL.md`, content, sha256: sha256Text(content), origin: 'pacote' }], packs: {}, roots: [] };
  const { diag } = await plan(root, 'apply', { vendored });
  assert.deepEqual(diag.errors.map((e) => `${e.file}|${e.field}|${e.code}`), ['factory/factory.yaml|stations.tickets.projectSkills|reserved-name']);
});
