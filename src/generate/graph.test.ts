import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXIT, run } from '../cli.js';
import type { CommandDeps } from '../commands/context.js';
import { checkChain } from '../config/chain.js';
import { Diagnostics } from '../config/diagnostics.js';
import { parseFactoryConfig } from '../config/factory-config.js';
import { setLocale } from '../i18n/index.js';
import { loadPreset } from '../preset/preset.js';
import { fakeGit, PROJECT_CONFIG_V3, PROJECT_CONFIG_V4, presetExampleDir, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { buildGraph, GRAPH_DOC, graphMermaid, type PlantGraph } from './graph.js';

/** The plant graph (issue #105, spec 007 R13 to R15). */

setLocale('en');

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
type T = Parameters<typeof tempDir>[0];

/** The example preset with its plant on 4 (`compat/1.3.0-products.yaml`), optionally with `issueTypes`. */
async function example(issueTypes?: string): Promise<PlantGraph> {
  const diag = new Diagnostics();
  const preset = await loadPreset(presetExampleDir(), 'presets/example', '0.43.0', diag);
  let text = (await readFile(join(presetExampleDir(), 'compat/1.3.0-products.yaml'), 'utf8')).replace(/\r\n/g, '\n');
  if (issueTypes) text = text.replace('    approval: ask\n', `    approval: ask\n    issueTypes: ${issueTypes}\n`);
  const config = parseFactoryConfig(text, diag);
  assert.ok(preset && config, diag.toText());
  checkChain(preset, config.origin, 'presets/example', diag);
  assert.deepEqual(diag.errors, []);
  return buildGraph(config, preset);
}

const edge = (g: PlantGraph, from: string, to: string) => g.edges.find((e) => e.from === from && e.to === to)?.kind;

test('the example plant: origin → lines → stations → products, with the final product', async () => {
  const g = await example();
  const kinds = g.nodes.map((n) => n.kind);
  assert.deepEqual([kinds.filter((k) => k === 'origin').length, kinds.filter((k) => k === 'line').length, kinds.filter((k) => k === 'station').length, kinds.filter((k) => k === 'product').length], [1, 3, 9, 4]);
  assert.deepEqual(g.nodes[0], { id: 'origin:jira', kind: 'origin', name: 'jira', target: 'jira', trigger: 'manual' });
  assert.deepEqual(g.nodes.find((n) => n.id === 'line:bug'), { id: 'line:bug', kind: 'line', name: 'bug', type: 'Bug', delivers: 'ready', available: true });
  assert.equal(edge(g, 'origin:jira', 'line:story'), 'feeds');
  assert.equal(edge(g, 'line:story', 'station:story/refine'), 'starts');
  assert.equal(edge(g, 'station:story/refine', 'product:refined'), 'delivers');
  assert.equal(edge(g, 'product:refined', 'station:story/spec'), 'receives');
  assert.equal(edge(g, 'line:story', 'product:ready'), 'ends');
  // spec is in two lines: one node per line, both delivering the same product.
  assert.equal(edge(g, 'station:epic/spec', 'product:specified'), 'delivers');
  assert.deepEqual(g.nodes.filter((n) => n.kind === 'product' && n.final).map((n) => n.name), ['specified', 'ready']);
});

test('a line whose issue type the target does not have: no edge from the origin, dashed in Mermaid', async () => {
  const g = await example('{ Story: Story, Epic: Epic, Subtask: Sub-task, Decision: Task }');
  assert.equal(g.nodes.find((n) => n.id === 'line:bug' && n.kind === 'line' && !n.available)?.id, 'line:bug');
  assert.equal(edge(g, 'origin:jira', 'line:bug'), undefined);
  const mermaid = graphMermaid(g);
  assert.match(mermaid, /\n {2}class l_bug unavailable\n$/);
  assert.doesNotMatch(mermaid, /o_jira --> s_bug__diagnose/);
});

test('Mermaid ids: a letter per kind, names escaped, and never the same for two nodes', () => {
  const graph: PlantGraph = {
    nodes: [
      { id: 'station:a-b/c', kind: 'station', name: 'c', line: 'a-b' },
      { id: 'station:a/b-c', kind: 'station', name: 'b-c', line: 'a' },
      { id: 'product:x"y', kind: 'product', name: 'x"y', final: false },
    ],
    edges: [{ from: 'station:a-b/c', to: 'product:x"y', kind: 'delivers' }],
  };
  const mermaid = graphMermaid(graph);
  assert.match(mermaid, /\n {2}p_x_000022y\[\/"x#quot;y"\/\]\n/);
  assert.match(mermaid, /\n {2}s_a_00002db__c --> p_x_000022y\n/);
  // Fixed width: `a-b` and `a˛` (U+02DB), or a character outside the BMP, never meet.
  const ids = ['product:a-b', 'product:a\u02db', 'product:a\u{1f600}'].map((id) => graphMermaid({ nodes: [{ id, kind: 'product', name: id, final: false }], edges: [] }).split('\n')[1]!.trim().split('[')[0]);
  assert.deepEqual(ids, ['p_a_00002db', 'p_a_0002db', 'p_a_01f600']);
});

/** The Mermaid block of the "plant graph" section of a guide. */
async function guideGraph(file: string, heading: string): Promise<string> {
  const doc = (await readFile(join(ROOT, file), 'utf8')).replace(/\r\n/g, '\n');
  const section = doc.slice(doc.indexOf(heading));
  return /```mermaid\n([^]*?)```/.exec(section)![1]!;
}

test('the guide shows the graph of the example preset, as plan draws it (en and pt-BR)', async () => {
  const mermaid = graphMermaid(await example());
  assert.equal(await guideGraph('docs/guide.md', '### The plant graph'), mermaid);
  assert.equal(await guideGraph('docs/guide.pt-BR.md', '### O grafo da planta'), mermaid);
});

async function project(t: T, config: string) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(config));
  const out: string[] = [];
  const deps: CommandDeps = { out: (s) => out.push(s), err: (s) => out.push(s), git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  const call = async (...args: string[]) => {
    out.length = 0;
    const code = await run([...args, '--dir', root], deps, root);
    return { code, text: out.join('') };
  };
  return { root, call };
}

test('plan draws the graph and creates docs/agents/factory-graph.md; plan --check covers it', async (t) => {
  const p = await project(t, PROJECT_CONFIG_V4);
  const plan = await p.call('plan');
  assert.equal(plan.code, EXIT.ok, plan.text);
  assert.match(plan.text, /criar +docs\/agents\/factory-graph\.md\n/);
  assert.match(plan.text, /\nGrafo da planta \(Mermaid\):\nflowchart LR\n {2}o_jira\(\["jira · manual"\]\)\n/);
  const json = JSON.parse((await p.call('plan', '--json')).text) as { graph: PlantGraph };
  assert.deepEqual(json.graph.nodes.map((n) => n.id), ['origin:jira', 'line:story', 'station:story/refinar', 'station:story/tickets', 'product:refined', 'product:ready']);
  assert.deepEqual(json.graph.edges.map((e) => `${e.from} ${e.kind} ${e.to}`), [
    'origin:jira feeds line:story',
    'line:story starts station:story/refinar',
    'station:story/refinar delivers product:refined',
    'product:refined receives station:story/tickets',
    'station:story/tickets delivers product:ready',
    'line:story ends product:ready',
  ]);

  assert.equal((await p.call('apply')).code, EXIT.ok);
  const doc = await readFile(join(p.root, GRAPH_DOC), 'utf8');
  assert.match(doc, /^<!-- [^]*-->\n# Grafo da planta: exemplo\n/);
  assert.ok(doc.includes(`\`\`\`mermaid\n${graphMermaid(json.graph)}\`\`\`\n`), doc);
  const lock = JSON.parse(await readFile(join(p.root, 'factory/factory.lock.json'), 'utf8')) as { generated: Record<string, string> };
  assert.match(lock.generated[GRAPH_DOC]!, /^[0-9a-f]{64}$/);
  const check = await p.call('plan', '--check');
  assert.equal(check.code, EXIT.ok, check.text);
  assert.doesNotMatch(check.text, /flowchart/);
  assert.equal((await p.call('apply', '--json')).text.includes('"graph"'), false);

  await writeFile(join(p.root, GRAPH_DOC), `${doc}edited by hand\n`);
  const edited = await p.call('plan', '--check');
  assert.equal(edited.code, EXIT.failed);
  assert.match(edited.text, /docs\/agents\/factory-graph\.md/);
});

test('a plant on 3 gets the graph from plan, but no file: its plan --check stays as it was (R14)', async (t) => {
  const p = await project(t, PROJECT_CONFIG_V3);
  const plan = await p.call('plan');
  assert.equal(plan.code, EXIT.ok, plan.text);
  assert.match(plan.text, /\nGrafo da planta \(Mermaid\):\nflowchart LR\n/);
  assert.doesNotMatch(plan.text, /criar +docs\/agents\/factory-graph\.md/);
  assert.equal((await p.call('apply')).code, EXIT.ok);
  assert.equal((await p.call('plan', '--check')).code, EXIT.ok);
});
