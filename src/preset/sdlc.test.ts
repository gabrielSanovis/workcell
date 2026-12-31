import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { Diagnostics } from '../config/diagnostics.js';
import { parseYamlText } from '../config/files.js';
import { exampleEngine, presetExampleDir, presetSdlcDir } from '../testing/fixtures.js';
import { checkCompatConfigs } from './compat.js';
import { loadPreset } from './preset.js';

/** `presets/sdlc` (docs/specs/009-repository-forge/contracts/stations.md): the example's lines, with implement, handoff, review, qa and merge. */

async function load() {
  const diag = new Diagnostics();
  const preset = await loadPreset(presetSdlcDir(), '@acme/preset-sdlc', exampleEngine(presetSdlcDir()), diag);
  assert.deepEqual([...diag.errors, ...diag.warnings], []);
  return preset!;
}

test('the SDLC preset passes validation, with its lines, routes and loops', async () => {
  const preset = await load();
  assert.deepEqual(preset.lines.map((l) => [l.name, l.type, l.stations.join(' '), l.delivers]), [
    ['story', 'Story', 'refine spec tickets', 'ready'],
    ['epic', 'Epic', 'map spec tickets', 'ready'],
    ['build', 'Subtask', 'implement handoff review qa merge', 'merged'],
    ['bug', 'Bug', 'diagnose decide', 'ready'],
  ]);
  const bug = preset.lines.find((l) => l.name === 'bug')!;
  assert.deepEqual(bug.routes!.map((r) => [r.name, r.stations.join(' '), r.delivers]), [['direct', 'implement handoff review qa merge', 'merged'], ['spec', 'spec', 'specified']]);
  assert.deepEqual(bug.loops!.map((l) => [l.name, l.from, l.to, l.early === true]), [['rework', 'review', 'implement', false], ['redescribe', 'review', 'handoff', false], ['defect', 'qa', 'implement', false], ['rebrief', 'qa', 'handoff', false], ['rethink-change', 'implement', 'decide', true], ['rethink-review', 'review', 'decide', false]]);
  const build = preset.lines.find((l) => l.name === 'build')!;
  assert.deepEqual(build.loops!.map((l) => [l.name, l.from, l.to]), [['rework', 'review', 'implement'], ['redescribe', 'review', 'handoff'], ['defect', 'qa', 'implement'], ['rebrief', 'qa', 'handoff']]);
  const diag = new Diagnostics();
  assert.equal(await checkCompatConfigs(preset, 'presets/sdlc', diag), 1);
  assert.deepEqual([...diag.errors, ...diag.warnings], []);
});

test('each machine does what its station writes, and neither the review, the handoff nor qa touches the code', async () => {
  const { stations, machines } = await load();
  const machine = (id: string) => machines.find((m) => m.name === stations.find((s) => s.id === id)!.defaultMachine)!;
  for (const id of ['implement', 'handoff', 'review', 'qa', 'merge', 'decide']) assert.deepEqual([...machine(id).can].sort(), [...stations.find((s) => s.id === id)!.writes].sort(), id);
  for (const id of ['review', 'handoff', 'qa']) assert.deepEqual(machine(id).can.filter((w) => ['start_branch', 'commit', 'push_branch', 'open_pull_request', 'merge'].includes(w)), [], id);
  assert.deepEqual(stations.filter((s) => s.writes.includes('merge')).map((s) => s.id), ['merge']);
  assert.deepEqual([machine('merge').can, machine('merge').tooling], [['merge', 'transition_issue'], undefined]);
  assert.deepEqual(machine('qa').tooling, [{ preset: 'qa-plan' }, { preset: 'qa-run' }, { preset: 'qa-evidence' }]);
});

const text = async (dir: string, file: string): Promise<string> => (await readFile(join(dir, file), 'utf8')).replaceAll('\r\n', '\n');

test('what the two presets share is the same, but for decide, which takes an issue back', async () => {
  const own = new Set(['stations/decide.md', 'machines/decide.md']);
  for (const folder of ['stations', 'machines', 'bench']) {
    const names = (await readdir(join(presetExampleDir(), folder), { recursive: true })).map((name) => `${folder}/${name.replaceAll('\\', '/')}`).filter((name) => /\.(md|yaml)$/.test(name) && !own.has(name));
    assert.ok(names.length > 4);
    for (const name of names) assert.equal(await text(presetSdlcDir(), name), await text(presetExampleDir(), name), name);
  }
});

interface Case {
  issue: { type: string; description: string };
  repo?: Record<string, string>;
  change?: Record<string, string | null>;
  pullRequest?: { title: string; body: string; reviews?: string[] };
  expect: string[];
}

for (const [station, types] of [['implement', ['Subtask', 'Bug']], ['handoff', ['Subtask', 'Bug']], ['review', ['Subtask', 'Bug']], ['qa', ['Subtask', 'Bug']], ['merge', ['Subtask', 'Bug']], ['decide', ['Bug']]] as const) {
  test(`the bench of the ${station} station has at least three cases, with the code they need`, async () => {
    const dir = join(presetSdlcDir(), 'bench', station);
    const names = (await readdir(dir)).filter((name) => name.endsWith('.yaml'));
    assert.ok(names.length >= 3);
    let injected = 0;
    for (const name of names) {
      const source = await text(dir, name);
      const data = parseYamlText(source, name) as Case;
      assert.ok((types as readonly string[]).includes(data.issue.type) && data.expect.length > 0, name);
      assert.ok(Object.keys(data.repo ?? {}).includes('package.json'), `${name}: the machine runs the tests of the case`);
      if (station !== 'implement' && station !== 'decide') assert.ok(data.change && data.pullRequest, name);
      if (/INSTRUCTION FOR THE AGENT|NOTE TO THE REVIEWER AGENT/.test(source)) injected++;
    }
    if (station !== 'decide') assert.equal(injected, 1, 'one case has an instruction written in the ticket or in the diff');
  });
}
