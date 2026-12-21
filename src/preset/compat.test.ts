import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Diagnostics } from '../config/diagnostics.js';
import { exampleEngine, miniPreset, presetExampleDir, tempDir, writeTree } from '../testing/fixtures.js';
import { VERSION } from '../version.js';
import { checkAgainstPrevious, checkCompatConfigs } from './compat.js';
import type { Preset } from './model.js';
import { loadPreset } from './preset.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

const REVISAR =
  '---\nid: revisar\ntitle: revisar\nissueTypes: [Story]\naccepts: []\nproduces: refined\nwrites: [update_issue, transition_issue]\ndefaultMachine: revisor\n' +
  'inspection:\n  maxReturns: 2\n  checks: [tem critério de aceite]\n---\nContrato.\n';
const REVISOR = '---\nstation: revisar\nversion: 1.0.0\ntooling: { pack: exemplo, skill: entrevista }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [update_issue]\n---\nRevisa.\n';
const DEPRECATED = 'deprecated: { since: 1.3.0, removedIn: 2.0.0, replacedBy: revisar, reason: "A revisão substitui o refino." }\n';
const COMPAT_1_2 = 'schemaVersion: 1\nname: antiga\npreset:\n  uses: ./x\ntracker:\n  type: jira\n  mcpServer: mcp-atlassian\n  project: DEMO\n  states: { refined: "Refinada", ready: "Pronta" }\n';

/** O preset pequeno numa versão, com arquivos trocados ou tirados. */
async function version(t: Parameters<typeof tempDir>[0], v: string, change: (files: Record<string, string>) => void = () => {}): Promise<Preset> {
  const files = miniPreset();
  files['preset.yaml'] = files['preset.yaml']!.replace('version: 1.2.0', `version: ${v}`);
  change(files);
  const dir = await tempDir(t);
  await writeTree(dir, files);
  const diag = new Diagnostics();
  const preset = await loadPreset(dir, `preset-${v}`, VERSION, diag);
  assert.deepEqual(diag.errors, [], `o preset ${v} do teste tem de ser válido`);
  return preset!;
}

/** 1.3.0: uma estação nova (revisar) e a refinar depreciada, apontando a revisar. */
const minor13 = (f: Record<string, string>) => {
  f['stations/revisar.md'] = REVISAR;
  f['machines/revisor.md'] = REVISOR;
  f['stations/refinar.md'] = f['stations/refinar.md']!.replace('defaultMachine: entrevista\n', `defaultMachine: entrevista\n${DEPRECATED}`);
  f['compat/1.2.0-antiga.yaml'] = COMPAT_1_2;
};

/** 2.0.0: a refinar sai e a revisar assume o roteiro. */
const major20 = (f: Record<string, string>) => {
  minor13(f);
  delete f['stations/refinar.md'];
  delete f['machines/entrevista.md'];
  f['preset.yaml'] = f['preset.yaml']!.replace('Story: [refinar, tickets]', 'Story: [revisar, tickets]');
};

const codes = (diag: Diagnostics) => diag.errors.map((e) => e.code);

test('as configurações de compat/ do preset de exemplo validam contra a versão atual (FR-002g)', async () => {
  const diag = new Diagnostics();
  const preset = await loadPreset(presetExampleDir(), 'example', exampleEngine(), diag);
  assert.equal(await checkCompatConfigs(preset!, 'example', diag), 3);
  assert.deepEqual(diag.errors, []);
});

test('MINOR com estação nova e outra depreciada: a configuração antiga passa, com aviso da saída e da substituta (FR-002e, FR-002f)', async (t) => {
  const previous = await version(t, '1.2.0');
  const current = await version(t, '1.3.0', minor13);
  const diag = new Diagnostics();
  checkAgainstPrevious(current, previous, 'p', diag);
  assert.equal(await checkCompatConfigs(current, 'p', diag), 1);
  assert.deepEqual(diag.errors, []);
  const warning = diag.warnings.find((w) => w.code === 'deprecated-station')!;
  assert.match(warning.message, /refinar/);
  assert.match(warning.message, /2\.0\.0/);
  assert.match(warning.message, /revisar/);
});

test('MINOR que tira estação é recusada; MAJOR só tira estação depreciada antes', async (t) => {
  const v12 = await version(t, '1.2.0');
  const v13 = await version(t, '1.3.0', minor13);
  const removedInMinor = new Diagnostics();
  checkAgainstPrevious(await version(t, '1.4.0', major20), v13, 'p', removedInMinor);
  assert.deepEqual(codes(removedInMinor), ['station-removed', 'machine-removed', 'route-lost-station']);
  assert.match(removedInMinor.errors[0]!.message, /remover ou renomear estação só numa MAJOR, depois de depreciá-la numa MINOR/);

  const v20 = await version(t, '2.0.0', major20);
  const withoutDeprecation = new Diagnostics();
  checkAgainstPrevious(v20, v12, 'p', withoutDeprecation);
  assert.deepEqual(codes(withoutDeprecation), ['removal-without-deprecation']);
  const afterDeprecation = new Diagnostics();
  checkAgainstPrevious(v20, v13, 'p', afterDeprecation);
  assert.deepEqual(afterDeprecation.errors, []);
});

test('MINOR que muda o contrato de forma incompatível ou tira estado; versão que não sobe', async (t) => {
  const v12 = await version(t, '1.2.0');
  const diag = new Diagnostics();
  const changed = await version(t, '1.2.1', (f) => {
    f['stations/tickets.md'] = f['stations/tickets.md']!.replace('writes: [create_subtask, link_issues, transition_issue]', 'writes: [create_subtask, transition_issue]');
    f['machines/fatiador.md'] = f['machines/fatiador.md']!.replace('can: [create_subtask, link_issues, transition_issue]', 'can: [create_subtask, transition_issue]');
    f['stations/refinar.md'] = f['stations/refinar.md']!.replace('params:\n  perguntas: { type: number, default: 3 }\n', '').replace('{perguntas}', '3');
  });
  checkAgainstPrevious(changed, v12, 'p', diag);
  assert.deepEqual(codes(diag), ['incompatible-contract', 'incompatible-contract']);
  assert.match(diag.errors[0]!.message, /a estação refinar perdeu os parâmetros perguntas numa versão PATCH/);
  assert.match(diag.errors[1]!.message, /a estação tickets perdeu as escritas link_issues/);
  const same = new Diagnostics();
  checkAgainstPrevious(v12, v12, 'p', same);
  assert.deepEqual(codes(same), ['version-not-bumped']);
});

test('configuração de compat/ que deixou de valer é erro apontando o arquivo de exemplo', async (t) => {
  const broken = await version(t, '1.3.0', (f) => {
    f['compat/1.2.0-antiga.yaml'] = `${COMPAT_1_2}stations:\n  revisao-ux: { machine: x }\n`;
  });
  const diag = new Diagnostics();
  await checkCompatConfigs(broken, 'p', diag);
  assert.equal(diag.errors[0]!.file, 'p/compat/1.2.0-antiga.yaml');
  assert.equal(diag.errors[0]!.code, 'unknown-station');
  const empty = new Diagnostics();
  assert.equal(await checkCompatConfigs(await version(t, '1.2.0'), 'p', empty), 0);
  assert.deepEqual(codes(empty), ['empty-compat']);
});

test('MINOR que muda o tipo de um parâmetro, tira máquina do catálogo ou a muda de estação é recusada', async (t) => {
  const v12 = await version(t, '1.2.0');
  const retyped = await version(t, '1.3.0', (f) => {
    f['stations/refinar.md'] = f['stations/refinar.md']!.replace('perguntas: { type: number, default: 3 }', 'perguntas: { type: string, default: "3" }');
  });
  const diag = new Diagnostics();
  checkAgainstPrevious(retyped, v12, 'p', diag);
  assert.deepEqual(codes(diag), ['incompatible-contract']);
  assert.match(diag.errors[0]!.message, /mudou o tipo dos parâmetros perguntas \(number → string\)/);
  const moved = await version(t, '1.3.0', (f) => {
    f['machines/revisor.md'] = REVISOR;
    f['stations/revisar.md'] = REVISAR;
    f['compat/1.2.0-antiga.yaml'] = COMPAT_1_2;
  });
  const lost = new Diagnostics();
  checkAgainstPrevious(moved, await version(t, '1.2.0', (f) => {
    f['machines/revisor.md'] = REVISOR.replace('station: revisar', 'station: refinar').replace('can: [update_issue]', 'can: [update_issue]');
  }), 'p', lost);
  assert.deepEqual(codes(lost), ['machine-changed-station']);
});
