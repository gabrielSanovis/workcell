import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLocale } from '../i18n/index.js';
import { PROJECT_CONFIG_V4, projectFixture } from '../testing/fixtures.js';
import { acmeForgeFiles } from '../testing/forge.js';
import { FORGE_BLOCK, FORGE_CONFIG, forgePreset, forgeProject, loadForgeProject } from '../testing/forge-project.js';
import { branchCanBe, isBranchName, isBranchTemplate } from './ref-name.js';

/** The forge target of the plant (docs/specs/009-repository-forge/contracts/configuration.md), code by code. */

setLocale('en');

type T = Parameters<typeof loadForgeProject>[0];
type Files = Record<string, string>;

const changed = (from: string, to: string): Files => {
  assert.ok(FORGE_CONFIG.includes(from), from);
  return forgeProject(FORGE_CONFIG.replace(from, to));
};
const withPreset = (file: string, from: string, to: string): Files => {
  const text = forgePreset()[file]!;
  assert.ok(text.includes(from), from);
  return forgeProject(FORGE_CONFIG, { [file]: text.replaceAll(from, to) });
};

async function report(t: T, files: Files): Promise<{ errors: string[]; warnings: string[]; text: string }> {
  const { diag } = await loadForgeProject(t, files);
  const line = (d: { code: string; file: string; field: string }): string => `${d.code} ${d.field || d.file}`;
  return { errors: diag.errors.map(line), warnings: diag.warnings.map(line), text: diag.toText() };
}

test('a plant with a forge is read: the target, the defaults and where each product lives', async (t) => {
  const { diag, model } = await loadForgeProject(t);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(diag.warnings.map((w) => [w.code, w.field]), [['key-visible-to-shell', 'targets.code.keyEnv']]);
  assert.equal(model!.forgeAdapter!.type, 'github-forge');
  const { forge, tracker, origin } = model!.config;
  assert.deepEqual([forge!.name, forge!.repository, forge!.base, forge!.branch, forge!.approval], ['code', 'acme/shop', 'main', 'factory/{key}', 'ask']);
  assert.deepEqual(forge!.impact, { low: ['docs/**'] });
  assert.deepEqual(forge!.places, { change: 'draft', 'review-report': 'review' });
  assert.deepEqual([tracker.name, origin.target, tracker.states], ['jira', 'jira', { ready: 'Ready for dev', 'review-report': 'In review' }]);
});

test('hideKeys: on by default; off, the warning of the key says what it leaves open', async (t) => {
  assert.equal((await loadForgeProject(t)).model!.config.forge!.hideKeys, true);
  const { diag, model } = await loadForgeProject(t, changed('    base: main\n', '    base: main\n    hideKeys: false\n'));
  assert.deepEqual([diag.errors, model!.config.forge!.hideKeys], [[], false]);
  assert.match(diag.toText(), /hideKeys: false tells the factory to leave it there/);
  assert.equal((await report(t, changed('    base: main\n', '    base: main\n    hideKeys: "no"\n'))).errors.length, 1);
});

test("a forge of the preset is recognized by the block's keys and checked against its adapter", async (t) => {
  const block = 'type: github-forge\n    mcpServer: github-code\n    mcpUrl: https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral&tools=add_issue_comment';
  const config = FORGE_CONFIG.replace(block, 'type: acme-forge\n    mcpServer: acme');
  assert.notEqual(config, FORGE_CONFIG);
  const writes = Object.fromEntries(['stations/implement.md', 'machines/implement-machine.md', 'stations/review.md', 'machines/review-machine.md'].map((f) => [f, forgePreset()[f]!.replace(' reply_review_comment,', '')]));
  const { diag, model } = await loadForgeProject(t, forgeProject(config, { ...acmeForgeFiles(), ...writes }));
  assert.deepEqual(diag.errors, []);
  assert.equal(model!.forgeAdapter!.type, 'acme-forge');

  const unmapped = await report(t, forgeProject(config, acmeForgeFiles()));
  assert.deepEqual(unmapped.errors, ['unmapped-operation writes', 'unmapped-operation writes']);
  assert.match(unmapped.text, /acme-forge has no operation for reply_review_comment/);

  const missing = await report(t, forgeProject(config.replace('acme-forge', 'other-forge')));
  assert.deepEqual(missing.errors, ['unknown-tracker targets.code.type']);
  assert.match(missing.text, /the engine has github-forge/);

  const asTracker = await report(t, forgeProject(config.replace(/^ {4}(base|impact):.*\n(?: {6}low.*\n)?/gm, '').replace('    mcpServer: acme\n', '    mcpServer: acme\n    project: X\n    enabled: false\n'), acmeForgeFiles()));
  assert.match(asTracker.text, /acme-forge of the preset is of a forge/);
});

const CASES: [name: string, files: () => Files, expected: string[]][] = [
  ['two enabled forges', () => changed(FORGE_BLOCK, FORGE_BLOCK + FORGE_BLOCK.replace('  code:', '  other:').replace('github-code', 'github-other')), ['single-forge-target targets']],
  ['no tracker next to the forge', () => changed('    project: SHOP\n', '    project: SHOP\n    enabled: false\n'), ['single-external-target targets']],
  ['an origin on the forge', () => changed('{ target: jira, trigger', '{ target: code, trigger'), ['single-origin origins.jira.target']],
  ['no repository', () => changed('    repository: acme/shop\n', ''), ['required-field targets.code.repository']],
  ['no base', () => changed('    base: main\n', ''), ['required-field targets.code.base']],
  ['a base git does not take', () => changed('base: main', 'base: "main..x"'), ['invalid-value targets.code.base']],
  ['a repository that is no owner/name', () => changed('acme/shop', 'https://example.invalid/acme/shop'), ['invalid-value targets.code.repository']],
  ...['project: SHOP2', 'issueTypes: { Story: Story }', 'remote: upstream', 'forks: true', 'mergeMethod: squash'].map(
    (line): (typeof CASES)[number] => [`a key a forge does not have (${line})`, () => changed('    base: main\n', `    base: main\n    ${line}\n`), [`unknown-field targets.code.${line.split(':')[0]}`]],
  ),
  ['approval other than ask', () => changed('    base: main\n', '    base: main\n    approval: never\n'), ['approval-required targets.code.approval']],
  ['operations of the plant', () => changed('    base: main\n', '    base: main\n    operations: {}\n'), ['plant-operations-reserved targets.code.operations']],
  ...['{key}', 'factory/x', 'factory/{key}-{key}', 'factory/{key}..x', 'factory-{key}'].map(
    (branch): (typeof CASES)[number] => [`the branch template ${branch}`, () => changed('    base: main\n', `    base: main\n    branch: "${branch}"\n`), ['invalid-branch-template targets.code.branch']],
  ),
  ['a template that can give the base', () => changed('base: main', 'base: Factory/main'), ['invalid-branch-template targets.code.branch']],
  ['the server of the tracker', () => changed('mcpServer: github-code', 'mcpServer: mcp-atlassian'), ['duplicate-server targets.code.mcpServer']],
  ["the factory's own server", () => changed('mcpServer: github-code', 'mcpServer: factory-repo'), ['duplicate-server targets.code.mcpServer']],
  ['an impact level that does not exist', () => changed('      low:', '      none:'), ['invalid-impact targets.code.impact.none']],
  ...['', '/docs/**', 'C:/docs', '../docs', 'docs\\\\x', './src/**', 'src/./x', 'src/hooks/', 'src//hooks/**', ' src/**', 'src/** '].map(
    (pattern): (typeof CASES)[number] => [`the impact pattern "${pattern}"`, () => changed('"docs/**"', `"src/**", "${pattern}"`), ['invalid-impact targets.code.impact.low[1]']],
  ),
  ['a word that is not of the forge', () => changed('{ pullRequest: draft }', '{ status: draft }'), ['unsupported-place products.change.lives.code.status']],
  ['a place by type in the forge', () => changed('{ pullRequest: draft }', '{ pullRequest: draft, byType: { Story: ready } }'), ['unsupported-place products.change.lives.code.byType']],
  ['pullRequest in the tracker', () => changed('jira: { status: "In review" }', 'jira: { pullRequest: ready }'), ['unsupported-place products.review-report.lives.jira.pullRequest']],
  ...['comment', 'open'].map(
    (word): (typeof CASES)[number] => [`the place value ${word}`, () => changed('pullRequest: draft', `pullRequest: ${word}`), ['invalid-place-value products.change.lives.code.pullRequest']],
  ),
  ['an empty place', () => changed('{ pullRequest: draft }', '{}'), ['unmapped-product products.change.lives.code']],
  ['a product that lives nowhere', () => changed('  change:\n    lives: { code: { pullRequest: draft } }\n', ''), ['unmapped-product products.change.lives']],
  ['a target that does not exist', () => changed('{ code: { pullRequest: draft } }', '{ other: { pullRequest: draft } }'), ['unknown-field products.change.lives.other']],
  ['a draft nobody opens', () => withPresetPair('implement', 'open_pull_request, ', ''), ['place-without-write products.change.lives.code']],
  ['a description nobody writes', () => changed('pullRequest: review', 'pullRequest: description'), ['place-without-write products.review-report.lives.code']],
  ['a review nobody sends', () => withPresetPair('review', 'submit_review, ', ''), ['place-without-write products.review-report.lives.code']],
  ['a merge nobody makes', () => changed('pullRequest: draft', 'pullRequest: merged'), ['place-without-write products.change.lives.code']],
  ['an operation of no kind', () => withPreset('stations/implement.md', 'start_branch', 'rebase'), ['unknown-write writes']],
];

function withPresetPair(id: string, from: string, to: string): Files {
  const pair = [`stations/${id}.md`, `machines/${id}-machine.md`].map((f) => [f, withPreset(f, from, to)[`factory/preset/${f}`]!]);
  return forgeProject(FORGE_CONFIG, Object.fromEntries(pair) as Files);
}

for (const [name, files, expected] of CASES) {
  test(`validate refuses ${name}`, async (t) => assert.deepEqual((await report(t, files())).errors, expected));
}

test('a reserved place says which issue brings it', async (t) => {
  assert.match((await report(t, changed('pullRequest: draft', 'pullRequest: comment'))).text, /reserved for a later version \(#92\)/);
});

test('without a forge, or with it disabled, nothing receives the operations of a pull request', async (t) => {
  const config = FORGE_CONFIG.replace(FORGE_BLOCK, '').replace('{ code: { pullRequest: draft } }', '{ jira: { status: "Doing" } }').replace('code: { pullRequest: review }, ', '');
  const disabled = config.replace('origins:', `${FORGE_BLOCK}    enabled: false\norigins:`);
  for (const text of [config, disabled]) {
    const { errors, text: shown } = await report(t, forgeProject(text));
    assert.deepEqual(errors, ['operation-without-target writes', 'operation-without-target writes']);
    assert.match(shown, /writes submit_review, reply_review_comment, and the plant has no enabled forge/);
  }
});

test('warnings: a low pattern that takes everything, and the key a shell inherits', async (t) => {
  for (const pattern of ['**', '**/*', '*/**']) {
    const { errors, warnings } = await report(t, changed('docs/**', pattern));
    assert.deepEqual([errors, warnings], [[], ['key-visible-to-shell targets.code.keyEnv', 'impact-all-low targets.code.impact.low'].sort()].map((l) => [...l].sort()), pattern);
  }
  assert.deepEqual((await report(t, changed('    keyEnv: FORGE_MCP_TOKEN\n', ''))).warnings, []);
  assert.deepEqual((await report(t, changed('docs/**', '*'))).warnings, ['key-visible-to-shell targets.code.keyEnv']);
});

test('a plant without a forge has no key of one', async (t) => {
  const { model } = await loadForgeProject(t, projectFixture(PROJECT_CONFIG_V4));
  assert.deepEqual(['forge', 'forges'].filter((k) => k in model!.config), []);
  assert.equal('forgeAdapter' in model!, false);
});

test('names of branches, as git takes them', () => {
  for (const good of ['main', 'release/1.x', 'a@b', 'Factory/main', '@x']) assert.equal(isBranchName(good), true, good);
  for (const bad of ['', '-x', '/x', 'x/', 'x.', 'a..b', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b', 'a//b', '.x', 'a/.x', 'x.lock', 'x.lock/y', '@', 'a@{b', 'HEAD', 'a\u0007']) assert.equal(isBranchName(bad), false, bad);
  assert.equal(isBranchTemplate('w/{key}-x'), true);
  assert.equal(isBranchTemplate('w/{key}.lock'), false);
});

test('a template and a base that git would keep in the same place', () => {
  const conflicts: [string, string][] = [['factory/{key}', 'factory/main'], ['factory/{key}', 'factory'], ['f/{key}', 'f/a/b'], ['f/{key}/x', 'f/a'], ['f/w-{key}', 'F/W-1']];
  for (const [template, base] of conflicts) assert.equal(branchCanBe(template, base), true, `${template} ${base}`);
  const apart: [string, string][] = [['factory/{key}', 'main'], ['factory/{key}', 'factory-x'], ['f/w-{key}', 'f/main'], ['f/{key}', 'f/a.b'], ['f.x/{key}', 'fax/a']];
  for (const [template, base] of apart) assert.equal(branchCanBe(template, base), false, `${template} ${base}`);
});
