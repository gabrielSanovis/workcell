import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Diagnostics } from '../config/diagnostics.js';
import { miniPreset, tempDir, writeTree } from '../testing/fixtures.js';
import { loadPreset } from './preset.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

async function load(t: Parameters<typeof tempDir>[0], overrides: Record<string, string> = {}, motor = '0.1.0') {
  const dir = await tempDir(t);
  await writeTree(dir, miniPreset(overrides));
  const diag = new Diagnostics();
  const preset = await loadPreset(dir, 'preset', motor, diag);
  return { preset, diag, codes: diag.errors.map((e) => `${e.file}|${e.field}|${e.code}`) };
}

test('lê um preset válido', async (t) => {
  const { preset, diag } = await load(t);
  assert.deepEqual(diag.errors, []);
  assert.equal(preset?.name, 'preset-exemplo');
  assert.equal(preset?.version, '1.2.0');
  assert.deepEqual(preset?.states, ['refined', 'ready']);
  assert.deepEqual(preset?.routes, { Story: ['refinar', 'tickets'] });
  assert.deepEqual(preset?.packs, { exemplo: { source: 'https://example.invalid/skills', ref: 'v1.0.0', exclude: ['setup'] } });
  assert.deepEqual(preset?.prices, { sonnet: { input: 3, output: 15 } });
  assert.deepEqual(preset?.stations.map((s) => s.id), ['refinar', 'tickets']);
  const refinar = preset!.stations[0]!;
  assert.deepEqual(refinar.params, { perguntas: { type: 'number', default: 3 } });
  assert.deepEqual(refinar.inspection, { maxReturns: 2, checks: ['tem critério de aceite'] });
  assert.equal(refinar.body, 'Rodadas de {perguntas} perguntas.\n');
  assert.equal(refinar.title, 'refinar');
  assert.deepEqual(preset?.machines.map((m) => [m.name, m.origin]), [['entrevista', 'preset'], ['fatiador', 'preset']]);
});

test('presetSchema desconhecido para o CLI', async (t) => {
  const { preset, codes } = await load(t, { 'preset.yaml': 'presetSchema: 2\n' });
  assert.equal(preset, undefined);
  assert.deepEqual(codes, ['preset/preset.yaml|presetSchema|schema-desconhecida']);
});

test('motor fora da faixa do preset e faixa inválida', async (t) => {
  assert.deepEqual((await load(t, {}, '1.0.0')).codes, ['preset/preset.yaml|motor|motor-incompativel']);
  const yaml = miniPreset()['preset.yaml']!.replace('">=0.1.0 <1.0.0"', '"^0.1.0"');
  assert.deepEqual((await load(t, { 'preset.yaml': yaml })).codes, ['preset/preset.yaml|motor|faixa-invalida']);
});

test('preset ausente ou com sintaxe inválida', async (t) => {
  const dir = await tempDir(t);
  const diag = new Diagnostics();
  assert.equal(await loadPreset(dir, 'p', '0.1.0', diag), undefined);
  assert.equal(diag.errors[0]?.code, 'preset-ausente');
  assert.deepEqual((await load(t, { 'preset.yaml': 'a: [\n' })).codes, ['preset/preset.yaml||sintaxe']);
});

test('roteiro precisa encadear: o produces de uma estação está no accepts da seguinte', async (t) => {
  const tickets = miniPreset()['stations/tickets.md']!.replace('accepts: [refined]', 'accepts: [ready]');
  const { codes, diag } = await load(t, { 'stations/tickets.md': tickets });
  assert.deepEqual(codes, ['preset/preset.yaml|routes.Story|roteiro-quebrado']);
  assert.match(diag.errors[0]!.message, /refinar entrega refined, mas tickets só aceita ready/);
});

test('roteiro com estação inexistente, tipo não aceito e roteiro vazio', async (t) => {
  const yaml = miniPreset()['preset.yaml']!.replace('Story: [refinar, tickets]', 'Story: [refinar, revisar]\n  Bug: [refinar]\n  Task: []');
  const { codes } = await load(t, { 'preset.yaml': yaml });
  assert.deepEqual(codes.sort(), [
    'preset/preset.yaml|routes.Bug|tipo-nao-aceito',
    'preset/preset.yaml|routes.Story|estacao-desconhecida',
    'preset/preset.yaml|routes.Task|roteiro-vazio',
  ]);
});

test('estação: id igual ao arquivo, escritas do vocabulário, estados conhecidos, parâmetro com padrão', async (t) => {
  const ruim =
    '---\nid: Outro\nissueTypes: [Story]\naccepts: [novo]\nproduces: refined\nwrites: [delete_issue]\ndefaultMachine: entrevista\n' +
    'params:\n  a: { type: number, default: "3" }\n  b: { type: data, default: 1 }\ninspection:\n  maxReturns: 1.5\n  checks: []\n---\n';
  const { codes } = await load(t, { 'stations/refinar.md': ruim });
  assert.deepEqual(codes.sort(), [
    'preset/stations/refinar.md|id|id-invalido',
    'preset/stations/refinar.md|inspection.checks|inspecao-vazia',
    'preset/stations/refinar.md|inspection.maxReturns|valor-invalido',
    'preset/stations/refinar.md|params.a.default|parametro-sem-padrao',
    'preset/stations/refinar.md|params.b.type|valor-invalido',
    'preset/stations/refinar.md|writes|escrita-desconhecida',
  ]);
});

test('estado desconhecido, máquina padrão ausente e máquina com permissão a mais', async (t) => {
  const tickets = miniPreset()['stations/tickets.md']!.replace('produces: ready', 'produces: pronto').replace('defaultMachine: fatiador', 'defaultMachine: nenhuma');
  const entrevista = miniPreset()['machines/entrevista.md']!.replace('can: [update_issue', 'can: [create_issue, update_issue');
  const { codes } = await load(t, { 'stations/tickets.md': tickets, 'machines/entrevista.md': entrevista });
  assert.deepEqual(codes.sort(), [
    'preset/machines/entrevista.md|can|permissao-fora-da-estacao',
    'preset/stations/tickets.md|accepts/produces|estado-desconhecido',
    'preset/stations/tickets.md|defaultMachine|maquina-desconhecida',
  ]);
});

test('máquina de estação inexistente e de pacote desconhecido', async (t) => {
  const solta = miniPreset()['machines/fatiador.md']!.replace('station: tickets', 'station: revisar').replace('pack: exemplo', 'pack: outro');
  const { codes } = await load(t, { 'machines/solta.md': solta });
  assert.deepEqual(codes.sort(), ['preset/machines/solta.md|station|estacao-desconhecida', 'preset/machines/solta.md|tooling.pack|pacote-desconhecido']);
});

test('depreciação válida, depreciação com substituta inexistente e estação fora de roteiro', async (t) => {
  const deprecated = (replacedBy: string) =>
    miniPreset()['stations/tickets.md']!.replace(
      'inspection:',
      `deprecated: { since: 1.2.0, removedIn: 2.0.0, replacedBy: ${replacedBy}, reason: "troca" }\ninspection:`,
    );
  const ok = await load(t, { 'stations/tickets.md': deprecated('refinar') });
  assert.deepEqual(ok.codes, []);
  assert.deepEqual(ok.preset?.stations[1]?.deprecated, { since: '1.2.0', removedIn: '2.0.0', replacedBy: 'refinar', reason: 'troca' });
  const ruim = await load(t, { 'stations/tickets.md': deprecated('nova') });
  assert.deepEqual(ruim.codes, ['preset/stations/tickets.md|deprecated.replacedBy|estacao-desconhecida']);
  const yaml = miniPreset()['preset.yaml']!.replace('Story: [refinar, tickets]', 'Story: [refinar]');
  const solta = await load(t, { 'preset.yaml': yaml });
  assert.deepEqual(solta.codes, []);
  assert.deepEqual(solta.diag.warnings.map((w) => w.code), ['estacao-fora-de-roteiro']);
});

test('campos de preço, pacote e cabeçalho inválidos', async (t) => {
  const yaml =
    'presetSchema: 1\nname: x\nversion: "1"\nmotor: ">=0.1.0"\nstates: [refined, ready]\nroutes: {}\n' +
    'packs:\n  p: { source: s }\nprices:\n  opus: { input: -1, output: 2 }\nextra: 1\n';
  const { codes, preset } = await load(t, { 'preset.yaml': yaml });
  assert.equal(preset, undefined);
  assert.deepEqual(codes.sort(), [
    'preset/preset.yaml|extra|campo-desconhecido',
    'preset/preset.yaml|packs.p.ref|campo-obrigatorio',
    'preset/preset.yaml|prices.opus.input|valor-invalido',
    'preset/preset.yaml|version|versao-invalida',
  ]);
});

test('arquivo de estação sem cabeçalho', async (t) => {
  const { codes } = await load(t, { 'stations/refinar.md': 'sem cabeçalho\n' });
  assert.ok(codes.includes('preset/stations/refinar.md||sintaxe'));
});
