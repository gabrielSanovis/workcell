import { readFileSync } from 'node:fs';
import { BOARD_BUNDLE, BOARD_SERVER } from '../board/config.js';
import type { ManifestBoard } from '../board/manifest.js';
import { BOARD_FORMAT } from '../board/store.js';
import { generatedNames } from '../config/names.js';
import { isRouteAvailable, issueTypeName, statusName } from '../config/factory-config.js';
import { localStateName } from '../config/trackers.js';
import type { FactoryModel } from '../factory.js';
import type { Line } from '../preset/model.js';
import { entrySkillName } from '../templates/station.js';
import { mcpToolName } from '../tracker/registry.js';
import type { TextFile } from './skills.js';
import { generatedMd, type ManagedJsonItem } from './types.js';
import { type MessageKey, t } from '../i18n/index.js';

/** No pacote publicado, o esbuild troca isto pelo bundle do board (scripts/bundle.mjs). */
declare const FACTORY_BOARD_SOURCE: string | undefined;

export const BOARD_SKILL = '.claude/skills/factory/SKILL.md';
/** As ferramentas do board que o modelo chama sem pergunta. Só gravam no board local (Princípio II); `record_batch` passa pelo hook, que só deixa o lote aprovado; `verdict` também, que só aceita o do inspetor da estação, um por inspeção. */
export const BOARD_TOOLS = ['open_board', 'pending', 'create_item', 'get_item', 'record_batch', 'verdict'] as const;
/** As que fecham uma escrita sem ela ir ao destino: a pessoa confirma cada chamada (`permissions.ask`). */
export const BOARD_ASKED_TOOLS = ['mark_synced'] as const;

/** Fora do pacote (testes, `dist/`), o bundle vem do `bin/board.mjs` que o build gerou. */
function boardSource(): string {
  if (typeof FACTORY_BOARD_SOURCE === 'string') return FACTORY_BOARD_SOURCE;
  try {
    return readFileSync(new URL('../../bin/board.mjs', import.meta.url), 'utf8');
  } catch {
    throw new Error(t('generate.boardBundleMissing'));
  }
}

/** A seção `board` do manifest: a pasta do board, o bundle e as colunas (os destinos vêm de `targets`). */
export function boardManifest(model: FactoryModel): ManifestBoard {
  const { config, preset } = model;
  return {
    server: BOARD_SERVER,
    dir: config.name,
    bundle: BOARD_BUNDLE,
    format: generatedNames(config.schemaVersion).boardFormat,
    maxFormat: BOARD_FORMAT,
    columns: preset.states.map((state) => ({ state, name: localStateName(config.local, state) })),
  };
}

/**
 * Como a estação começa e termina no roteiro de um tipo, com o status do tracker para esse tipo. Ela
 * entra no estado que a estação anterior deste roteiro produz (não nos outros que aceita, que vêm de
 * outros roteiros); a primeira entra sem carimbo.
 */
function stationStep(model: FactoryModel, id: string, type: string, previous: string | undefined): string {
  const setup = model.setups.find((s) => s.station.id === id);
  if (!setup) return `\`${entrySkillName(id)}\``;
  const locale = model.config.locale;
  const status = (state: string) => {
    const name = statusName(model.config.tracker, state, type);
    const place = name === undefined ? model.config.forge?.places[state] : undefined;
    return place ? t('generated.board.place', { state, place }, locale) : t('generated.board.status', { state, status: name ?? state }, locale);
  };
  const before = previous === undefined ? undefined : model.preset.stations.find((s) => s.id === previous)?.produces;
  const start = before === undefined ? t('generated.board.startFresh', {}, locale) : t('generated.board.startIn', { status: status(before) }, locale);
  return t('generated.board.step', { skill: entrySkillName(id), start, end: status(setup.station.produces) }, locale);
}

/** Os roteiros por tipo de issue, na ordem: é a tabela que o `/factory` usa para escolher a estação. */
function routesTable(model: FactoryModel): string {
  return Object.entries(model.preset.routes)
    .map(([type, ids]) => {
      const name = issueTypeName(model.config, type);
      if (!isRouteAvailable(model.config, type)) return t('generated.board.routeUnavailable', { name, tracker: model.adapter.displayName }, model.config.locale);
      const line = model.preset.lines.find((l) => l.type === type);
      return [`- ${name}:\n${ids.map((id, i) => `   ${i + 1}. ${stationStep(model, id, type, ids[i - 1])}`).join('\n')}`, ...(line ? splitSteps(model, line) : [])].join('\n');
    })
    .join('\n');
}

/**
 * After the steps of a line that splits (issue #106): which `route` value leads where, numbered on
 * from the line, and the declared ways back. Nothing for a line without routes or loops, so the
 * router of every other factory stays the same.
 */
function splitSteps(model: FactoryModel, line: Line): string[] {
  const locale = model.config.locale;
  const last = line.stations[line.stations.length - 1]!;
  const routes = (line.routes ?? []).map((r) => {
    if (r.stations.length === 0) return t('generated.board.routeEnds', { route: r.name }, locale);
    const ids = [last, ...r.stations];
    const steps = r.stations.map((id, i) => `      ${line.stations.length + i + 1}. ${stationStep(model, id, line.type, ids[i])}`).join('\n');
    return t('generated.board.routeGoes', { route: r.name, steps }, locale);
  });
  const split = routes.length ? [t('generated.board.split', { skill: entrySkillName(last) }, locale), ...routes] : [];
  const loops = (line.loops ?? []).map((l) => t(l.early ? 'generated.board.loopEarly' : 'generated.board.loop', { route: l.name, from: entrySkillName(l.from), to: entrySkillName(l.to) }, locale));
  return [...split, ...loops];
}

/**
 * Como reconhecer, pelo texto da tarefa, o roteiro de cada tipo de issue do preset. A ordem é a da
 * decisão: defeito primeiro, depois o que é grande demais para uma entrega, e o resto é uma entrega.
 */
const ROUTE_HINTS: [type: string, hint: MessageKey][] = [
  ['Bug', 'generated.board.hint.Bug'],
  ['Epic', 'generated.board.hint.Epic'],
  ['Story', 'generated.board.hint.Story'],
];

function inferenceText(model: FactoryModel): string {
  const routes = model.preset.routes;
  const locale = model.config.locale;
  const known = ROUTE_HINTS.filter(([type]) => routes[type]);
  const others = Object.keys(routes).filter((type) => !known.some(([k]) => k === type));
  const line = (type: string, hint?: MessageKey) => {
    const off = isRouteAvailable(model.config, type) ? '' : t('generated.board.inferenceOff', { type }, locale);
    const text = t(hint ?? 'generated.board.noHint', {}, locale);
    return t('generated.board.inferenceLine', { hint: text, name: issueTypeName(model.config, type), skill: entrySkillName(routes[type]![0]!), off }, locale);
  };
  return [...known.map(([type, hint]) => line(type, hint)), ...others.map((type) => line(type))].join('\n');
}

function boardSkill(model: FactoryModel): string {
  const { config, adapter } = model;
  const tool = (name: string) => `\`${mcpToolName(BOARD_SERVER, name)}\``;
  return t(
    'generated.board.skill',
    {
      factory: config.name,
      generatedMd: generatedMd(config.locale),
      where: `${adapter.displayName} ${config.tracker.project}`,
      tracker: adapter.displayName,
      getIssue: `\`${mcpToolName(config.tracker.mcpServer, adapter.getIssueTool)}\``,
      createItem: tool('create_item'),
      getItem: tool('get_item'),
      openBoard: tool('open_board'),
      pending: tool('pending'),
      markSynced: tool('mark_synced'),
      pullRequest: config.forge ? t('generated.board.pullRequest', { getItem: tool('get_item') }, config.locale) : '',
      routes: routesTable(model),
      inference: inferenceText(model),
    },
    config.locale,
  );
}

export function generateBoard(model: FactoryModel): TextFile[] {
  return [
    { path: BOARD_BUNDLE, content: boardSource() },
    { path: BOARD_SKILL, content: boardSkill(model) },
  ];
}

/** O servidor do board no `.mcp.json`; a pasta atual do servidor é a raiz do projeto (R6). */
export function boardMcpServer(): ManagedJsonItem {
  return { key: `mcpServers.${BOARD_SERVER}`, path: ['mcpServers', BOARD_SERVER], kind: 'set', value: { command: 'node', args: [BOARD_BUNDLE, 'serve'] } };
}

/** Ferramentas de shell do Claude Code: o Bash (Git Bash no Windows) e o PowerShell. */
const SHELL_TOOLS = ['Bash', 'PowerShell'];

/**
 * Trechos que um comando de shell do modelo não pode citar: chamar o board.mjs com as linhas da
 * pessoa (aval, reserva) ou com um resultado inventado, ou mexer no estado da estação e nos arquivos
 * do board por fora das ferramentas Edit e Write. As duas barras, porque o PowerShell aceita as duas.
 */
const SHELL_DENIED = ['board.mjs*command', 'board.mjs*reserve', 'board.mjs*result', 'workcell/boards', 'workcell\\boards', 'factory/state', 'factory\\state'];

/**
 * O aval e a reserva do board só valem vindos dos hooks: o modelo não pode chamar o board.mjs pelo
 * Bash ou pelo PowerShell nem editar o estado da estação e os arquivos do board. O curinga em volta
 * pega outras grafias do caminho, aspas e `cmd /c`. É defesa em profundidade, não fronteira: um
 * comando montado em variáveis ainda escapa da regra por texto (contracts/hooks.md).
 */
const BOARD_DENY = [
  ...SHELL_TOOLS.flatMap((tool) => SHELL_DENIED.map((text) => `${tool}(*${text}*)`)),
  ...['.claude/factory/state/**', '~/AppData/Local/workcell/**', '~/.local/share/workcell/**'].flatMap((p) => [`Edit(${p})`, `Write(${p})`]),
];

/** Liga o servidor do projeto sem a pergunta da primeira sessão e libera as ferramentas de leitura. */
export function boardSettings(): ManagedJsonItem[] {
  const item = (path: string[], value: string): ManagedJsonItem => ({ key: `${path.join('.')}[${value}]`, path, kind: 'arrayItem', value });
  return [
    item(['enabledMcpjsonServers'], BOARD_SERVER),
    ...BOARD_TOOLS.map((t) => item(['permissions', 'allow'], mcpToolName(BOARD_SERVER, t))),
    ...BOARD_ASKED_TOOLS.map((t) => item(['permissions', 'ask'], mcpToolName(BOARD_SERVER, t))),
    ...BOARD_DENY.map((rule) => item(['permissions', 'deny'], rule)),
  ];
}
