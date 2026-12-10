import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPreset } from '../preset/preset.js';
import { FAKE_GITHUB_TOKEN, miniPreset, tempDir, writeTree } from '../testing/fixtures.js';
import { Diagnostics, UNKNOWN_SCHEMA } from './diagnostics.js';
import { checkAgainstPreset, decisionTypeName, parseFactoryConfig, SCHEMA_OLD } from './factory-config.js';
import { parseMachine } from './machine.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

const BASE = `schemaVersion: 1
name: exemplo
preset:
  uses: ./factory/preset
tracker:
  type: jira
  mcpServer: mcp-atlassian
  mcpUrl: https://example.invalid/mcp
  project: DEMO
  states:
    refined: "Refinada"
    ready: "Pronto para dev"
`;

function parse(text: string) {
  const diag = new Diagnostics();
  const config = parseFactoryConfig(text, diag);
  return { config, diag, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort() };
}

async function againstPreset(t: Parameters<typeof tempDir>[0], text: string, projectMachines: Record<string, string> = {}, overrides: Record<string, string> = {}) {
  const dir = await tempDir(t);
  await writeTree(dir, miniPreset(overrides));
  const diag = new Diagnostics();
  const preset = await loadPreset(dir, 'factory/preset', '0.1.0', diag);
  assert.ok(preset);
  const config = parseFactoryConfig(text, diag);
  assert.ok(config, JSON.stringify(diag.errors));
  const machines = Object.entries(projectMachines).map(([name, md]) => parseMachine(name, md, `factory/machines/${name}.md`, 'projeto', diag)!);
  const setups = checkAgainstPreset(config, preset, 'factory/preset', machines, diag);
  return { config, setups, diag, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort() };
}

test('configuração mínima válida', () => {
  const { config, diag } = parse(BASE);
  assert.deepEqual(diag.errors, []);
  const tracker = {
    name: 'jira',
    type: 'jira',
    enabled: true,
    source: true,
    approval: 'ask',
    mcpServer: 'mcp-atlassian',
    mcpUrl: 'https://example.invalid/mcp',
    project: 'DEMO',
    states: { refined: 'Refinada', ready: 'Pronto para dev' },
    path: 'tracker',
  };
  assert.deepEqual(config, {
    schemaVersion: 1,
    name: 'exemplo',
    locale: 'en',
    preset: { uses: './factory/preset' },
    tracker,
    trackers: { jira: tracker },
    local: { states: {} },
    stations: {},
    defaults: {},
  });
});

test('configuração completa do contrato', () => {
  const { config, diag } = parse(
    BASE +
      `stations:
  refinar:
    machine: entrevista
    with: { perguntas: 5 }
  tickets:
defaults:
  engine: { model: sonnet, effort: medium }
limits:
  usdPerRun: 5
  minutesPerRun: 45
  stations:
    refinar: { minutesPerRun: 60 }
  enforce:
    env: FACTORY_ENFORCE_LIMITS
    default: true
access:
  apimKeyEnv: TRACKER_MCP_KEY
`,
  );
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(config?.stations, { refinar: { machine: 'entrevista', with: { perguntas: 5 } }, tickets: { with: {} } });
  assert.deepEqual(config?.defaults, { engine: { model: 'sonnet', effort: 'medium' } });
  assert.deepEqual(config?.limits, {
    usdPerRun: 5,
    minutesPerRun: 45,
    stations: { refinar: { minutesPerRun: 60 } },
    enforce: { env: 'FACTORY_ENFORCE_LIMITS', default: true },
  });
  assert.equal(config?.tracker.keyEnv, 'TRACKER_MCP_KEY');
});

test('limits sem enforce liga por padrão', () => {
  assert.deepEqual(parse(BASE + 'limits: { usdPerRun: 1 }\n').config?.limits, { usdPerRun: 1, stations: {}, enforce: { default: true } });
});

test('schemaVersion obrigatório e conhecido', () => {
  assert.deepEqual(parse(BASE.replace('schemaVersion: 1\n', '')).codes, ['schemaVersion|campo-obrigatorio']);
  const unknown = parse(BASE.replace('schemaVersion: 1', 'schemaVersion: 99'));
  assert.deepEqual(unknown.codes, [`schemaVersion|${UNKNOWN_SCHEMA}`]);
  assert.match(unknown.diag.errors[0]!.message, /Atualize o workcell/);
});

test('preset.uses obrigatório nas três formas', () => {
  for (const uses of ['./preset', '@acme/factory-preset@1.0.0', 'git+https://github.com/o/r#v1.0.0']) {
    assert.deepEqual(parse(BASE.replace('./factory/preset', `"${uses}"`)).codes, [], uses);
  }
  assert.deepEqual(parse(BASE.replace('./factory/preset', 'preset-exemplo')).codes, ['preset.uses|origem-invalida']);
  assert.deepEqual(parse(BASE.replace('  uses: ./factory/preset\n', '  {}\n')).codes, ['preset.uses|campo-obrigatorio']);
});

test('routes, inspection, accepts, produces e writes são recusados com os três caminhos', () => {
  const { codes, diag } = parse(BASE + 'routes:\n  Story: [refinar]\nstations:\n  refinar:\n    inspection: {}\n    writes: [create_issue]\n    accepts: []\n    produces: ready\n');
  assert.deepEqual(codes, [
    'routes|estrutura-do-preset',
    'stations.refinar.accepts|estrutura-do-preset',
    'stations.refinar.inspection|estrutura-do-preset',
    'stations.refinar.produces|estrutura-do-preset',
    'stations.refinar.writes|estrutura-do-preset',
  ]);
  for (const e of diag.errors) assert.match(e.message, /peça a quem mantém o preset, instale um fork do preset ou crie um preset local/);
});

test('campo que desliga invariante é recusado', () => {
  const { codes } = parse(BASE + 'approval: false\nstations:\n  refinar:\n    stamp: false\n');
  assert.deepEqual(codes, ['approval|invariante', 'stations.refinar.stamp|invariante']);
});

test('segredo só por nome de variável', () => {
  const { codes } = parse(BASE + 'access:\n  apimKeyEnv: "minha chave"\nlimits:\n  enforce: { env: "1x" }\n');
  assert.deepEqual(codes, ['access.apimKeyEnv|nome-de-variavel', 'limits.enforce.env|nome-de-variavel']);
  const leaked = parse(`${BASE}stations:\n  refinar:\n    with: { token: ${FAKE_GITHUB_TOKEN} }\n`);
  assert.deepEqual(leaked.codes, ['stations.refinar.with.token|segredo']);
});

test('limits com valores positivos', () => {
  const { codes } = parse(BASE + 'limits:\n  usdPerRun: 0\n  minutesPerRun: -1\n  stations:\n    refinar: { usdPerRun: "x" }\n  enforce: { default: "sim" }\n');
  assert.deepEqual(codes, [
    'limits.enforce.default|tipo-invalido',
    'limits.minutesPerRun|valor-invalido',
    'limits.stations.refinar.usdPerRun|valor-invalido',
    'limits.usdPerRun|valor-invalido',
  ]);
});

test('campos obrigatórios, tipos e campo desconhecido', () => {
  const { codes } = parse('schemaVersion: 1\nname: "nome com espaço"\npreset: {uses: ./p}\ntracker:\n  type: jira\n  mcpUrl: http://x\n  states: []\nextra: 1\n');
  assert.deepEqual(codes, [
    'extra|campo-desconhecido',
    'name|nome-invalido',
    'tracker.mcpServer|campo-obrigatorio',
    'tracker.mcpUrl|url-invalida',
    'tracker.project|campo-obrigatorio',
    'tracker.states|tipo-invalido',
  ]);
});

test('sintaxe inválida e arquivo que não é mapa', () => {
  assert.deepEqual(parse('a: [\n').codes, ['|sintaxe']);
  assert.deepEqual(parse('- 1\n').codes, ['|tipo-invalido']);
});

test('defaults.engine inválido e estados inválidos', () => {
  const { codes } = parse(BASE.replace('ready: "Pronto para dev"', 'ready: 3') + 'defaults:\n  engine: { model: opus }\n');
  assert.deepEqual(codes, ['defaults.engine.effort|campo-obrigatorio', 'tracker.states.ready|tipo-invalido']);
});

test('contra o preset: montagem com máquina padrão, parâmetros padrão e motor da máquina', async (t) => {
  const { setups, diag } = await againstPreset(t, BASE);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(
    setups.map((s) => [s.station.id, s.machine.name, s.engine, s.params]),
    [
      ['refinar', 'entrevista', { model: 'sonnet', effort: 'medium' }, { perguntas: 3 }],
      ['tickets', 'fatiador', { model: 'sonnet', effort: 'medium' }, {}],
    ],
  );
});

test('contra o preset: máquina do projeto, parâmetro preenchido e motor padrão', async (t) => {
  const own = '---\nstation: refinar\nversion: 2.0.0\ntooling: { pack: exemplo, skill: outra }\noperator: claude-code\ncan: [update_issue]\n---\n';
  const { setups, diag } = await againstPreset(
    t,
    BASE + 'stations:\n  refinar:\n    machine: propria\n    with: { perguntas: 5 }\ndefaults:\n  engine: { model: haiku, effort: low }\n',
    { propria: own },
  );
  assert.deepEqual(diag.errors, []);
  assert.deepEqual([setups[0]?.machine.name, setups[0]?.engine, setups[0]?.params], ['propria', { model: 'haiku', effort: 'low' }, { perguntas: 5 }]);
});

test('contra o preset: estação que o preset não tem, com os três caminhos', async (t) => {
  const { codes, diag } = await againstPreset(t, BASE + 'stations:\n  revisao-ux: {}\nlimits:\n  stations:\n    outra: { usdPerRun: 1 }\n');
  assert.deepEqual(codes, ['limits.stations.outra|estacao-desconhecida', 'stations.revisao-ux|estacao-desconhecida']);
  assert.match(diag.errors.find((e) => e.field === 'stations.revisao-ux')!.message, /factory\/preset@1\.2\.0\.\nPara mudar as estações/);
});

test('contra o preset: tracker.states para todo estado produzido e só estados do preset', async (t) => {
  const { codes } = await againstPreset(t, BASE.replace('    ready: "Pronto para dev"\n', '    pronto: "Pronto"\n'));
  assert.deepEqual(codes, ['tracker.states.pronto|estado-desconhecido', 'tracker.states.ready|estado-sem-traducao']);
});

test('contra o preset: with só com parâmetros declarados e do tipo declarado', async (t) => {
  const { codes } = await againstPreset(t, BASE + 'stations:\n  refinar:\n    with: { perguntas: "3", cor: azul }\n  tickets:\n    with: { x: 1 }\n');
  assert.deepEqual(codes, ['stations.refinar.with.cor|parametro-desconhecido', 'stations.refinar.with.perguntas|tipo-invalido', 'stations.tickets.with.x|parametro-desconhecido']);
});

test('contra o preset: máquina desconhecida, de outra estação e com permissão a mais', async (t) => {
  const wide = '---\nstation: refinar\nversion: 1.0.0\ntooling: { pack: exemplo, skill: s }\nengine: { model: opus, effort: high }\noperator: claude-code\ncan: [create_issue]\n---\n';
  const { codes } = await againstPreset(t, BASE + 'stations:\n  refinar:\n    machine: larga\n  tickets:\n    machine: nenhuma\n', { larga: wide });
  assert.deepEqual(codes, ['can|permissao-fora-da-estacao', 'stations.tickets.machine|maquina-desconhecida']);
  const other = await againstPreset(t, BASE + 'stations:\n  tickets:\n    machine: entrevista\n');
  // A máquina é do preset e foi escolhida no factory.yaml: o erro aponta o campo da escolha, não o arquivo do preset.
  assert.deepEqual(other.codes, ['stations.tickets.machine|maquina-de-outra-estacao', 'stations.tickets.machine|permissao-fora-da-estacao']);
  assert.ok(other.diag.errors.every((e) => e.file === 'factory/factory.yaml'), JSON.stringify(other.diag.errors));
});

test('contra o preset: máquina do projeto duplicada, de estação ou pacote inexistente, sem motor', async (t) => {
  const m = (station: string, pack: string, engine = '') =>
    `---\nstation: ${station}\nversion: 1.0.0\ntooling: { pack: ${pack}, skill: s }\n${engine}operator: claude-code\ncan: []\n---\n`;
  const { codes } = await againstPreset(t, BASE + 'stations:\n  refinar:\n    machine: sem-motor\n', {
    entrevista: m('refinar', 'exemplo'),
    solta: m('revisar', 'outro'),
    'sem-motor': m('refinar', 'exemplo'),
  });
  assert.deepEqual(codes, ['station|estacao-desconhecida', 'stations.refinar.machine|motor-ausente', 'tooling.pack|pacote-desconhecido', '|maquina-duplicada'].sort());
});

test('contra o preset: estação depreciada avisa, configurada ou não', async (t) => {
  const tickets = miniPreset()['stations/tickets.md']!.replace('inspection:', 'deprecated: { since: 1.2.0, removedIn: 2.0.0, replacedBy: refinar, reason: "Troca." }\ninspection:');
  const quiet = await againstPreset(t, BASE, {}, { 'stations/tickets.md': tickets });
  assert.deepEqual(quiet.diag.warnings.filter((w) => w.code !== SCHEMA_OLD).map((w) => [w.file, w.field]), [['factory/preset/stations/tickets.md', '']]);
  const loud = await againstPreset(t, BASE + 'stations:\n  tickets: {}\n', {}, { 'stations/tickets.md': tickets.replace('replacedBy: refinar, ', '') });
  assert.deepEqual(loud.diag.warnings.filter((w) => w.code !== SCHEMA_OLD).map((w) => [w.file, w.field]), [['factory/factory.yaml', 'stations.tickets']]);
  assert.match(loud.diag.warnings.filter((w) => w.code !== SCHEMA_OLD)[0]!.message, /depreciada desde 1\.2\.0 e sai na 2\.0\.0\. Troca\./);
  assert.match(quiet.diag.warnings.filter((w) => w.code !== SCHEMA_OLD)[0]!.message, /; use refinar/);
});

test('contra o preset: tracker.issueTypes traduz os tipos dos roteiros, o da subtarefa e o da decisão', async (t) => {
  const ok = await againstPreset(t, BASE.replace('  states:', '  issueTypes:\n    Story: "História"\n    Subtask: "Subtarefa"\n    Decision: "Tarefa"\n  states:'));
  assert.deepEqual(ok.codes, []);
  assert.deepEqual(ok.diag.warnings.filter((w) => w.code !== SCHEMA_OLD), []);
  assert.equal(decisionTypeName(ok.config!), 'Tarefa');
  assert.equal(decisionTypeName(parseFactoryConfig(BASE, new Diagnostics())!), 'Task', 'sem tradução, o padrão');
  const bad = await againstPreset(t, BASE.replace('  states:', '  issueTypes:\n    Bug: "Defeito"\n  states:'));
  assert.deepEqual(bad.codes, ['tracker.issueTypes.Bug|tipo-desconhecido']);
  assert.deepEqual(bad.diag.warnings.filter((w) => w.code !== SCHEMA_OLD).map((w) => w.code), ['roteiro-sem-tipo']);
  assert.match(bad.diag.warnings.filter((w) => w.code !== SCHEMA_OLD)[0]!.message, /o roteiro Story fica indisponível/);
});
