import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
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
import { sha256Text } from '../util/hash.js';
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

/* Loops that leave before the delivery, and a line whose first station a loop returns to (spec 009 R14, R16). */

/** The Story line without routes: refine → refined, decide → decided, slice → ready; `slice` can comment. */
function loopPreset(loops: string, receives: { refine?: string; decide?: string } = {}, writes = 'add_comment, transition_issue'): Record<string, string> {
  const files = splitPreset(`    type: Story\n    stations: [refine, decide, slice]\n    delivers: ready\n    loops:\n${loops}`);
  const can = (text: string) => text.replace(/^(writes|can): .*$/m, `$1: [${writes}]`);
  return {
    ...files,
    'preset.yaml': files['preset.yaml']!.replace('  refined: {}\n', '  refined: {}\n  decided: {}\n'),
    'stations/refine.md': station('refine', receives.refine ?? '', 'refined'),
    'stations/decide.md': station('decide', receives.decide ?? 'refined', 'decided'),
    'stations/slice.md': can(station('slice', 'decided', 'ready')),
    'machines/m-slice.md': can(machine('slice')),
  };
}

const LOOP_PLANT = `${PLANT}  decided:\n    lives:\n      jira: { status: "Decidida" }\n`;
const EARLY = '      rethink: { from: slice, to: decide, early: true }\n';

/** Applies the plant and returns every generated file but the lockfile and the bundles, by path. */
async function generated(t: T, preset: Record<string, string>, config: string): Promise<Record<string, string>> {
  const root = await project(t, preset, config);
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit(PACK).git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.ok(diag.ok, diag.toText());
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name).slice(root.length + 1).replaceAll('\\', '/');
    if (entry.isFile() && !path.startsWith('factory/') && !path.endsWith('.mjs')) files[path] = await readFile(join(root, path), 'utf8');
  }
  return files;
}

test('an early loop: `to` does not have to receive what `from` delivers, and `from` has to write add_comment', async (t) => {
  assert.deepEqual(await errors(t, loopPreset(EARLY), LOOP_PLANT), []);
  assert.deepEqual(await errors(t, loopPreset(EARLY.replace(', early: true', '')), LOOP_PLANT), [['broken-loop', 'lines.story.loops.rethink']]);
  assert.deepEqual(await errors(t, loopPreset(EARLY, {}, 'transition_issue'), LOOP_PLANT), [['broken-loop', 'lines.story.loops.rethink']]);
  assert.deepEqual(await errors(t, loopPreset('      rethink: { from: refine, to: slice, early: true }\n'), LOOP_PLANT), [['broken-loop', 'lines.story.loops.rethink']]);
  assert.deepEqual(await errors(t, loopPreset(EARLY.replace('true', '"yes"'), { decide: 'refined, ready' }), LOOP_PLANT), [['invalid-type', 'lines.story.loops.rethink.early']]);
});

test('an early loop does not declare the way back of a delivered product', async (t) => {
  // decide also takes ready: the issue could come back with it, and only the early way out is declared.
  assert.deepEqual(await errors(t, loopPreset(EARLY, { decide: 'refined, ready' }), LOOP_PLANT), [['line-without-final-product', 'lines.story']]);
  const both = `${EARLY}      again: { from: slice, to: decide }\n`;
  assert.deepEqual(await errors(t, loopPreset(both, { decide: 'refined, ready' }), LOOP_PLANT), []);
});

test('a line may start at a station a declared loop returns to', async (t) => {
  const back = '      rework: { from: slice, to: refine }\n';
  assert.deepEqual(await errors(t, loopPreset(back, { refine: 'ready' }), LOOP_PLANT), []);
  // The other product it receives still has no source, and an early loop brings no product.
  assert.deepEqual(await errors(t, loopPreset(back, { refine: 'ready, refined' }), LOOP_PLANT), [['product-without-origin', 'lines.story']]);
  assert.deepEqual(await errors(t, loopPreset('      rework: { from: slice, to: refine, early: true }\n', { refine: 'ready' }), LOOP_PLANT), [
    ['product-without-origin', 'lines.story'],
    ['line-without-final-product', 'lines.story'],
  ]);
  const files = await generated(t, loopPreset(back, { refine: 'ready' }), LOOP_PLANT);
  assert.match(files['.claude/skills/factory-refine/SKILL.md']!, /Entry: new issue, with no factory state yet \(Story\), or `ready` \(status "Pronto para dev"\) when the comment of `slice` ends with `route: rework`, back from it\./);
});

test('the graph marks an early loop, in the edges and in Mermaid', async (t) => {
  const root = await project(t, loopPreset(`${EARLY}      again: { from: slice, to: decide }\n`, { decide: 'refined, ready' }), LOOP_PLANT);
  const model = (await loadFactory(root, { motorVersion: '0.1.0' }, new Diagnostics()))!;
  const graph = buildGraph(model.config, model.preset);
  const loop = { from: 'station:story/slice', to: 'station:story/decide', kind: 'loop' };
  assert.deepEqual(graph.edges.filter((e) => e.kind === 'loop'), [{ ...loop, route: 'rethink', early: true }, { ...loop, route: 'again' }]);
  assert.match(graphMermaid(graph), /\n {2}s_story__slice -\.->\|"rethink \(early\)"\| s_story__decide\n {2}s_story__slice -\.->\|again\| s_story__decide\n/);
});

test('the generated texts of an early loop: how the station leaves, where the next one enters, and the router', async (t) => {
  const files = await generated(t, loopPreset(EARLY), LOOP_PLANT);
  assert.match(files['CLAUDE.md']!, /- Story: refine → decide → slice; back before the delivery, `rethink`: slice → decide\n/);
  assert.match(files['.claude/skills/factory/SKILL.md']!, / {3}Back before the delivery: when the last write of the factory on the issue is a comment of `factory-slice` that ends with `route: rethink`, the next station is `factory-decide`, whatever the status\. This comes before the rules about the status/);
  const slice = files['.claude/skills/factory-slice/SKILL.md']!;
  assert.match(slice, /- Leaving before the delivery \(Story, back to `decide`\): when the contract above sends the issue back\n {2}without `ready`, the batch has only `add_comment` on this issue, with no transition and no other write,\n {2}and the last comment ends with the line `route: rethink`\. The issue keeps the status it has\.\n\n## Steps/);
  assert.match(files['.claude/skills/factory-decide/SKILL.md']!, /`refined` \(status "Refinada"\) or any status, when the last write of the factory on the issue is a comment of `slice` that ends with `route: rethink`, back from it before the delivery\./);
  assert.match(files['docs/agents/factory-graph.md']!, /"rethink \(early\)"/);
  const pt = await generated(t, loopPreset(EARLY), LOOP_PLANT.replace('name: exemplo\n', 'name: exemplo\nlocale: pt-BR\n'));
  assert.match(pt['.claude/skills/factory-slice/SKILL.md']!, /- Saída antes da entrega \(Story, de volta para `decide`\): [\s\S]*termina com a linha `route: rethink`\./);
  assert.match(pt['.claude/skills/factory/SKILL.md']!, / {3}Volta antes da entrega: quando a última escrita da fábrica na issue é um comentário de `factory-slice`/);
});

// sha256 of each text at commit ae8c396, before `early` existed. Another change to these texts updates them.
const BEFORE_EARLY = {
  '.claude/skills/factory/SKILL.md': '368090aa7710ad86',
  '.claude/skills/factory-decide/SKILL.md': 'd44d52ff5ec0baed',
  '.claude/skills/factory-refine/SKILL.md': '0b5e268d0591f980',
  '.claude/skills/factory-slice/SKILL.md': 'e95cda31c84d4b1a',
  'CLAUDE.md': 'f79697c11c59dd1e',
  'docs/agents/factory-graph.md': '490d73b831b2186a',
};

test('without an early loop, the texts this feature touches are the ones of before it, byte for byte', async (t) => {
  const files = await generated(t, splitPreset(BACK, 'refined, ready'), PLANT);
  assert.deepEqual(Object.fromEntries(Object.keys(BEFORE_EARLY).map((p) => [p, sha256Text(files[p]!).slice(0, 16)])), BEFORE_EARLY);
  // `early: false` is the default: the same files, all of them.
  assert.deepEqual(await generated(t, splitPreset(BACK.replace('to: decide }', 'to: decide, early: false }'), 'refined, ready'), PLANT), files);
});

test('the lines of the spec 009 contract (build and bug, with rework and both rethinks) validate', async (t) => {
  const yaml = splitPreset('')['preset.yaml']!
    .replace('  refined: {}\n', '  specified: {}\n  change: {}\n  review-report: {}\n')
    .replace(
      '  story:\n',
      `  build:
    type: Subtask
    stations: [implement, review]
    delivers: review-report
    loops:
      rework: { from: review, to: implement }
  bug:
    type: Bug
    stations: [diagnose, decide]
    delivers: ready
    routes:
      direct: { stations: [implement, review], delivers: review-report }
      spec: { stations: [spec], delivers: specified }
    loops:
      rework: { from: review, to: implement }
      rethink-change: { from: implement, to: decide, early: true }
      rethink-review: { from: review, to: decide }
`,
    );
  const stations: [string, string, string][] = [
    ['diagnose', '', 'ready'],
    ['decide', 'ready, review-report', 'ready'],
    ['spec', '', 'specified'],
    ['implement', 'review-report', 'change'],
    ['review', 'change', 'review-report'],
  ];
  const comments = (text: string) => text.replace(/^issueTypes: .*$/m, 'issueTypes: [Subtask, Bug]').replace('[transition_issue]', '[add_comment, transition_issue]');
  const files = Object.fromEntries(stations.flatMap(([id, ...flow]) => [[`stations/${id}.md`, comments(station(id, ...flow))], [`machines/m-${id}.md`, comments(machine(id))]]));
  const places = ['specified', 'change', 'review-report'].map((p) => `  ${p}:\n    lives:\n      jira: { status: "${p}" }\n`).join('');
  const plant = PLANT.replace(/ {2}refined:\n(?: {4,}.*\n)+/, '') + places;
  assert.deepEqual(await errors(t, { 'preset.yaml': yaml, ...files }, plant), []);
  // Without `early`, the loop starts after the delivery, and decide would have to receive the change.
  assert.deepEqual(await errors(t, { 'preset.yaml': yaml.replace(', early: true', ''), ...files }, plant), [['broken-loop', 'lines.bug.loops.rethink-change']]);
});
