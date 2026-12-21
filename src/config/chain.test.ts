import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFactory } from '../factory.js';
import { setLocale } from '../i18n/index.js';
import { miniPreset, PROJECT_CONFIG_V3, PROJECT_CONFIG_V4, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { Diagnostics } from './diagnostics.js';

/** The chain of the plant (issue #105, spec 007 R12): checked by `validate` on a plant on 4 only. */

setLocale('en');

const station = (id: string, types: string, accepts: string, produces: string): string =>
  `---\nid: ${id}\nissueTypes: [${types}]\naccepts: [${accepts}]\nproduces: ${produces}\nwrites: [transition_issue]\ndefaultMachine: m-${id}\ninspection:\n  maxReturns: 1\n  checks: [ok]\n---\nContract.\n`;
const machine = (id: string): string =>
  `---\nstation: ${id}\nversion: 1.0.0\ntooling: { pack: exemplo, skill: s-${id} }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [transition_issue]\n---\nMachine.\n`;

/** The mini preset (Story: refinar → refined, tickets → ready) with other states, routes and stations. */
function preset(states: string, routes: string, stations: [string, string, string, string][]): Record<string, string> {
  const base = miniPreset();
  const yaml = base['preset.yaml']!.replace('states: [refined, ready]', `states: [${states}]`).replace('routes:\n  Story: [refinar, tickets]\n', `routes:\n${routes}`);
  const files = Object.fromEntries(stations.flatMap(([id, ...rest]) => [[`stations/${id}.md`, station(id, ...rest)], [`machines/m-${id}.md`, machine(id)]]));
  return { ...base, 'preset.yaml': yaml, ...files };
}

/** The errors `validate` gives, as [code, field]; the products the stations deliver all have a place. */
async function chainErrors(t: Parameters<typeof tempDir>[0], files: Record<string, string>, config = PROJECT_CONFIG_V4): Promise<[string, string][]> {
  const root = await tempDir(t);
  const extra = ['triaged', 'polished', 'closed'].filter((p) => new RegExp(`\\b${p}\\b`).test(files['preset.yaml']!));
  const plant = config.includes('schemaVersion: 4')
    ? config + extra.map((p) => `  ${p}:\n    lives:\n      jira: { status: "${p}" }\n`).join('')
    : config.replace('      ready: "Pronto para dev"\n', `      ready: "Pronto para dev"\n${extra.map((p) => `      ${p}: "${p}"\n`).join('')}`);
  const preset = Object.fromEntries(Object.entries(files).map(([k, v]) => [`factory/preset/${k}`, v]));
  await writeTree(root, { ...projectFixture(plant), ...preset });
  const diag = new Diagnostics();
  await loadFactory(root, { motorVersion: '0.1.0' }, diag);
  return diag.errors.map((e) => [e.code, e.field]);
}

test('the mini preset passes', async (t) => {
  assert.deepEqual(await chainErrors(t, miniPreset()), []);
});

test('product-without-origin: the first station receives a product nothing outside the line delivers', async (t) => {
  const files = preset('triaged, refined, ready', '  Story: [refinar, tickets]\n', [['refinar', 'Story', 'triaged', 'refined']]);
  assert.deepEqual(await chainErrors(t, files), [['product-without-origin', 'routes.Story']]);
});

test('a station outside every line is a person running it on any issue: it can start a line', async (t) => {
  const files = preset('triaged, refined, ready', '  Story: [refinar, tickets]\n', [
    ['refinar', 'Story', 'triaged', 'refined'],
    ['triar', 'Story', '', 'triaged'],
  ]);
  assert.deepEqual(await chainErrors(t, files), []);
});

test('implicit-line-dependency: a line starts with the product of another line', async (t) => {
  const files = preset('refined, ready', '  Story: [refinar, tickets]\n  Bug: [corrigir]\n', [['corrigir', 'Bug', 'ready', 'ready']]);
  assert.deepEqual(await chainErrors(t, files), [['implicit-line-dependency', 'routes.Bug']]);
});

test('line-without-final-product: an earlier station takes the line\'s product back', async (t) => {
  const files = preset('refined, ready, polished', '  Story: [refinar, tickets, polir]\n', [
    ['tickets', 'Story', 'refined, polished', 'ready'],
    ['polir', 'Story', 'ready', 'polished'],
  ]);
  assert.deepEqual(await chainErrors(t, files), [['line-without-final-product', 'routes.Story']]);
});

test('undeclared-cycle: an earlier station takes back a product in the middle of the line', async (t) => {
  const files = preset('refined, ready, polished, closed', '  Story: [refinar, tickets, polir, fechar]\n', [
    ['tickets', 'Story', 'refined, polished', 'ready'],
    ['polir', 'Story', 'ready', 'polished'],
    ['fechar', 'Story', 'polished', 'closed'],
  ]);
  assert.deepEqual(await chainErrors(t, files), [['undeclared-cycle', 'routes.Story']]);
});

test('a station that receives what it delivers keeps the product: not a loop (the bug line\'s decide)', async (t) => {
  const files = preset('refined, ready', '  Story: [refinar, tickets, conferir]\n', [['conferir', 'Story', 'ready', 'ready']]);
  assert.deepEqual(await chainErrors(t, files), []);
});

test('two checks in a row that keep the product (decide, then approve): not a loop, the line ends in it', async (t) => {
  const files = preset('refined, ready', '  Story: [refinar, tickets, conferir, aprovar]\n', [
    ['conferir', 'Story', 'ready', 'ready'],
    ['aprovar', 'Story', 'ready', 'ready'],
  ]);
  assert.deepEqual(await chainErrors(t, files), []);
});

test('a plant on 3 keeps the validate it had: no chain check (R12)', async (t) => {
  const files = preset('triaged, refined, ready', '  Story: [refinar, tickets]\n  Bug: [corrigir]\n', [
    ['refinar', 'Story', 'triaged', 'refined'],
    ['corrigir', 'Bug', 'ready', 'ready'],
  ]);
  assert.deepEqual(await chainErrors(t, files, PROJECT_CONFIG_V3), []);
  assert.deepEqual(await chainErrors(t, files), [
    ['product-without-origin', 'routes.Story'],
    ['implicit-line-dependency', 'routes.Bug'],
  ]);
});
