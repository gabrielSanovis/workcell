import { BOARD_SERVER } from '../board/config.js';
import { VERDICT_TOOL } from '../board/verdict.js';
import { isRouteAvailable, issueTypeName, statusText, type StationSetup } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import { type ForgeWrite, isEngineOperation, isTrackerWrite, type Line, linePaths, type Write } from '../preset/model.js';
import { toolingSkills } from '../factory.js';
import { inspectorName } from '../config/names.js';
import { FORGE_DOC } from '../generate/repository.js';
import { fillParams } from '../generate/text.js';
import { generatedMd } from '../generate/types.js';
import { SKILLS_DIR } from '../generate/vendor.js';
import { type Locale, type MessageKey, t } from '../i18n/index.js';
import { REPO_SERVER } from '../repository/names.js';
import { mcpToolName } from '../tracker/registry.js';
import { changesCode, codeRule, deliveryText, destinations, exampleKey, FORGE_OP_HELP, inspectorReads, repositorySection, stationForge } from './forge.js';

export const entrySkillName = (stationId: string): string => `factory-${stationId}`;

/** As ferramentas de escrita do MCP que a máquina desta estação pode usar (do `can`). */
export function allowedWriteTools(model: FactoryModel, setup: StationSetup): string[] {
  const { config, adapter, forgeAdapter } = model;
  const tools = setup.machine.can.flatMap((w) => {
    if (isTrackerWrite(w)) return [mcpToolName(config.tracker.mcpServer, adapter.writeTool(w).tool)];
    if (isEngineOperation(w)) return [mcpToolName(REPO_SERVER, w)];
    // Every step of a review: the hook looks for the tool of the call among these.
    return Object.values(forgeAdapter?.writeTools(w) ?? {}).map((write) => mcpToolName(config.forge!.mcpServer, write.tool));
  });
  return [...new Set(tools)].sort();
}

export function routesText(model: FactoryModel): string {
  const locale = model.config.locale;
  return Object.entries(model.preset.routes)
    .map(([type, ids]) => {
      const off = isRouteAvailable(model.config, type) ? '' : t('generated.route.unavailable', { tracker: model.adapter.displayName }, locale);
      const line = model.preset.lines.find((l) => l.type === type);
      return `- ${issueTypeName(model.config, type)}${off}: ${ids.join(' → ')}${line ? splitText(line, locale) : ''}`;
    })
    .join('\n');
}

/** A line's routes and loops, after its stations (issue #106); nothing for a line without them. */
function splitText(line: Line, locale: Locale): string {
  const routes = (line.routes ?? []).map((r) => (r.stations.length ? t('generated.route.goes', { route: r.name, stations: r.stations.join(' → ') }, locale) : t('generated.route.ends', { route: r.name }, locale)));
  const split = routes.length ? t('generated.route.split', { station: line.stations[line.stations.length - 1]!, routes: routes.join(', ') }, locale) : '';
  return split + (line.loops ?? []).map((l) => t(l.early ? 'generated.route.loopEarly' : 'generated.route.loop', { route: l.name, from: l.from, to: l.to }, locale)).join('');
}

/**
 * Os tipos da estação cujo roteiro está disponível nesta fábrica (um tipo sem issue no tracker não
 * chega a ela). Sem nenhum disponível, todos: a estação não roda, mas o texto continua dizendo o tipo.
 */
function stationTypes(model: FactoryModel, setup: StationSetup): string[] {
  const available = setup.station.issueTypes.filter((t) => isRouteAvailable(model.config, t));
  return available.length ? available : setup.station.issueTypes;
}

/** Os tipos de issue da estação com o nome real no tracker. */
function typesText(model: FactoryModel, setup: StationSetup): string {
  return stationTypes(model, setup).map((t) => issueTypeName(model.config, t)).join(', ');
}

/**
 * Nos roteiros disponíveis que passam pela estação: os tipos que ela abre e, por estado aceito, os
 * tipos que chegam a ela com ele (o que a estação anterior do roteiro produz).
 */
function entries(model: FactoryModel, setup: StationSetup): { opens: string[]; arriving: Map<string, string[]> } {
  const { id, accepts } = setup.station;
  const produces = new Map(model.preset.stations.map((s) => [s.id, s.produces]));
  const opens: string[] = [];
  const arriving = new Map<string, string[]>();
  // Every path of a line, its routes included (issue #106): a station a route adds is reached through it.
  for (const { type, ids } of model.preset.lines.flatMap((l) => linePaths(l).map((p) => ({ type: l.type, ids: p.stations })))) {
    const at = ids.indexOf(id);
    if (at < 0 || !isRouteAvailable(model.config, type)) continue;
    const state = at === 0 ? undefined : produces.get(ids[at - 1]!);
    if (at === 0) opens.push(type);
    else if (state !== undefined && accepts.includes(state)) arriving.set(state, [...(arriving.get(state) ?? []), type]);
  }
  // Two routes through the same station reach it twice: each type once.
  return { opens: [...new Set(opens)], arriving: new Map([...arriving].map(([state, types]) => [state, [...new Set(types)]])) };
}

/**
 * Where the issue comes in by a `route` value (issue #106, spec 007 R16, R17): at the first station of
 * a route, in the product the line splits on, when the decision of the line's last station picked
 * it; at the end of a loop, in the product its `from` delivers, when the comment of `from` picked it;
 * at the end of an `early` loop, whatever the state, because of that comment (spec 009 R16).
 */
function routeEntries(model: FactoryModel, id: string): string[] {
  const locale = model.config.locale;
  const produces = new Map(model.preset.stations.map((s) => [s.id, s.produces]));
  const text = (key: 'generated.entry.byRoute' | 'generated.entry.byLoop', line: Line, state: string, station: string, route: string) =>
    t(key, { state, status: statusText(model.config, state, [line.type]), station, route }, locale);
  return model.preset.lines
    .filter((l) => isRouteAvailable(model.config, l.type))
    .flatMap((l) => [
      ...(l.routes ?? []).filter((r) => r.stations[0] === id).map((r) => text('generated.entry.byRoute', l, l.delivers, l.stations[l.stations.length - 1]!, r.name)),
      ...(l.loops ?? []).filter((loop) => loop.to === id).map((loop) =>
        loop.early ? t('generated.entry.byLoopEarly', { station: loop.from, route: loop.name }, locale) : text('generated.entry.byLoop', l, produces.get(loop.from) ?? '', loop.from, loop.name),
      ),
    ]);
}

/**
 * Por onde a issue entra, pelos roteiros disponíveis: a estação que abre um roteiro recebe a issue
 * nova desse tipo; nos outros, o estado que a estação anterior daquele roteiro produz, com o status
 * dos tipos que chegam por ele (ex.: `b` abre o roteiro X e, no Y, vem depois de `a`).
 * Sem roteiro disponível que passe por ela, vale o `accepts` inteiro.
 */
function entryState(model: FactoryModel, setup: StationSetup): string {
  const { accepts } = setup.station;
  const locale = model.config.locale;
  const byRoute = routeEntries(model, setup.station.id);
  if (accepts.length === 0 && byRoute.length === 0) return t('generated.entry.fresh', {}, locale);
  const { opens, arriving } = entries(model, setup);
  const reached = opens.length || arriving.size || byRoute.length ? accepts.filter((s) => arriving.has(s)).map((s) => [s, arriving.get(s)!] as const) : accepts.map((s) => [s, setup.station.issueTypes] as const);
  const stated = [...reached.map(([s, types]) => t('generated.entry.stated', { state: s, status: statusText(model.config, s, types) }, locale)), ...byRoute].join(t('generated.entry.or', {}, locale));
  const fresh = t('generated.entry.freshTypes', { types: opens.map((type) => issueTypeName(model.config, type)).join(', ') }, locale);
  if (opens.length === 0) return stated;
  return stated ? t('generated.entry.freshOr', { fresh, stated }, locale) : fresh;
}

/** Where the station tests (#92), when the plant says it: the hosts are the only ones its commands may reach. */
function environmentText({ environment }: StationSetup, locale: Locale): string {
  if (!environment) return '';
  const { name, hosts } = environment;
  if (!hosts) return t('generated.environment', { name }, locale);
  return t('generated.environment.scoped', { name, hosts: hosts.length > 0 ? hosts.map((host) => `\`${host}\``).join(', ') : t('generated.environment.noHost', {}, locale) }, locale);
}

function paramsText(setup: StationSetup, locale: Locale): string {
  const entries = Object.entries(setup.params);
  if (entries.length === 0) return '';
  return t('generated.params', { params: entries.map(([k, v]) => `${k} = ${String(v)}`).join('; ') }, locale);
}

/**
 * The plant's project skills, read after the machine's (issue #84). The folders come from the plant
 * as the project wrote them; only the skill file name is the provider's.
 */
function projectSkillsText(setup: StationSetup, locale: Locale): string {
  if (setup.projectSkills.length === 0) return '';
  const files = setup.projectSkills.map((dir) => `\`${dir}/SKILL.md\``).join(', ');
  return t('generated.step.projectSkills', { files }, locale);
}

function numbered(steps: string[]): string {
  return steps.map((s, i) => `${i + 1}. ${s}`).join('\n');
}

/**
 * O que já está gravado e não entra de novo no lote, para que uma nova tentativa depois de falha
 * parcial não duplique nada (FR-020). Só para as escritas que acumulam; regravar a descrição ou
 * repetir a transição não duplica.
 */
function existingStep(model: FactoryModel, setup: StationSetup): string[] {
  const { adapter, config } = model;
  const locale = config.locale;
  const tool = (name: string) => `\`${mcpToolName(config.tracker.mcpServer, name)}\``;
  const can = new Set(setup.machine.can);
  const checks = [
    can.has('create_subtask') && t('generated.existing.subtasks', { tool: tool(adapter.listSubtasks.tool), how: adapter.listSubtasks.how(locale) }, locale),
    can.has('create_issue') && t('generated.existing.issues', {}, locale),
    can.has('link_issues') && t('generated.existing.links', {}, locale),
    can.has('open_pull_request') && t('generated.existing.pullRequest', {}, locale),
    can.has('pull_request_comment') && t('generated.existing.pullRequestComments', {}, locale),
    can.has('submit_review') && t('generated.existing.reviews', {}, locale),
    can.has('merge') && t('generated.existing.merge', {}, locale),
    can.has('add_comment') && t('generated.existing.comments', {}, locale),
  ].filter((c): c is string => typeof c === 'string');
  if (checks.length === 0) return [];
  return [t('generated.existing.step', { checks: checks.map((c) => `   - ${c}`).join('\n') }, locale)];
}

/** Atributos e campos de cada escrita do envelope (docs/specs/005-board-local/contracts/lote.md). */
const OP_HELP: Record<Write | ForgeWrite, MessageKey> = {
  ...FORGE_OP_HELP,
  update_issue: 'generated.op.update_issue',
  create_issue: 'generated.op.create_issue',
  create_subtask: 'generated.op.create_subtask',
  link_issues: 'generated.op.link_issues',
  add_comment: 'generated.op.add_comment',
  transition_issue: 'generated.op.transition_issue',
};

/** Como a estação escreve o lote: envelope de escritas com o conteúdo em HTML restrito (spec 005, R8). */
function loteSection(model: FactoryModel, setup: StationSetup): string {
  const locale = model.config.locale;
  // The git operations have tools of their own: a batch with one is refused.
  const ops = setup.machine.can.filter((w) => !isEngineOperation(w)).map((w) => `  - \`${w}\`: ${t(OP_HELP[w], {}, locale)}`).join('\n');
  const { project } = model.config.tracker;
  const { produces } = setup.station;
  return t('generated.lote', { example: t(exampleKey(setup), { project, produces }, locale), produces, ops, tracker: model.adapter.displayName, delivery: deliveryText(model, setup, stationTypes(model, setup)) || t('generated.delivery.transition', { produces }, locale) }, locale) + earlyExits(model, setup) + repositorySection(model, setup);
}

/**
 * The `early` loops that start at this station (spec 009 R16): how it leaves without delivering. Nothing
 * for a station without one, or whose machine cannot write the comment that carries the route.
 */
function earlyExits(model: FactoryModel, setup: StationSetup): string {
  const { config, preset } = model;
  if (!setup.machine.can.includes('add_comment')) return '';
  return preset.lines
    .filter((l) => isRouteAvailable(config, l.type))
    .flatMap((l) => (l.loops ?? []).filter((loop) => loop.early && loop.from === setup.station.id).map((loop) => ({ type: issueTypeName(config, l.type), route: loop.name, to: loop.to })))
    .map((exit) => t('generated.lote.early', { ...exit, produces: setup.station.produces }, config.locale))
    .join('');
}

/**
 * O arquivo de uma skill, como o agente o lê no projeto.
 * TODO(provedor): a pasta e o SKILL.md são do Claude Code; o adaptador do provedor ainda não diz onde
 * ficam as skills (src/provider/adapter.ts), então o caminho vem do SKILLS_DIR do gerador.
 */
const skillFile = (name: string): string => `${SKILLS_DIR}/${name}/SKILL.md`;

/** What the machine follows: its text, one skill, or several, a step each. */
const MACHINE_STEP: readonly MessageKey[] = ['generated.step.machineText', 'generated.step.machine', 'generated.step.machineSkills'];

/** Os passos da skill de entrada, na ordem (o de conferir o que já está gravado só nas escritas que acumulam). */
function steps(model: FactoryModel, setup: StationSetup): string[] {
  const { config, adapter } = model;
  const { station, machine } = setup;
  const locale = config.locale;
  const tool = (name: string) => `\`${mcpToolName(config.tracker.mcpServer, name)}\``;
  const tracker = adapter.displayName;
  const targets = destinations(model, setup);
  const recordBatch = `\`${mcpToolName(BOARD_SERVER, 'record_batch')}\``;
  const getIssue = tool(adapter.getIssueTool);
  const { maxReturns } = station.inspection;
  const skills = toolingSkills(machine);
  const body = machine.body.trim();
  const about = body ? t('generated.step.machineAbout', { body: body.replace(/\n/g, '\n   ') }, locale) : '';
  return [
    t('generated.step.read', { getIssue, getItem: mcpToolName(BOARD_SERVER, 'get_item'), tracker }, locale),
    t(
      MACHINE_STEP[Math.min(skills.length, 2)]!,
      {
        skillFile: skills.map(skillFile).join('`, `'),
        otherSkillFile: skillFile(t('generated.step.otherSkill', {}, locale)),
        projectSkills: projectSkillsText(setup, locale),
        params: paramsText(setup, locale) + environmentText(setup, locale),
        about,
      },
      locale,
    ),
    ...(changesCode(setup) ? [t('generated.step.repository', {}, locale)] : []),
    t(
      'generated.step.inspect',
      {
        inspector: inspectorName(model.config.schemaVersion, station.id),
        verdict: mcpToolName(BOARD_SERVER, VERDICT_TOOL),
        maxReturns,
        times: t(maxReturns === 1 ? 'generated.times.one' : 'generated.times.other', {}, locale),
      },
      locale,
    ),
    ...existingStep(model, setup),
    t('generated.step.board', { recordBatch, station: station.id }, locale),
    t('generated.step.ask', { tracker: targets, recordBatch }, locale),
    t('generated.step.reread', { getIssue }, locale),
    t('generated.step.write', { tracker: targets, recordBatch, getTransitions: tool(adapter.getTransitionsTool) }, locale),
    t('generated.step.next', {}, locale),
  ];
}

/** Skill de entrada da estação (R13): motor da máquina, regras, contrato e passos (FR-007, FR-016). */
export function entrySkill(model: FactoryModel, setup: StationSetup): string {
  const { config, adapter, preset } = model;
  const { station, machine, engine } = setup;
  const locale = config.locale;
  const writes = allowedWriteTools(model, setup);
  return t(
    'generated.entrySkill',
    {
      name: entrySkillName(station.id),
      station: station.id,
      factory: config.name,
      title: station.title,
      types: typesText(model, setup),
      tracker: adapter.displayName,
      destinations: destinations(model, setup),
      forgeRules: stationForge(model, setup) ? t('generated.rule.forge', { doc: FORGE_DOC }, locale) : '',
      code: codeRule(setup, locale),
      project: config.tracker.project,
      model: engine.model,
      effort: engine.effort,
      generatedMd: generatedMd(locale),
      machine: `${machine.name}@${machine.version}`,
      preset: `${preset.name}@${preset.version}`,
      recordBatch: `\`${mcpToolName(BOARD_SERVER, 'record_batch')}\``,
      writes: writes.length ? writes.map((w) => `\`${w}\``).join(', ') : t('generated.noWriteTools', {}, locale),
      contract: fillParams(station.body, setup.params).trim(),
      entry: entryState(model, setup),
      produces: station.produces,
      status: statusText(config, station.produces, stationTypes(model, setup)),
      lote: loteSection(model, setup),
      steps: numbered(steps(model, setup)),
      routes: routesText(model),
    },
    locale,
  );
}

/** Subagente inspetor: só leitura, confere as checagens da estação (FR-013). */
export function inspectorAgent(model: FactoryModel, setup: StationSetup): string {
  const { config, adapter } = model;
  const { station, engine } = setup;
  // O item do board (`local-<n>`) é lido pelo servidor do board, como a issue pelo do tracker.
  const verdict = mcpToolName(BOARD_SERVER, VERDICT_TOOL);
  const tools = ['Read', 'Grep', 'Glob', mcpToolName(config.tracker.mcpServer, adapter.getIssueTool), mcpToolName(BOARD_SERVER, 'get_item'), ...inspectorReads(model, setup), verdict];
  const checks = station.inspection.checks.map((c, i) => `${i + 1}. ${fillParams(c, setup.params)}`).join('\n');
  return t(
    'generated.inspector',
    {
      name: inspectorName(model.config.schemaVersion, station.id),
      station: station.id,
      factory: config.name,
      skill: entrySkillName(station.id),
      model: engine.model,
      effort: engine.effort,
      tools: tools.join(', '),
      generatedMd: generatedMd(config.locale),
      verdict,
      checks,
      contract: fillParams(station.body, setup.params).trim(),
    },
    config.locale,
  );
}

/** Bloco do CLAUDE.md: como usar a fábrica e as skills de entrada. */
export function claudeBlock(model: FactoryModel): string {
  const { config } = model;
  const locale = config.locale;
  const stations = model.setups
    .map((s) =>
      t(
        'generated.claudeBlock.station',
        { skill: entrySkillName(s.station.id), title: s.station.title, machine: `${s.machine.name}@${s.machine.version}`, model: s.engine.model, effort: s.engine.effort },
        locale,
      ),
    )
    .join('\n');
  const openBoard = `\`${mcpToolName(BOARD_SERVER, 'open_board')}\``;
  return t('generated.claudeBlock', { factory: config.name, tracker: model.adapter.displayName, project: config.tracker.project, routes: routesText(model), stations, openBoard }, locale);
}
