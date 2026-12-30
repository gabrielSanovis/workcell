import { tBoard } from '../i18n/board.js';
import { createHash, randomUUID } from 'node:crypto';
import { isForgeOp, type LoteOp, type LoteWrite } from '../lote/envelope.js';
import type { WriteFinding } from './code.js';
import type { ContainsCommit, DiffReader } from './diff.js';
import { forgeTools, openCommits, withOrder } from './forge.js';
import { BatchError, type ForgeBatch, type ForgeEntry, forgeWrite, prepareForge } from './forge-batch.js';
import { getAdapter, UnsupportedWrite, type CallContext } from '../tracker/registry.js';
import { sourceItemId, type Item, type ItemWrite, type TargetWrite } from './items.js';
import { forgeTarget, stationStamp, trackerTargets, type Manifest, type ManifestTarget } from './manifest.js';
import { renderLote, type LoteRender } from './render.js';
import { describedCommit, isDescribing } from './delivery.js';
import { withHolds } from './holds.js';
import { afterText, comesAfter, isGone, openReviewOf, writeTurn } from './review-turn.js';
import type { BoardStore } from './store.js';

/**
 * `record_batch`: grava no board o lote aprovado e devolve, por escrita e por destino externo, a
 * chamada pronta (docs/specs/005-board-local/contracts/board.md). O board não chama destino nenhum: quem
 * grava no Jira é o Claude, com estas chamadas, e o hook confere cada uma (Princípio I).
 */

export interface BatchInput {
  station: string;
  issue: string;
  lote: string;
  at: string;
}

export interface BatchCall {
  /** Número da escrita no lote, a partir de 1. */
  write: number;
  item: string;
  target: string;
  tool: string;
  args: Record<string, unknown>;
  note?: string;
}

export interface BatchResult {
  items: string[];
  calls: BatchCall[];
  /** Escritas que não têm chamada agora: marcação não coberta ou item ainda sem chave no destino. */
  waiting: { write: number; item: string; target: string; reason: string }[];
  /** Criações que o destino já tem (nova tentativa): o item é reaproveitado, com a chave dele (FR-020). */
  skipped: { write: number; item: string; target: string; key: string }[];
  /** Avisos para a pessoa antes do aval, como a issue que mudou na origem (FR-026). */
  warnings: string[];
}

export { BatchError };

/** Identidade do lote (estação, issue e texto): a mesma em cada nova tentativa, e a que o hook guarda na sessão que o gravou. */
export const batchId = ({ station, issue, lote }: Omit<BatchInput, 'at'>): string => createHash('sha256').update(JSON.stringify([station, issue, lote]), 'utf8').digest('hex');

/** What recording a batch needs besides the store and the manifest. */
export interface BatchDeps {
  /** Reads the change of a commit, to find the place of each finding of a review. */
  diff?: DiffReader;
  /** Tells whether a commit has another below it, when someone else pushed to the item's branch. */
  contains?: ContainsCommit;
}

/** Item ainda sem chave no destino e que não é criado neste lote: a escrita espera. */
class WaitingKey extends Error {}

interface Ctx {
  store: BoardStore;
  manifest: Manifest;
  /** O destino que é a origem das issues: uma chave desconhecida vira item dele. */
  source: string;
  items: Map<string, Item>;
  refs: Map<string, string>;
  /** Quantas escritas cada item tinha quando foi lido: as novas vão depois das de outra sessão. */
  loaded: Map<string, number>;
}

async function lookup(ctx: Ctx, ref: string): Promise<Item | undefined> {
  const id = ctx.refs.get(ref) ?? ref;
  const cached = ctx.items.get(id) ?? [...ctx.items.values()].find((i) => Object.values(i.keys).includes(ref));
  if (cached) return cached;
  const byId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ? await ctx.store.readItem<Item>(id) : undefined;
  const entry = byId ? undefined : Object.entries(await ctx.store.readKeys()).find(([k]) => k.slice(k.indexOf(':') + 1) === ref);
  const found = byId ?? (entry ? await ctx.store.readItem<Item>(entry[1]) : undefined);
  if (found) {
    ctx.items.set(found.id, found);
    ctx.loaded.set(found.id, found.writes.length);
  }
  return found;
}

/** O item de uma chave ou `ref`; chave da origem que o board ainda não tem vira item novo dela. */
async function itemFor(ctx: Ctx, ref: string): Promise<Item> {
  const found = await lookup(ctx, ref);
  if (found) return found;
  if (/^local-\d+$/.test(ref)) throw new BatchError(tBoard('board.cmd.noItem', { id: ref }));
  // O item da origem pode existir sem estar no mapa de chaves (gravado por uma versão anterior).
  const byOrigin = await lookup(ctx, sourceItemId(ctx.source, ref));
  if (byOrigin) return byOrigin;
  const item: Item = { id: sourceItemId(ctx.source, ref), keys: { [ctx.source]: ref }, writes: [] };
  ctx.items.set(item.id, item);
  return item;
}

function ownerRef(write: LoteWrite): string | undefined {
  return write.attrs.issue ?? write.attrs.from;
}

const isCreate = (write: LoteWrite) => write.op === 'create_issue' || write.op === 'create_subtask';

const OPEN = new Set(['to-push', 'pending']);

/** A criação do item ainda não chegou a um destino e pode subir: a nova tentativa a reaproveita. */
function creationOpen(item: Item): boolean {
  return Object.values(item.writes[0]?.targets ?? {}).some((tw) => OPEN.has(tw.status));
}

/**
 * A subtarefa que uma tentativa anterior já gravou: mesmo pai, mesma escrita e mesmo título, e com
 * chave em algum destino ou com a criação ainda por subir. A nova tentativa reaproveita o item em vez
 * de criar outro: dois itens com a mesma chamada deixavam a chave criada cair no item errado.
 */
async function created(ctx: Ctx, write: LoteWrite, parent: string): Promise<Item | undefined> {
  const summary = write.fields.find((f) => f.name === 'summary' && f.kind === 'text');
  if (!summary || summary.kind !== 'text') return undefined;
  const all = await ctx.store.listItems<Item>();
  const found = all.find((i) => i.parent === parent && i.writes[0]?.op === write.op && i.writes[0]?.html.summary === summary.text && (Object.keys(i.keys).length > 0 || creationOpen(i)));
  if (!found) return undefined;
  ctx.items.set(found.id, found);
  ctx.loaded.set(found.id, found.writes.length);
  return found;
}

/** O item que já tem esta escrita deste lote: uma tentativa anterior gravou o lote, ao menos em parte. */
async function fromBatch(ctx: Ctx, batch: string, index: number): Promise<Item | undefined> {
  const found = (await ctx.store.listItems<Item>()).find((i) => i.writes.some((w) => w.batch === batch && w.batchIndex === index));
  if (!found) return undefined;
  if (!ctx.items.has(found.id)) {
    ctx.items.set(found.id, found);
    ctx.loaded.set(found.id, found.writes.length);
  }
  return ctx.items.get(found.id);
}

/** O item de uma criação que uma tentativa anterior já gravou: pelo lote, ou pela subtarefa igual. */
async function previous(ctx: Ctx, write: LoteWrite, parent: string | undefined, batch: string, index: number): Promise<Item | undefined> {
  const same = await fromBatch(ctx, batch, index);
  if (same) return same;
  return parent && write.op === 'create_subtask' ? created(ctx, write, parent) : undefined;
}

async function owner(ctx: Ctx, write: LoteWrite, station: string, batch: string, index: number): Promise<Item> {
  const ref = ownerRef(write);
  if (ref) return itemFor(ctx, ref);
  const parent = write.attrs.parent ? (await itemFor(ctx, write.attrs.parent)).id : undefined;
  const again = await previous(ctx, write, parent, batch, index);
  if (again) {
    if (write.attrs.ref) ctx.refs.set(write.attrs.ref, again.id);
    return again;
  }
  const item: Item = { id: `new-${randomUUID()}`, keys: {}, writes: [], station, ...(write.attrs.ref ? { ref: write.attrs.ref } : {}), ...(parent ? { parent } : {}) };
  ctx.items.set(item.id, item);
  if (write.attrs.ref) ctx.refs.set(write.attrs.ref, item.id);
  return item;
}

/** O item de uma ref do lote, de um id do board ou de uma chave num destino. */
function findItem(ctx: Ctx, ref: string): Item | undefined {
  return ctx.items.get(ctx.refs.get(ref) ?? ref) ?? [...ctx.items.values()].find((i) => Object.values(i.keys).includes(ref));
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const sameName = (a: string, b: string) => plain(a) === plain(b);

/** O status de um estado para um tipo conhecido: o dele em `statesByType` ou o geral. */
function typeStatus(target: ManifestTarget, state: string, type: string): string {
  // O nome lido na origem pode vir com outra caixa ou sem acento ("Incidencia" por "Incidência").
  const own = Object.entries(target.statesByType ?? {}).find(([name]) => sameName(name, type))?.[1];
  const status = own?.[state] ?? target.states[state];
  if (status === undefined) throw new BatchError(tBoard('board.batch.noStatusByType', { target: target.displayName, state, type }));
  return status;
}

/**
 * O status de uma transição. Quando o status do estado muda com o tipo e o board não sabe o tipo da
 * issue, ou quando não há status nenhum, recusa o lote: cair no geral (ou no nome do estado) levava a
 * issue a um status que o workflow dela não tem, sem erro.
 */
function transitionStatus(target: ManifestTarget, state: string, issue: string | undefined, type: string | undefined): string {
  if (type !== undefined) return typeStatus(target, state, type);
  const general = target.states[state];
  const byType = Object.values(target.statesByType ?? {}).some((states) => states[state] !== undefined && states[state] !== general);
  if (byType) throw new BatchError(tBoard('board.batch.statusDependsOnType', { state, issue: issue ? ` ${issue}` : '', tool: target.getIssueTool }));
  if (general === undefined) throw new BatchError(tBoard('board.batch.noStatus', { target: target.displayName, state }));
  return general;
}

function callContext(ctx: Ctx, name: string, target: ManifestTarget, created: Set<string>, placeholders: Record<string, string>): CallContext {
  return {
    project: target.project,
    ...(target.repository ? { repository: target.repository } : {}),
    issueType: (type) => target.issueTypes[type] ?? type,
    subtaskType: target.subtaskType,
    // O tipo é o da issue lida na origem (nome real); o workflow dele pode ter status próprios.
    status: (state, issue) => transitionStatus(target, state, issue, issue === undefined ? undefined : findItem(ctx, issue)?.source?.type),
    key: (ref) => {
      const item = findItem(ctx, ref);
      if (!item) throw new WaitingKey(tBoard('board.batch.notOnBoard', { ref }));
      const key = item.keys[name];
      if (key) return key;
      if (created.has(item.id)) {
        const marker = `<chave de ${item.ref ?? item.id} no ${name}>`;
        placeholders[marker] = item.id;
        return marker;
      }
      throw new WaitingKey(tBoard('board.batch.waitingIssue', { id: item.id, target: target.displayName }));
    },
  };
}

function targetWrite(ctx: Ctx, name: string, target: ManifestTarget, write: LoteWrite, render: LoteRender, index: number, created: Set<string>): TargetWrite {
  const rendered = render.targets[name]![index]!;
  const base = { fields: rendered.fields, hashes: rendered.hashes };
  if (rendered.notCovered) return { status: 'pending', reason: rendered.notCovered, ...base };
  const adapter = getAdapter(target.type, ctx.manifest.adapters);
  if (!adapter) throw new BatchError(tBoard('board.batch.noAdapter', { name, type: target.type }));
  try {
    const placeholders: Record<string, string> = {};
    const built = adapter.buildCall(write.op as LoteOp, write.attrs, rendered.fields, callContext(ctx, name, target, created, placeholders));
    const tool = target.ops[write.op] ?? built.tool;
    const marks = Object.keys(placeholders).length ? { placeholders } : {};
    return { status: 'to-push', ...base, call: { tool, args: built.args, ...(built.note ? { note: built.note } : {}), ...marks } };
  } catch (e) {
    // What the target cannot express stays pending with the reason, like a markup it does not cover.
    if (e instanceof UnsupportedWrite) return { status: 'pending', reason: e.message, ...base };
    if (!(e instanceof WaitingKey)) throw e;
    return { status: 'to-push', reason: e.message, ...base };
  }
}

/** A máquina só usa as escritas do `can` dela: a ferramenta de cada escrita, em cada destino, tem de estar nas dela. */
function checkTools(manifest: Manifest, station: string, render: LoteRender): void {
  const tools = new Set(manifest.stations[station]!.tools);
  for (const write of render.lote.writes) {
    for (const [name, needed] of toolsOf(manifest, write)) {
      if (needed.length === 0 || needed.some((tool) => !tools.has(tool))) throw new BatchError(tBoard('board.batch.cannotWrite', { station, op: write.op, line: write.line, target: name }));
    }
  }
}

/** The targets a write goes to, the ones whose kind has its operation, with the tools it needs in each (009 FR-019). */
function toolsOf(manifest: Manifest, { op }: LoteWrite): [string, string[]][] {
  if (!isForgeOp(op)) return Object.entries(trackerTargets(manifest)).map(([name, target]) => [name, target.ops[op] ? [target.ops[op]] : []]);
  const forge = forgeTarget(manifest);
  return forge ? [[forge.name, forgeTools(forge.target, op)]] : [];
}

function applyState(item: Item, write: LoteWrite, station: string, manifest: Manifest): void {
  item.station = station;
  // A product that lives in the forge arrives with the result of its write; here only the tracker's status changes.
  const inForge = forgeTarget(manifest)?.target.places?.[manifest.stations[station]!.produces] !== undefined;
  if (write.op === 'transition_issue' && !inForge) item.state = write.attrs.state;
}

/** Grava o lote no board e devolve as chamadas para cada destino externo. Nada é gravado se o lote for recusado. */
export async function recordBatch(store: BoardStore, manifest: Manifest, input: BatchInput, deps: BatchDeps = {}): Promise<BatchResult> {
  const station = manifest.stations[input.station];
  if (!station) throw new BatchError(tBoard('board.batch.noStation', { station: input.station }));
  const render = renderLote(input.lote, manifest);
  checkTools(manifest, input.station, render);
  const ctx: Ctx = { store, manifest, source: sourceOf(manifest), items: new Map(), refs: new Map(), loaded: new Map() };
  const main = await itemFor(ctx, input.issue);
  const warnings = main.changedAtSource ? [tBoard('board.batch.changedAtSource', { issue: input.issue })] : [];
  const batch = batchId(input);
  if (main.code) main.code = await withOrder(main.code, render.lote.writes.map((w) => w.attrs.commit), deps.contains);
  const forge = await prepareForge(manifest, input, render.lote.writes, main, (index) => wasSent(main, batch, index, manifest), deps.diff);
  const step: Step = { ctx, render, input, batch, forge, saved: [], contains: deps.contains, replaced: new Map(), created: new Set(), stamp: stationStamp(manifest.factory, input.station, station), result: { items: [], calls: [], waiting: [], skipped: [], warnings } };
  for (const [index, write] of render.lote.writes.entries()) await addWrite(step, write, index);
  for (const item of ctx.items.values()) await saveStep(step, item);
  step.result.items = [...ctx.items.keys()];
  if (forge) inOrder(step);
  return step.result;
}

/** The station makes the calls in the order of the batch, and one that follows a write of the forge that waits also waits. */
function inOrder({ batch, saved, result }: Step): void {
  const writeOf = (n: number): ItemWrite | undefined => saved.flatMap((i) => i.writes).find((w) => w.batch === batch && w.batchIndex === n - 1);
  const byWrite = (a: { write: number }, b: { write: number }): number => a.write - b.write;
  const calls: BatchResult['calls'] = [];
  for (const call of result.calls) {
    const write = writeOf(call.write);
    const first = write && comesAfter(saved, write);
    if (first) result.waiting.push({ write: call.write, item: call.item, target: call.target, reason: afterText(first) });
    else calls.push(call);
  }
  result.calls = calls.sort(byWrite);
  result.waiting.sort(byWrite);
}

/** An earlier try of this batch already sent this write to the forge. */
function wasSent(item: Item, batch: string, index: number, manifest: Manifest): boolean {
  const tw = item.writes.find((w) => w.batch === batch && w.batchIndex === index)?.targets[forgeTarget(manifest)?.name ?? ''];
  return tw !== undefined && !OPEN.has(tw.status);
}

/** O destino que é a origem das issues. */
function sourceOf(manifest: Manifest): string {
  const trackers = Object.entries(trackerTargets(manifest));
  return (trackers.find(([, t]) => t.source) ?? trackers[0]!)[0];
}

async function saveStep(step: Step, item: Item): Promise<void> {
  const { ctx, forge } = step;
  const saved = await saveItem(ctx.store, item, ctx.loaded.get(item.id) ?? 0, step.replaced.get(item.id) ?? [], forge?.forge.name, step.contains);
  step.saved.push(saved);
  if (forge) addForgeResult(step, forge, saved);
}

/** What the station does now with the forge's writes: said after recording, when the board knows if one is held. */
function addForgeResult({ batch, result }: Step, { forge }: ForgeBatch, item: Item): void {
  for (const write of item.writes) {
    const tw = write.batch === batch ? write.targets[forge.name] : undefined;
    if (!tw || !OPEN.has(tw.status)) continue;
    const where = { write: write.batchIndex! + 1, item: item.id, target: forge.name };
    const { call, waits } = writeTurn(item, write, tw);
    if (call) result.calls.push({ ...where, ...call });
    else result.waiting.push({ ...where, reason: waits ?? '' });
  }
}

interface Replaced {
  old: ItemWrite;
  next: ItemWrite;
}

interface Step {
  ctx: Ctx;
  render: LoteRender;
  input: BatchInput;
  /** Itens criados por este lote: a chave deles no destino vem da chamada que os cria. */
  created: Set<string>;
  /** Identidade do lote (estação, issue e texto): a mesma em cada nova tentativa. */
  batch: string;
  /** Por item, as escritas já gravadas que este lote refez no lugar. */
  replaced: Map<string, Replaced[]>;
  stamp: string;
  result: BatchResult;
  /** Only in a plant with a forge. */
  forge: ForgeBatch | undefined;
  contains: ContainsCommit | undefined;
  saved: Item[];
}

/**
 * A escrita que esta já substitui no item: a do mesmo lote numa tentativa anterior (a gravação pode
 * ter parado no meio), ou a criação deste item que outro lote deixou por subir. Ela é refeita no
 * lugar, em vez de entrar outra vez e ficar `to-push` para sempre ao lado da primeira.
 */
function priorWrite(step: Step, item: Item, write: LoteWrite, index: number): ItemWrite | undefined {
  const same = item.writes.find((w) => w.batch === step.batch && w.batchIndex === index);
  if (same) return same;
  const open = isCreate(write) && Object.keys(item.keys).length === 0 && creationOpen(item) ? item.writes[0] : undefined;
  if (open) step.result.warnings.push(tBoard('board.batch.redoCreate', { id: item.id }));
  return open;
}

/** O mesmo lote, já enviado: não sai de novo (uma nova tentativa não duplica no destino), mas a estação fica sabendo; para enviar de novo de propósito, o lote precisa mudar. */
function isSent(step: Step, before: TargetWrite, index: number, name: string): boolean {
  if (OPEN.has(before.status)) return false;
  step.result.warnings.push(tBoard('board.batch.alreadySent', { n: index + 1, target: name, when: before.sentAt ? tBoard('board.batch.sentAt', { at: before.sentAt }) : '' }));
  return true;
}

/** O destino desta escrita: já criado, já enviado na tentativa anterior, ou a chamada (ou espera) de agora. */
function addTarget(step: Step, item: Item, write: LoteWrite, index: number, [name, target]: [string, ManifestTarget], prior: ItemWrite | undefined): TargetWrite | undefined {
  const key = isCreate(write) ? item.keys[name] : undefined;
  if (key) {
    step.result.skipped.push({ write: index + 1, item: item.id, target: name, key });
    return undefined;
  }
  const before = prior?.targets[name];
  if (before && isSent(step, before, index, name)) return undefined;
  const tw = targetWrite(step.ctx, name, target, write, step.render, index, step.created);
  if (tw.call) step.result.calls.push({ write: index + 1, item: item.id, target: name, ...tw.call });
  else step.result.waiting.push({ write: index + 1, item: item.id, target: name, reason: tw.reason ?? '' });
  return keepApproval(before, tw);
}

/** The write redone, with the approval the board has now: one used or withdrawn since the item was read does not come back. */
function withApprovalsOf(current: ItemWrite, next: ItemWrite): ItemWrite {
  const targets = Object.entries(next.targets).map(([name, tw]) => {
    const rest = { ...tw };
    delete rest.approval;
    return [name, keepApproval(current.targets[name], rest, isForgeOp(next.op))] as const;
  });
  return { ...next, targets: Object.fromEntries(targets) };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What the person approves in a call to a forge: its text is not all, the commit and the place of each finding count too. */
const callArgs = (tw: TargetWrite): unknown => [tw.call?.args, tw.steps?.map((s) => [s.key, s.args])];

/** O aval dado à tentativa anterior vale para a refeita se o texto é o mesmo. */
function keepApproval(before: TargetWrite | undefined, tw: TargetWrite, inForge = false): TargetWrite {
  if (!before?.approval || !same(Object.values(before.hashes), Object.values(tw.hashes))) return tw;
  if (inForge && !same(callArgs(before), callArgs(tw))) return tw;
  return { ...tw, approval: before.approval };
}

/** Uma escrita do lote: o histórico no item e, por destino, a chamada pronta ou o motivo de esperar. */
/**
 * Os itens de todos os atributos que apontam para um item (`issue`, `parent`, `from`, `to`), para a
 * chamada achar a chave de cada um. Sem isso, o `to` de um link para uma issue que o lote não toca
 * (uma história ligada a um épico que já existe) nunca resolvia, e a escrita ficava a subir para sempre.
 */
async function loadTargets(ctx: Ctx, write: LoteWrite): Promise<void> {
  for (const name of ['issue', 'parent', 'from', 'to']) {
    // In a write of the forge, `to` is a comment.
    const ref = name === 'to' && isForgeOp(write.op) ? undefined : write.attrs[name];
    if (ref !== undefined && !ctx.refs.has(ref)) await itemFor(ctx, ref);
  }
}

async function addWrite(step: Step, write: LoteWrite, index: number): Promise<void> {
  const { ctx, input } = step;
  const item = await owner(ctx, write, input.station, step.batch, index);
  await loadTargets(ctx, write);
  if (step.forge && isForgeOp(write.op)) {
    addForgeWrite(step, step.forge, item, { ...write, op: write.op }, index);
    return;
  }
  const prior = priorWrite(step, item, write, index);
  const targets: Record<string, TargetWrite> = {};
  for (const target of Object.entries(trackerTargets(ctx.manifest))) {
    const tw = addTarget(step, item, write, index, target, prior);
    if (tw) targets[target[0]] = tw;
  }
  if (isCreate(write) && (Object.keys(targets).length || prior)) step.created.add(item.id);
  putWrite(step, item, write, index, prior, targets, aboutCommit(step, item, write));
}

/** A comment on the issue has no commit of its own: the one of a station that describes is about the commit described. */
function aboutCommit({ ctx, input, render }: Step, item: Item, write: LoteWrite): Partial<ItemWrite> {
  if (write.op !== 'add_comment' || !isDescribing(ctx.manifest, input.station)) return {};
  const about = render.lote.writes.find((w) => w.op === 'update_pull_request')?.attrs.commit ?? describedCommit(item, input.station);
  return about === undefined ? {} : { about };
}

/** The write in the item's history: a new one, or in the place of the one it redoes. */
function putWrite(step: Step, item: Item, write: LoteWrite, index: number, prior: ItemWrite | undefined, targets: Record<string, TargetWrite>, more: Partial<ItemWrite> = {}): void {
  const { ctx, input } = step;
  if (Object.keys(targets).length === 0) return;
  const base: ItemWrite = { at: input.at, station: input.station, stamp: step.stamp, op: write.op, html: step.render.html[index]!, targets: { ...prior?.targets, ...targets }, batch: step.batch, batchIndex: index, ...more };
  const entry = withIds(item.id, base, Object.keys(targets));
  if (prior) {
    item.writes[item.writes.indexOf(prior)] = entry;
    step.replaced.set(item.id, [...(step.replaced.get(item.id) ?? []), { old: prior, next: entry }]);
  } else item.writes.push(entry);
  applyState(item, write, input.station, ctx.manifest);
}

type ForgeLoteWrite = Parameters<typeof forgeWrite>[1];

/** The item has one of each at a time, so a new batch takes the place of the one that did not go out yet. */
const ONE_AT_A_TIME = ['open_pull_request', 'update_pull_request', 'submit_review', 'reply_review_comment', 'pull_request_comment', 'merge'];

function priorForgeWrite(step: Step, name: string, item: Item, write: ForgeLoteWrite, index: number): ItemWrite | undefined {
  const again = item.writes.find((w) => w.batch === step.batch && w.batchIndex === index);
  if (again || !ONE_AT_A_TIME.includes(write.op)) return again;
  return [...item.writes].reverse().find((w) => w.op === write.op && w.station === step.input.station && w.batch !== step.batch && w.attrs?.to === write.attrs.to && OPEN.has(w.targets[name]?.status ?? ''));
}

/** The same review, already being published: it goes on from the step it stopped at, with its identity. */
function isUnderWay(item: Item, prior: ItemWrite, before: TargetWrite, { tw, findings }: ForgeEntry, commit: string | undefined): boolean {
  const open = item.code && openReviewOf(item.code, before);
  if (!open || isGone(item.code!, open)) return false;
  const places = (list: WriteFinding[] | undefined): unknown => list?.map((f) => [f.id, f.path, f.line, f.startLine, f.side, f.placed]);
  return prior.attrs?.commit === commit && same(before.fields, tw.fields) && same(places(prior.findings), places(findings));
}

function addForgeWrite(step: Step, forge: ForgeBatch, item: Item, write: ForgeLoteWrite, index: number): void {
  const { name } = forge.forge;
  const prior = priorForgeWrite(step, name, item, write, index);
  const before = prior?.targets[name];
  if (before && isSent(step, before, index, name)) return;
  const entry = forgeWrite(forge, write, step.render.targets[name]![index]!, item);
  const tw = prior && before && isUnderWay(item, prior, before, entry, write.attrs.commit) ? { ...before } : keepApproval(before, entry.tw, true);
  const attrs = Object.fromEntries(Object.entries(write.attrs).filter(([attr]) => attr !== 'issue'));
  const more: Partial<ItemWrite> = { attrs, ...(entry.html ? { html: { ...step.render.html[index]!, ...entry.html } } : {}), ...(entry.findings ? { findings: entry.findings } : {}) };
  putWrite(step, item, write, index, prior, { [name]: tw }, more);
}

/**
 * Identidade de cada escrita nova num destino, para a linha de aval da tela (`lineHashes`): o item, a
 * escrita e a chamada. Calculada aqui, no Node, porque a tela roda no navegador.
 */
function withIds(itemId: string, write: ItemWrite, names: string[]): ItemWrite {
  const targets = { ...write.targets };
  for (const name of names) {
    const tw = targets[name]!;
    // A review under way keeps the identity its open publication has.
    if (tw.id !== undefined) continue;
    const identity = [itemId, name, write.at, write.station, write.op, write.batch ?? null, write.batchIndex ?? null, write.html, tw.fields, tw.call?.args ?? null, ...(tw.steps ? [tw.steps] : [])];
    targets[name] = { ...tw, id: createHash('sha256').update(JSON.stringify(identity), 'utf8').digest('hex') };
  }
  return { ...write, targets };
}

/** A mesma escrita em duas leituras do item: pelo lote e pela posição, ou pelo instante e a escrita. */
const sameWrite = (a: ItemWrite, b: ItemWrite) => (a.batch !== undefined ? a.batch === b.batch && a.batchIndex === b.batchIndex : a.at === b.at && a.op === b.op && a.station === b.station);

/**
 * Grava o item sob a trava: as escritas novas entram depois das que outra sessão gravou, e as refeitas
 * no lugar (nova tentativa) trocam a versão anterior.
 */
async function saveItem(store: BoardStore, item: Item, known: number, replaced: Replaced[], forge?: string, contains?: ContainsCommit): Promise<Item> {
  const saved = await store.updateItem<Item>(item.id, async (current) => {
    if (!current) return item;
    const writes = current.writes.map((w) => {
      const redone = replaced.find((r) => sameWrite(r.old, w));
      return redone ? withApprovalsOf(w, redone.next) : w;
    });
    // A batch does not change the requests nor the handled lines: the ones this item had when it was read may be old.
    const next = { ...current, ...item, requests: current.requests, handledLines: current.handledLines, keys: { ...current.keys, ...item.keys }, writes: [...writes, ...item.writes.slice(known)] };
    // Nor what the board has of the branch and of the pull request: a read may have come since.
    if (forge === undefined || !current.code) return next;
    return withHolds({ ...next, code: await withOrder(current.code, openCommits(next, forge), contains) }, forge);
  });
  const keys = Object.entries(item.keys).map(([target, key]) => [`${target}:${key}`, item.id]);
  if (keys.length) await store.addKeys(Object.fromEntries(keys));
  return saved;
}

/**
 * The batch-recorded marker: the PostToolUse hook (src/hooks/post-tool-use.ts) only marks the
 * inspection as recorded when the `record_batch` response carries this text, and without it PreToolUse
 * denies every write to the target. It is a contract, like `APPROVED`: it stays in Portuguese in every
 * language, on the first line.
 */
export const BATCH_RECORDED = 'Lote gravado no board';

/** A primeira linha da resposta: a frase do idioma, com o marcador na frente se ela não o tiver. */
function recordedLine(count: number): string {
  const line = count === 1 ? tBoard('board.batch.recordedOne') : tBoard('board.batch.recordedMany', { count });
  return line.includes(BATCH_RECORDED) ? line : `${BATCH_RECORDED} · ${line}`;
}

export function batchText(result: BatchResult): string {
  const lines = [recordedLine(result.items.length)];
  lines.push(...result.warnings.map((w) => tBoard('board.batch.warning', { warning: w })));
  if (result.skipped.length) lines.push(tBoard('board.batch.skippedHead'), ...result.skipped.map((s) => tBoard('board.batch.skippedLine', { write: s.write, item: s.item, key: s.key, target: s.target })));
  if (result.calls.length) {
    lines.push(
      tBoard('board.batch.callsHead'),
      JSON.stringify(result.calls, null, 2),
    );
  } else lines.push(tBoard('board.batch.noCalls'));
  if (result.waiting.length) lines.push(tBoard('board.batch.waitingHead'), ...result.waiting.map((w) => tBoard('board.batch.waitingLine', { write: w.write, item: w.item, target: w.target, reason: w.reason })));
  return lines.join('\n');
}
