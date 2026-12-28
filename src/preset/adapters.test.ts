import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { BoardConfigError, readBoardConfig } from '../board/config.js';
import { runMigrate } from '../commands/migrate.js';
import { runPresetCheck } from '../commands/preset-check.js';
import { runApply, runPlan, runValidate } from '../commands/run.js';
import type { CommandDeps, CommandOptions } from '../commands/context.js';
import { setLocale } from '../i18n/index.js';
import { ACME_ADAPTER, ACME_CONFIG, acmePreset, acmeProject } from '../testing/acme.js';
import { ACME_FORGE, acmeForgeFiles, bothAcme } from '../testing/forge.js';
import { fakeGit, PROJECT_CONFIG_GITHUB_V4, PROJECT_CONFIG_V4, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';

/** Adapters in the preset (issue #113, spec 008): load order, read rules, lockfile, run-time copy and `preset-check`. */

setLocale('en');

type T = Parameters<typeof tempDir>[0];

const COPY = '.claude/factory/adapters/acme.json';
const LOCK = 'factory/factory.lock.json';

async function at(t: T, files: Record<string, string>) {
  const dir = await tempDir(t);
  await writeTree(dir, files);
  const deps: CommandDeps = { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  const opts = (more: Partial<CommandOptions> = {}): CommandOptions => ({ dir, json: false, check: false, ...more });
  return { dir, deps, opts };
}

const codes = (diag: { errors: { file: string; field: string; code: string }[] }) => diag.errors.map((e) => `${e.field}|${e.code}`).sort();

async function validate(t: T, files: Record<string, string>) {
  const p = await at(t, files);
  return (await runValidate(p.opts(), p.deps)).diag;
}

/** The Acme adapter with one text replaced. */
function acme(from: string, to: string): string {
  assert.ok(ACME_ADAPTER.includes(from), from);
  return ACME_ADAPTER.replace(from, to);
}
const withAdapter = (adapter: string) => acmeProject(ACME_CONFIG, acmePreset(adapter));

test('a target type the preset brings is valid, and validate and plan list the reads it frees (preset-reads)', async (t) => {
  const p = await at(t, acmeProject());
  for (const run of [runValidate, runPlan]) {
    const { diag } = await run(p.opts(), p.deps);
    assert.deepEqual(diag.errors, []);
    const [reads] = diag.warnings.filter((w) => w.code === 'preset-reads');
    assert.equal(reads?.field, 'targets.acme.type');
    assert.match(reads!.message, /acme_find_cards, acme_get_card, acme_list_stages$/);
  }
});

test('an unknown target type is unknown-tracker, with both lists; the engine and the preset are named', async (t) => {
  const diag = await validate(t, acmeProject(ACME_CONFIG.replace('    mcpServer', '    type: trello\n    mcpServer')));
  assert.deepEqual(codes(diag).filter((c) => c.includes('type')), ['targets.acme.type|unknown-tracker']);
  assert.match(diag.errors[0]!.message, /trello.*jira, github.*factory\/preset has acme/);
  const none = await validate(t, projectFixture(PROJECT_CONFIG_V4.replace('    mcpServer', '    type: trello\n    mcpServer')));
  assert.match(none.errors.find((e) => e.code === 'unknown-tracker')!.message, /has none/);
});

test('repository and the mcpUrl query are checked with the adapter, after the preset is loaded', async (t) => {
  assert.deepEqual(codes(await validate(t, acmeProject(ACME_CONFIG.replace('?toolsets=issues', '')))), ['targets.acme.mcpUrl|invalid-url']);
  assert.deepEqual(codes(await validate(t, acmeProject(ACME_CONFIG.replace('    project: DEMO\n', '    project: DEMO\n    repository: o/r\n')))), ['targets.acme.repository|unknown-field']);
  const needs = withAdapter(acme('server:\n', 'server:\n  requiredKeys: [repository]\n'));
  assert.deepEqual(codes(await validate(t, needs)), ['targets.acme.repository|required-field']);
  const github = PROJECT_CONFIG_GITHUB_V4.replace('octo-org/app', 'octo-org');
  assert.deepEqual(codes(await validate(t, projectFixture(github))), ['targets.github.repository|invalid-value']);
});

test('the place of a product is the word of the preset adapter', async (t) => {
  assert.deepEqual(codes(await validate(t, acmeProject(ACME_CONFIG.replace('stage: Ready', 'status: Ready')))), ['products.ready.lives.acme.status|unsupported-place']);
  assert.deepEqual(codes(await validate(t, acmeProject(ACME_CONFIG.replace('{ stage: Ready }', '{ status: Ready, stage: Ready }')))), ['products.ready.lives.acme.status|unsupported-place']);
  const empty = await validate(t, acmeProject(ACME_CONFIG.replace('{ stage: Ready }', '{}')));
  assert.ok(codes(empty).includes('products.ready.lives.acme|unmapped-product'));
  assert.match(empty.errors.find((e) => e.code === 'unmapped-product')!.message, /stage/);
});

test('a plant cannot touch the operations of a target (plant-operations-reserved)', async (t) => {
  const plant = ACME_CONFIG.replace('    project: DEMO\n', '    project: DEMO\n    operations: { update_issue: { class: local } }\n');
  assert.deepEqual(codes(await validate(t, acmeProject(plant))), ['targets.acme.operations|plant-operations-reserved']);
});

test('the read rules: a read that is a write, a pattern, and a tool name that would free more than itself', async (t) => {
  const refused = async (adapter: string) => codes(await validate(t, withAdapter(adapter))).join();
  assert.equal(await refused(acme('tools: [acme_get_card,', 'tools: [acme_edit_card,')), '|read-tool-is-operation');
  assert.equal(await refused(acme('tools: [acme_get_card,', 'tools: [ACME_Edit_Card,')), '|read-tool-is-operation', 'the hook ignores case');
  assert.equal(await refused(acme('transitions: { tool: acme_list_stages }', 'transitions: { tool: acme_move_card }')), '|read-tool-is-operation', 'a role tool');
  assert.equal(await refused(acme('reads:\n', "reads:\n  pattern: '^acme_get'\n")), '|preset-read-pattern');
  assert.equal(await refused(acme('tools: [acme_get_card,', "tools: ['*',")), '|adapter-schema');
});

test('the adapter file: shadowing a built-in, another type than its folder, invalid YAML', async (t) => {
  const inFolder = (folder: string, adapter = ACME_ADAPTER) => Object.fromEntries(Object.entries(acmePreset(adapter)).map(([k, v]) => [k.replace('adapters/acme/', `adapters/${folder}/`), v]));
  for (const type of ['jira', 'local']) {
    const p = await at(t, inFolder(type));
    assert.ok((await runPresetCheck(p.opts(), p.deps)).diag.has('adapter-shadows-builtin'), type);
  }
  // A plant on Jira with a preset that also has adapters/jira: which one it is must not be a guess.
  assert.deepEqual(codes(await validate(t, acmeProject(PROJECT_CONFIG_V4, inFolder('jira')))), ['|adapter-shadows-builtin']);
  assert.deepEqual(codes(await validate(t, acmeProject(ACME_CONFIG, acmePreset(acme('type: acme', 'type: other'))))), ['|adapter-schema']);
  const broken = await validate(t, withAdapter('type: [\n'));
  assert.deepEqual(codes(broken), ['|adapter-schema']);
  assert.match(broken.errors[0]!.file, /preset\/adapters\/acme\/adapter\.yaml$/);
});

test('a broken adapter stops only the plant that uses it; a write with no operation is unmapped-operation', async (t) => {
  assert.deepEqual((await validate(t, acmeProject(PROJECT_CONFIG_V4, acmePreset('type: [\n')))).errors, []);
  const withoutMove = ACME_ADAPTER.replace(/ {2}transition_issue:\n[\s\S]*?(?=reads:)/, '');
  const diag = await validate(t, withAdapter(withoutMove));
  assert.deepEqual(diag.errors.map((e) => `${e.file.split('/').pop()}|${e.field}|${e.code}`).sort(), ['refinar.md|writes|unmapped-operation', 'tickets.md|writes|unmapped-operation']);
});

test('apply writes the run-time copy and the lockfile records the folder; plan --check sees both change', async (t) => {
  const p = await at(t, acmeProject());
  assert.deepEqual((await runApply(p.opts(), p.deps)).diag.errors, []);
  const copy = JSON.parse(await readFile(join(p.dir, COPY), 'utf8'));
  assert.equal(copy.doc, undefined);
  assert.equal(copy.reads.pattern, undefined);
  assert.deepEqual(Object.keys(copy.operations).sort(), ['create_subtask', 'link_issues', 'transition_issue', 'update_issue']);
  const lock = JSON.parse(await readFile(join(p.dir, LOCK), 'utf8'));
  assert.equal(lock.adapters.acme.path, 'adapters/acme');
  assert.match(lock.adapters.acme.sha256, /^[0-9a-f]{64}$/);
  assert.ok(COPY in lock.generated);
  const changed = async () => (await runPlan(p.opts({ check: true }), p.deps)).plan!.changes.map((c) => c.path).sort();
  assert.deepEqual(await changed(), []);

  // The copy edited by hand.
  const text = await readFile(join(p.dir, COPY), 'utf8');
  await writeFile(join(p.dir, COPY), text.replace('acme_get_card', 'acme_get_any'));
  assert.deepEqual(await changed(), [COPY]);
  await writeFile(join(p.dir, COPY), text);

  // The document template of the preset: only the lockfile and the document it generates.
  const doc = 'factory/preset/adapters/acme/doc.en.md';
  await writeFile(join(p.dir, doc), `${await readFile(join(p.dir, doc), 'utf8')}\nMore.\n`);
  assert.deepEqual(await changed(), ['docs/agents/issue-tracker.md', LOCK]);

  // Back to a built-in target: the copy and the record go away.
  await writeFile(join(p.dir, 'factory/factory.yaml'), PROJECT_CONFIG_V4);
  assert.deepEqual((await runApply(p.opts(), p.deps)).diag.errors, []);
  await assert.rejects(readFile(join(p.dir, COPY)));
  assert.equal(JSON.parse(await readFile(join(p.dir, LOCK), 'utf8')).adapters, undefined);
});

test('the board reads the copy, never the preset, and stops when it is missing or no longer passes the checks', async (t) => {
  const p = await at(t, acmeProject());
  await runApply(p.opts(), p.deps);
  await rm(join(p.dir, 'factory/preset'), { recursive: true });
  const { manifest } = await readBoardConfig(p.dir);
  assert.deepEqual(Object.keys(manifest.adapters!), ['acme']);
  assert.equal(manifest.adapters!.acme!.readToolPattern, manifest.targets.acme!.readToolPattern);
  const text = await readFile(join(p.dir, COPY), 'utf8');
  // A write turned into a read by hand.
  await writeFile(join(p.dir, COPY), text.replace('"acme_find_cards"', '"acme_edit_card"'));
  await assert.rejects(readBoardConfig(p.dir), (e: Error) => e instanceof BoardConfigError && /acme_edit_card.*workcell apply/.test(e.message));
  await rm(join(p.dir, COPY));
  await assert.rejects(readBoardConfig(p.dir), (e: Error) => e instanceof BoardConfigError && /does not have .*acme\.json/.test(e.message));
});

test('preset-check checks every adapter, used or not: its problems, its reads and the conformance suite', async (t) => {
  const check = async (preset: Record<string, string>) => {
    const p = await at(t, { ...preset, 'compat/1.2.0.yaml': PROJECT_CONFIG_V4 });
    return (await runPresetCheck(p.opts(), p.deps)).diag;
  };
  const ok = await check(acmePreset());
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings.map((w) => w.code), ['preset-reads']);
  assert.deepEqual(codes(await check(acmePreset(acme('class: external', 'class: read')))), ['|class-below-floor']);
  const lost = await check(acmePreset(acme("title: '{field:summary}', body: '{field:description}', tags: '{field:labels}' }\n  create", "title: '{field:summary}', body: '{field:description}' }\n  create")));
  assert.deepEqual(codes(lost), ['|adapter-not-conformant']);
  assert.match(lost.errors[0]!.message, /update_issue: the call leaves out labels/);
});

test('preset-check reports a broken adapter once, with a compat plant that uses it too', async (t) => {
  const p = await at(t, { ...acmePreset(acme('kind: tracker', 'kind: wiki')), 'compat/1.2.0.yaml': ACME_CONFIG });
  assert.deepEqual(codes((await runPresetCheck(p.opts(), p.deps)).diag), ['|unknown-kind']);
});

test('preset-check checks a forge of the preset: what it frees, its CI files and its fixed review arguments', async (t) => {
  const check = async (files: Record<string, string>) => {
    const p = await at(t, { ...acmePreset(), ...files, 'compat/1.2.0.yaml': PROJECT_CONFIG_V4 });
    return (await runPresetCheck(p.opts(), p.deps)).diag;
  };
  const ok = await check(bothAcme());
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.warnings.map((w) => w.code), ['preset-reads', 'preset-reads', 'preset-forge']);
  assert.match(ok.warnings[1]!.message, /get_change, get_change_builds, get_change_reviews$/);
  assert.match(ok.warnings[2]!.message, /\.acme\/builds\/\*\*; .*post_review\.verdict=none/);
  const examples = acmeForgeFiles();
  delete examples['adapters/acme-forge/examples/reviews.json'];
  assert.match((await check(examples)).errors[0]!.message, /examples\/reviews\.json is missing/);
  const broken = await check({ ...bothAcme(), 'adapters/acme-forge/examples/reviews.json': '{' });
  assert.deepEqual(codes(broken), ['|adapter-schema']);
  const shadow = Object.fromEntries(Object.entries(acmeForgeFiles()).map(([k, v]) => [k.replace('acme-forge', 'github-forge'), v]));
  assert.deepEqual(codes(await check(shadow)), ['|adapter-shadows-builtin']);
});

test('a forge, built-in or of the preset, goes next to the tracker and never in its place', async (t) => {
  const preset = { ...acmePreset(), ...bothAcme() };
  const forge = (type: string) => `  code:\n    type: ${type}\n    mcpServer: code-mcp\n    mcpUrl: https://example.invalid/code\n    repository: acme/shop\n    base: main\n    keyEnv: CODE_MCP_KEY\n    approval: ask\n`;
  for (const type of ['github-forge', 'acme-forge']) {
    const beside = await at(t, acmeProject(ACME_CONFIG.replace('origins:\n', `${forge(type)}origins:\n`), preset));
    assert.equal((await runValidate(beside.opts(), beside.deps)).diag.errors.some((e) => e.code === 'single-external-target'), false, type);
    const alone = await at(t, acmeProject(ACME_CONFIG.replace('  acme:\n    mcpServer', `  acme:\n    type: ${type}\n    mcpServer`), preset));
    // The type of a forge the engine ships says what the block is; one of the preset is only known once it is loaded.
    const code = type === 'github-forge' ? 'single-external-target' : 'unknown-tracker';
    assert.ok((await runValidate(alone.opts(), alone.deps)).diag.errors.some((e) => e.code === code), type);
  }
});

test('preset-check --previous compares a forge too: an operation gone and an approval weakened need a MAJOR', async (t) => {
  const root = await tempDir(t);
  const files = (forge: string, version: string) => {
    const all: Record<string, string> = { ...acmePreset(), ...acmeForgeFiles(forge), 'compat/1.2.0.yaml': PROJECT_CONFIG_V4 };
    return { ...all, 'preset.yaml': all['preset.yaml']!.replace('version: 1.2.0', `version: ${version}`) };
  };
  const reply = '  reply:\n'.replace('reply', 'pull_request_comment') + '    tool: say\n    class: external\n    textField: text\n    args: { project_owner: repoOwner, project_name: repoName, change: pullNumber, text: content }\n    call: { project_owner: "{repository.owner}", project_name: "{repository.name}", change: "{pullRequest}", text: "{field:comment}" }\n';
  const old = ACME_FORGE.replace('  submit_review:\n    tool: post_review\n', `${reply}  submit_review:\n    approval: ask\n    tool: post_review\n`);
  await writeTree(join(root, 'old'), files(old, '1.2.0'));
  for (const [version, expected] of [['1.3.0', ['operations.submit_review.approval|class-lowered', 'operations|operation-removed']], ['2.0.0', []]] as const) {
    const dir = join(root, version);
    await writeTree(dir, files(ACME_FORGE, version));
    const deps: CommandDeps = { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: join(root, 'cache'), motorVersion: '0.1.0' };
    assert.deepEqual(codes((await runPresetCheck({ dir, json: false, check: false, previous: '../old' }, deps)).diag), expected, version);
  }
});

test('preset-check --previous: adapter, operation and class gone need a MAJOR; a new read is listed in any version', async (t) => {
  const root = await tempDir(t);
  const versioned = (files: Record<string, string>, version: string) => ({ ...files, 'preset.yaml': files['preset.yaml']!.replace('version: 1.2.0', `version: ${version}`) });
  await writeTree(join(root, 'old'), acmePreset(acme('tool: acme_move_card\n    class: external', 'tool: acme_move_card\n    class: irreversible')));
  let n = 0;
  const against = async (files: Record<string, string>, version: string, previous = '../old') => {
    const dir = join(root, `new${++n}`);
    await writeTree(dir, versioned({ ...files, 'compat/1.2.0.yaml': PROJECT_CONFIG_V4 }, version));
    const deps: CommandDeps = { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: join(root, 'cache'), motorVersion: '0.1.0' };
    return (await runPresetCheck({ dir, json: false, check: false, previous }, deps)).diag;
  };
  const none = Object.fromEntries(Object.entries(acmePreset()).filter(([k]) => !k.startsWith('adapters/')));
  assert.deepEqual(codes(await against(none, '1.3.0')), ['|adapter-removed']);
  assert.deepEqual(codes(await against(none, '2.0.0')), []);
  const withoutLinks = ACME_ADAPTER.replace(/ {2}link_issues:\n[\s\S]*?(?= {2}transition_issue)/, '');
  assert.deepEqual(codes(await against(acmePreset(withoutLinks), '1.3.0')), ['operations.transition_issue.class|class-lowered', 'operations|operation-removed']);
  // approval: ask back to the board's default is as weak a guard as a lower class.
  await writeTree(join(root, 'old-ask'), acmePreset(acme('tool: acme_move_card\n    class: external', 'tool: acme_move_card\n    class: external\n    approval: ask')));
  assert.deepEqual(codes(await against(acmePreset(), '1.3.0', '../old-ask')), ['operations.transition_issue.approval|class-lowered']);
  assert.deepEqual(codes(await against(acmePreset(), '2.0.0', '../old-ask')), []);
  const moreReads = acmePreset(acme('tools: [acme_get_card,', 'tools: [acme_get_card, acme_whoami,'));
  const major = await against(moreReads, '2.0.0');
  assert.deepEqual(major.errors, []);
  assert.match(major.warnings.find((w) => w.code === 'adapter-reads-added')!.message, /1\.2\.0 did not: acme_whoami$/);
});

test('migrate: a target type of the preset is not refused, and its products move in the word of its adapter', async (t) => {
  const v3 = 'schemaVersion: 3\nname: exemplo\npreset:\n  uses: ./factory/preset\ntrackers:\n  acme:\n    mcpServer: acme-mcp\n    project: DEMO\n    states:\n      refined: Refined\n      ready: Ready\n';
  const p = await at(t, acmeProject(v3));
  assert.deepEqual((await runMigrate(p.opts())).diag.errors, []);
  assert.match(await readFile(join(p.dir, 'factory/factory.yaml'), 'utf8'), /acme: \{ stage: "Refined" \}/);
  assert.deepEqual((await runValidate(p.opts(), p.deps)).diag.errors, []);
  // Without the preset at hand, a type nobody knows still migrates: validate is the one that refuses it.
  const alone = await at(t, { 'factory/factory.yaml': v3 });
  assert.deepEqual((await runMigrate(alone.opts())).diag.errors, []);
});
