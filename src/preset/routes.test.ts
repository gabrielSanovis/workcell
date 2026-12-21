import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { Diagnostics } from '../config/diagnostics.js';
import { loadFactory } from '../factory.js';
import { buildGraph, graphMermaid } from '../generate/graph.js';
import { setLocale } from '../i18n/index.js';
import { fakeGit, PROJECT_CONFIG_V3, PROJECT_CONFIG_V4, tempDir, writeTree } from '../testing/fixtures.js';
import { linePaths } from './model.js';
import { loadPreset } from './preset.js';
import { presetExampleDir } from '../testing/fixtures.js';

/** Routes and loops of a line (issue #106, spec 007 R16 to R19). */

setLocale('en');

type T = Parameters<typeof tempDir>[0];

const station = (id: string, receives: string, delivers: string): string =>
  `---\nid: ${id}\nissueTypes: [Story]\nreceives: [${receives}]\ndelivers: ${delivers}\nwrites: [transition_issue]\ndefaultMachine: m-${id}\n` +
  `inspection:\n  maxReturns: 1\n  checks: [ok]\n---\nContract.\n`;
const machine = (id: string): string =>
  `---\nstation: ${id}\nversion: 1.0.0\ntooling: { pack: exemplo, skill: entrevista }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [transition_issue]\n---\nMachine.\n`;

/**
 * A `presetSchema: 2` preset with one Story line: refinar → refined, decidir keeps refined and splits
 * it: `rapido` ends there, `completo` goes on to fatiar → ready.
 */
function splitPreset(line: string, decidir = 'refined', fatiar = ''): Record<string, string> {
  const yaml =
    'presetSchema: 2\nname: preset-exemplo\nversion: 1.2.0\nmotor: ">=0.1.0 <1.0.0"\nproducts:\n  refined: {}\n  ready: {}\n' +
    `lines:\n  story:\n${line}` +
    'packs:\n  exemplo: { source: "https://example.invalid/skills", ref: v1.0.0, exclude: [setup] }\nprices:\n  sonnet: { input: 3, output: 15 }\n';
  const stations: [string, string, string][] = [['refinar', '', 'refined'], ['decidir', decidir, 'refined'], ['fatiar', fatiar, 'ready']];
  const files = Object.fromEntries(stations.flatMap(([id, ...rest]) => [[`stations/${id}.md`, station(id, ...rest)], [`machines/m-${id}.md`, machine(id)]]));
  return { 'preset.yaml': yaml, ...files };
}

const SPLIT = `    type: Story
    stations: [refinar, decidir]
    delivers: refined
    routes:
      rapido: { delivers: refined }
      completo: { stations: [fatiar], delivers: ready }
`;

async function project(t: T, preset: Record<string, string>, config = PROJECT_CONFIG_V4): Promise<string> {
  const root = await tempDir(t);
  await writeTree(root, { 'factory/factory.yaml': config, ...Object.fromEntries(Object.entries(preset).map(([k, v]) => [`factory/preset/${k}`, v])) });
  return root;
}

async function errors(t: T, preset: Record<string, string>, config = PROJECT_CONFIG_V4): Promise<[string, string][]> {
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
    { route: 'rapido', stations: ['refinar', 'decidir'], delivers: 'refined' },
    { route: 'completo', stations: ['refinar', 'decidir', 'fatiar'], delivers: 'ready' },
  ]);
  // The routes table the generators read keeps the line's own stations.
  assert.deepEqual(model!.preset.routes, { Story: ['refinar', 'decidir'] });
});

test('route-delivers-mismatch, broken-route and duplicate-route', async (t) => {
  const routes = (r: string) => `    type: Story\n    stations: [refinar, decidir]\n    delivers: refined\n    routes:\n${r}`;
  assert.deepEqual(await errors(t, splitPreset(routes('      rapido: { delivers: ready }\n'))), [['route-delivers-mismatch', 'lines.story.routes.rapido.delivers']]);
  assert.deepEqual(await errors(t, splitPreset(routes('      completo: { stations: [fatiar], delivers: refined }\n'))), [['route-delivers-mismatch', 'lines.story.routes.completo.delivers']]);
  assert.deepEqual(await errors(t, splitPreset(routes('      de-novo: { stations: [refinar], delivers: refined }\n'))), [['broken-route', 'lines.story.routes.de-novo.stations']]);
  assert.deepEqual(await errors(t, splitPreset(`${SPLIT}    loops:\n      rapido: { from: fatiar, to: decidir }\n`, 'refined, ready')), [['duplicate-route', 'lines.story.loops.rapido']]);
});

test('broken-loop: the loop has to go back, to a station that takes what the later one delivers', async (t) => {
  const loop = (l: string, decidir = 'refined') => splitPreset(`${SPLIT}    loops:\n      volta: ${l}\n`, decidir);
  assert.deepEqual(await errors(t, loop('{ from: decidir, to: fatiar }')), [['broken-loop', 'lines.story.loops.volta']]);
  assert.deepEqual(await errors(t, loop('{ from: fatiar, to: decidir }')), [['broken-loop', 'lines.story.loops.volta']]);
  assert.deepEqual(await errors(t, loop('{ from: fatiar, to: decidir }', 'refined, ready')), []);
});

test('on a plant on 4, a way back needs a loop, and a route never takes back its own product', async (t) => {
  // decidir also takes ready, which fatiar delivers at the end of the route `completo`.
  assert.deepEqual(await errors(t, splitPreset(SPLIT, 'refined, ready')), [['route-without-final-product', 'lines.story.routes.completo']]);
  assert.deepEqual(await errors(t, splitPreset(SPLIT, 'refined, ready'), PROJECT_CONFIG_V3), []);
  // The first station of a route enters through it: listing the split product, it takes an issue the
  // route `rapido` already ended in that product.
  assert.deepEqual(await errors(t, splitPreset(SPLIT, 'refined', 'refined')), [['route-without-final-product', 'lines.story.routes.rapido']]);
});

test('the graph draws each route from the split and each loop back', async (t) => {
  const root = await project(t, splitPreset(`${SPLIT}    loops:\n      volta: { from: fatiar, to: decidir }\n`, 'refined, ready'));
  const model = (await loadFactory(root, { motorVersion: '0.1.0' }, new Diagnostics()))!;
  const graph = buildGraph(model.config, model.preset);
  const routed = graph.edges.filter((e) => e.route).map((e) => `${e.from} ${e.kind} ${e.to} ${e.route}`);
  assert.deepEqual(routed, [
    'station:story/decidir route product:refined rapido',
    'line:story ends product:refined rapido',
    'station:story/decidir route station:story/fatiar completo',
    'line:story ends product:ready completo',
    'station:story/fatiar loop station:story/decidir volta',
  ]);
  const mermaid = graphMermaid(graph);
  assert.match(mermaid, /\n {2}s_story__decidir -->\|rapido\| p_refined\n {2}s_story__decidir -->\|completo\| s_story__fatiar\n/);
  assert.match(mermaid, /\n {2}s_story__fatiar -\.->\|volta\| s_story__decidir\n/);
  assert.deepEqual(graph.nodes.filter((n) => n.kind === 'product' && n.final).map((n) => n.name), ['refined', 'ready']);
});

test('the router, the CLAUDE.md block and the station say the route; other lines are unchanged', async (t) => {
  const root = await project(t, splitPreset(`${SPLIT}    loops:\n      volta: { from: fatiar, to: decidir }\n`, 'refined, ready'));
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.ok(diag.ok, diag.toText());
  const read = (p: string) => readFile(join(root, p), 'utf8');
  const router = await read('.claude/skills/factory/SKILL.md');
  assert.match(router, /O carimbo de `factory-decidir` não encerra este roteiro: [^\n]*`route: <nome>`[^\n]*\n {3}- `rapido`: o roteiro terminou\.\n {3}- `completo`:\n {6}3\. `factory-fatiar`/);
  assert.match(router, /Volta: quando o comentário de `factory-fatiar` termina com `route: volta`, a próxima estação é `factory-decidir`\./);
  assert.match(await read('CLAUDE.md'), /- Story: refinar → decidir; depois de decidir, pela `route` da decisão: `rapido` termina ali, `completo` → fatiar; volta, `volta`: fatiar → decidir\n/);
  assert.match(await read('.claude/skills/factory-fatiar/SKILL.md'), /`refined` \(status "Refinada"\) quando a decisão de `decidir` termina com `route: completo`/);
});

test('the example preset: the bug line splits after decide into direct and spec', async () => {
  const diag = new Diagnostics();
  const preset = await loadPreset(presetExampleDir(), 'presets/example', '0.43.0', diag);
  assert.deepEqual(diag.errors, []);
  const bug = preset!.lines.find((l) => l.name === 'bug')!;
  assert.deepEqual(linePaths(bug), [
    { route: 'direct', stations: ['diagnose', 'decide'], delivers: 'ready' },
    { route: 'spec', stations: ['diagnose', 'decide', 'spec', 'tickets'], delivers: 'ready' },
  ]);
  assert.equal(preset!.stations.find((s) => s.id === 'spec')!.accepts.includes('ready'), false);
});
