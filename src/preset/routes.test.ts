import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { checkChain } from '../config/chain.js';
import { Diagnostics } from '../config/diagnostics.js';
import { parseFactoryConfig } from '../config/factory-config.js';
import { loadFactory } from '../factory.js';
import { buildGraph, graphMermaid } from '../generate/graph.js';
import { setLocale } from '../i18n/index.js';
import { fakeGit, PROJECT_CONFIG_V3, PROJECT_CONFIG_V4, presetExampleDir, skill, tempDir, writeTree } from '../testing/fixtures.js';
import { linePaths } from './model.js';
import { loadPreset } from './preset.js';

/** Routes and loops of a line (issue #106, spec 007 R16 to R19). */

setLocale('en');

type T = Parameters<typeof tempDir>[0];

/** The plant on 4 of the fixtures, in English (no `locale`). */
const PLANT = PROJECT_CONFIG_V4.replace('locale: pt-BR\n', '');
const PACK = { LICENSE: 'MIT License\n', 'skills/sample/interview/SKILL.md': skill('interview', 'Ask one question at a time.') };

const station = (id: string, receives: string, delivers: string): string =>
  `---\nid: ${id}\nissueTypes: [Story]\nreceives: [${receives}]\ndelivers: ${delivers}\nwrites: [transition_issue]\ndefaultMachine: m-${id}\n` +
  `inspection:\n  maxReturns: 1\n  checks: [ok]\n---\nContract.\n`;
const machine = (id: string): string =>
  `---\nstation: ${id}\nversion: 1.0.0\ntooling: { pack: sample, skill: interview }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [transition_issue]\n---\nMachine.\n`;

/**
 * A `presetSchema: 2` preset with one Story line: refine → refined, decide keeps refined and splits
 * the line: `quick` ends there, `full` goes on to slice → ready.
 */
function splitPreset(line: string, decide = 'refined', slice = ''): Record<string, string> {
  const yaml =
    'presetSchema: 2\nname: preset-sample\nversion: 1.2.0\nmotor: ">=0.1.0 <1.0.0"\nproducts:\n  refined: {}\n  ready: {}\n' +
    `lines:\n  story:\n${line}` +
    'packs:\n  sample: { source: "https://example.invalid/skills", ref: v1.0.0 }\nprices:\n  sonnet: { input: 3, output: 15 }\n';
  const stations: [string, string, string][] = [['refine', '', 'refined'], ['decide', decide, 'refined'], ['slice', slice, 'ready']];
  const files = Object.fromEntries(stations.flatMap(([id, ...rest]) => [[`stations/${id}.md`, station(id, ...rest)], [`machines/m-${id}.md`, machine(id)]]));
  return { 'preset.yaml': yaml, ...files };
}

const SPLIT = `    type: Story
    stations: [refine, decide]
    delivers: refined
    routes:
      quick: { delivers: refined }
      full: { stations: [slice], delivers: ready }
`;
const BACK = `${SPLIT}    loops:\n      back: { from: slice, to: decide }\n`;

async function project(t: T, preset: Record<string, string>, config = PLANT): Promise<string> {
  const root = await tempDir(t);
  await writeTree(root, { 'factory/factory.yaml': config, ...Object.fromEntries(Object.entries(preset).map(([k, v]) => [`factory/preset/${k}`, v])) });
  return root;
}

async function errors(t: T, preset: Record<string, string>, config = PLANT): Promise<[string, string][]> {
  const diag = new Diagnostics();
  await loadFactory(await project(t, preset, config), { motorVersion: '0.1.0' }, diag);
  return diag.errors.map((e) => [e.code, e.field]);
}

test('a line with routes: one path per route, and the plant validates', async (t) => {
  const root = await project(t, splitPreset(SPLIT));
  const diag = new Diagnostics();
  const model = await loadFactory(root, { motorVersion: '0.1.0' }, diag);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(linePaths(model!.preset.lines[0]!), [
    { route: 'quick', stations: ['refine', 'decide'], delivers: 'refined' },
    { route: 'full', stations: ['refine', 'decide', 'slice'], delivers: 'ready' },
  ]);
  // The routes table the generators read keeps the line's own stations.
  assert.deepEqual(model!.preset.routes, { Story: ['refine', 'decide'] });
});

test('route-delivers-mismatch, broken-route and duplicate-route', async (t) => {
  const routes = (r: string) => `    type: Story\n    stations: [refine, decide]\n    delivers: refined\n    routes:\n${r}`;
  assert.deepEqual(await errors(t, splitPreset(routes('      quick: { delivers: ready }\n'))), [['route-delivers-mismatch', 'lines.story.routes.quick.delivers']]);
  assert.deepEqual(await errors(t, splitPreset(routes('      full: { stations: [slice], delivers: refined }\n'))), [['route-delivers-mismatch', 'lines.story.routes.full.delivers']]);
  assert.deepEqual(await errors(t, splitPreset(routes('      again: { stations: [refine], delivers: refined }\n'))), [['broken-route', 'lines.story.routes.again.stations']]);
  assert.deepEqual(await errors(t, splitPreset(`${SPLIT}    loops:\n      quick: { from: slice, to: decide }\n`, 'refined, ready')), [['duplicate-route', 'lines.story.loops.quick']]);
});

test('broken-loop: the loop has to go back, to a station that takes what the later one delivers', async (t) => {
  const loop = (l: string, decide = 'refined') => splitPreset(`${SPLIT}    loops:\n      back: ${l}\n`, decide);
  assert.deepEqual(await errors(t, loop('{ from: decide, to: slice }')), [['broken-loop', 'lines.story.loops.back']]);
  assert.deepEqual(await errors(t, loop('{ from: slice, to: decide }')), [['broken-loop', 'lines.story.loops.back']]);
  assert.deepEqual(await errors(t, loop('{ from: slice, to: decide }', 'refined, ready')), []);
});

test('on a plant on 4, a way back needs a loop, and a route never takes back its own product', async (t) => {
  // decide also takes ready, which slice delivers at the end of the route `full`.
  assert.deepEqual(await errors(t, splitPreset(SPLIT, 'refined, ready')), [['route-without-final-product', 'lines.story.routes.full']]);
  assert.deepEqual(await errors(t, splitPreset(SPLIT, 'refined, ready'), PROJECT_CONFIG_V3.replace('locale: pt-BR\n', '')), []);
  // The first station of a route enters through it: listing the split product, it takes an issue the
  // route `quick` already ended in that product.
  assert.deepEqual(await errors(t, splitPreset(SPLIT, 'refined', 'refined')), [['route-without-final-product', 'lines.story.routes.quick']]);
});

test('the graph draws each route from the split and each loop back', async (t) => {
  const root = await project(t, splitPreset(BACK, 'refined, ready'));
  const model = (await loadFactory(root, { motorVersion: '0.1.0' }, new Diagnostics()))!;
  const graph = buildGraph(model.config, model.preset);
  const routed = graph.edges.filter((e) => e.route).map((e) => `${e.from} ${e.kind} ${e.to} ${e.route}`);
  assert.deepEqual(routed, [
    'station:story/decide route product:refined quick',
    'line:story ends product:refined quick',
    'station:story/decide route station:story/slice full',
    'line:story ends product:ready full',
    'station:story/slice loop station:story/decide back',
  ]);
  const mermaid = graphMermaid(graph);
  assert.match(mermaid, /\n {2}s_story__decide -->\|quick\| p_refined\n {2}s_story__decide -->\|full\| s_story__slice\n/);
  assert.match(mermaid, /\n {2}s_story__slice -\.->\|back\| s_story__decide\n/);
  assert.deepEqual(graph.nodes.filter((n) => n.kind === 'product' && n.final).map((n) => n.name), ['refined', 'ready']);
});

test('the router, the CLAUDE.md block and the station say the route; other lines are unchanged', async (t) => {
  const root = await project(t, splitPreset(BACK, 'refined, ready'));
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit(PACK).git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.ok(diag.ok, diag.toText());
  const read = (p: string) => readFile(join(root, p), 'utf8');
  const router = await read('.claude/skills/factory/SKILL.md');
  assert.match(router, /The stamp of `factory-decide` does not end this route: [^\n]*`route: <name>`[^\n]*\n {3}- `quick`: the route is over\.\n {3}- `full`:\n {6}3\. `factory-slice`/);
  assert.match(router, /Back: when the comment of `factory-slice` ends with `route: back`, the next station is `factory-decide`\./);
  assert.match(await read('CLAUDE.md'), /- Story: refine → decide; after decide, by the `route` of its decision: `quick` ends there, `full` → slice; back, `back`: slice → decide\n/);
  assert.match(await read('.claude/skills/factory-slice/SKILL.md'), /`refined` \(status "Refinada"\) when the decision of `decide` ends with `route: full`/);
  // The station a loop goes back to says it comes in with what `from` delivers (R17).
  assert.match(await read('.claude/skills/factory-decide/SKILL.md'), /`ready` \(status "Pronto para dev"\) when the comment of `slice` ends with `route: back`, back from it/);
});

test('the example preset: the bug line splits after decide, and its routes end on a plant on 4', async () => {
  const diag = new Diagnostics();
  const preset = (await loadPreset(presetExampleDir(), 'presets/example', '0.43.0', diag))!;
  const text = (await readFile(join(presetExampleDir(), 'compat/1.3.0-products.yaml'), 'utf8')).replace(/\r\n/g, '\n');
  const config = parseFactoryConfig(text, diag)!;
  checkChain(preset, config.origin, 'presets/example', diag);
  assert.deepEqual(diag.errors, []);
  const bug = preset.lines.find((l) => l.name === 'bug')!;
  assert.deepEqual(linePaths(bug), [
    { route: 'direct', stations: ['diagnose', 'decide'], delivers: 'ready' },
    { route: 'spec', stations: ['diagnose', 'decide', 'spec'], delivers: 'specified' },
  ]);
  assert.equal(preset.stations.find((s) => s.id === 'spec')!.accepts.includes('ready'), false);
  // Going on to tickets would end the route in ready, which decide takes again: a way back.
  bug.routes![1] = { name: 'spec', stations: ['spec', 'tickets'], delivers: 'ready' };
  const longer = new Diagnostics();
  checkChain(preset, config.origin, 'presets/example', longer);
  assert.deepEqual(longer.errors.map((e) => [e.code, e.field]), [['route-without-final-product', 'lines.bug.routes.spec']]);
});
