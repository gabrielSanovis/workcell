import { randomUUID } from 'node:crypto';
import type { LoteWrite } from '../lote/envelope.js';
import { getAdapter, type CallContext } from '../tracker/registry.js';
import { sourceItemId, type Item, type ItemWrite, type TargetWrite } from './items.js';
import { stationStamp, type Manifest, type ManifestTarget } from './manifest.js';
import { renderLote, type LoteRender } from './render.js';
import type { BoardStore } from './store.js';

/**
 * `record_batch`: grava no board o lote aprovado e devolve, por escrita e por destino externo, a
 * chamada pronta (specs/005-board-local/contracts/board.md). O board não chama destino nenhum: quem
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

export class BatchError extends Error {}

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
  if (/^local-\d+$/.test(ref)) throw new BatchError(`o board não tem o item ${ref}`);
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

/**
 * A subtarefa que uma tentativa anterior já criou no destino: mesmo pai, mesma escrita e mesmo
 * título, e com chave em algum destino. A nova tentativa reaproveita o item em vez de criar outro.
 */
async function created(ctx: Ctx, write: LoteWrite, parent: string): Promise<Item | undefined> {
  const summary = write.fields.find((f) => f.name === 'summary' && f.kind === 'text');
  if (!summary || summary.kind !== 'text') return undefined;
  const all = await ctx.store.listItems<Item>();
  const found = all.find((i) => i.parent === parent && i.writes[0]?.op === write.op && i.writes[0]?.html.summary === summary.text && Object.keys(i.keys).length > 0);
  if (!found) return undefined;
  ctx.items.set(found.id, found);
  ctx.loaded.set(found.id, found.writes.length);
  return found;
}

async function owner(ctx: Ctx, write: LoteWrite, station: string): Promise<Item> {
  const ref = ownerRef(write);
  if (ref) return itemFor(ctx, ref);
  const parent = write.attrs.parent ? (await itemFor(ctx, write.attrs.parent)).id : undefined;
  const again = parent && write.op === 'create_subtask' ? await created(ctx, write, parent) : undefined;
  if (again) {
    if (write.attrs.ref) ctx.refs.set(write.attrs.ref, again.id);
    return again;
  }
  const item: Item = { id: `new-${randomUUID()}`, keys: {}, writes: [], station, ...(write.attrs.ref ? { ref: write.attrs.ref } : {}), ...(parent ? { parent } : {}) };
  ctx.items.set(item.id, item);
  if (write.attrs.ref) ctx.refs.set(write.attrs.ref, item.id);
  return item;
}

function callContext(ctx: Ctx, name: string, target: ManifestTarget, created: Set<string>): CallContext {
  return {
    project: target.project,
    issueType: (type) => target.issueTypes[type] ?? type,
    subtaskType: target.subtaskType,
    status: (state) => target.states[state] ?? state,
    key: (ref) => {
      const item = ctx.items.get(ctx.refs.get(ref) ?? ref) ?? [...ctx.items.values()].find((i) => Object.values(i.keys).includes(ref));
      if (!item) throw new WaitingKey(`o item ${ref} não está no board`);
      const key = item.keys[name];
      if (key) return key;
      if (created.has(item.id)) return `<chave de ${item.ref ?? item.id} no ${name}>`;
      throw new WaitingKey(`aguardando a issue de ${item.id} no ${target.displayName}`);
    },
  };
}

function targetWrite(ctx: Ctx, name: string, write: LoteWrite, render: LoteRender, index: number, created: Set<string>): TargetWrite {
  const target = ctx.manifest.targets[name]!;
  const rendered = render.targets[name]![index]!;
  const base = { fields: rendered.fields, hashes: rendered.hashes };
  if (rendered.notCovered) return { status: 'pendente', reason: rendered.notCovered, ...base };
  const adapter = getAdapter(target.type);
  if (!adapter) throw new BatchError(`o destino ${name} é de um tipo sem adaptador: ${target.type}`);
  try {
    const built = adapter.buildCall(write.op, write.attrs, rendered.fields, callContext(ctx, name, target, created));
    const tool = target.ops[write.op] ?? built.tool;
    return { status: 'a-subir', ...base, call: { tool, args: built.args, ...(built.note ? { note: built.note } : {}) } };
  } catch (e) {
    if (!(e instanceof WaitingKey)) throw e;
    return { status: 'a-subir', reason: e.message, ...base };
  }
}

/** A máquina só usa as escritas do `can` dela: a ferramenta de cada escrita, em cada destino, tem de estar nas dela. */
function checkTools(manifest: Manifest, station: string, render: LoteRender): void {
  const tools = new Set(manifest.stations[station]!.tools);
  for (const write of render.lote.writes) {
    for (const [name, target] of Object.entries(manifest.targets)) {
      const tool = target.ops[write.op];
      if (!tool || !tools.has(tool)) throw new BatchError(`a máquina da estação ${station} não pode fazer ${write.op} (linha ${write.line}) no ${name}`);
    }
  }
}

function applyState(item: Item, write: LoteWrite, station: string): void {
  item.station = station;
  if (write.op === 'transition_issue') item.state = write.attrs.state;
}

/** Grava o lote no board e devolve as chamadas para cada destino externo. Nada é gravado se o lote for recusado. */
export async function recordBatch(store: BoardStore, manifest: Manifest, input: BatchInput): Promise<BatchResult> {
  const station = manifest.stations[input.station];
  if (!station) throw new BatchError(`a estação ${input.station} não existe nesta fábrica`);
  const render = renderLote(input.lote, manifest);
  checkTools(manifest, input.station, render);
  const source = Object.entries(manifest.targets).find(([, t]) => t.source)?.[0] ?? Object.keys(manifest.targets)[0]!;
  const ctx: Ctx = { store, manifest, source, items: new Map(), refs: new Map(), loaded: new Map() };
  const main = await itemFor(ctx, input.issue);
  const warnings = main.changedAtSource ? [`a issue ${input.issue} mudou na origem desde a última escrita da fábrica: diga isso à pessoa antes de pedir o aval`] : [];
  const step: Step = { ctx, render, input, created: new Set(), stamp: stationStamp(manifest.factory, input.station, station), result: { items: [], calls: [], waiting: [], skipped: [], warnings } };
  for (const [index, write] of render.lote.writes.entries()) await addWrite(step, write, index);
  for (const item of ctx.items.values()) await saveItem(store, item, ctx.loaded.get(item.id) ?? 0);
  step.result.items = [...ctx.items.keys()];
  return step.result;
}

interface Step {
  ctx: Ctx;
  render: LoteRender;
  input: BatchInput;
  /** Itens criados por este lote: a chave deles no destino vem da chamada que os cria. */
  created: Set<string>;
  stamp: string;
  result: BatchResult;
}

/** Uma escrita do lote: o histórico no item e, por destino, a chamada pronta ou o motivo de esperar. */
async function addWrite(step: Step, write: LoteWrite, index: number): Promise<void> {
  const { ctx, input, result } = step;
  const item = await owner(ctx, write, input.station);
  const targets: Record<string, TargetWrite> = {};
  for (const name of Object.keys(ctx.manifest.targets)) {
    const key = isCreate(write) ? item.keys[name] : undefined;
    if (key) {
      result.skipped.push({ write: index + 1, item: item.id, target: name, key });
      continue;
    }
    const tw = targetWrite(ctx, name, write, step.render, index, step.created);
    targets[name] = tw;
    if (tw.call) result.calls.push({ write: index + 1, item: item.id, target: name, ...tw.call });
    else result.waiting.push({ write: index + 1, item: item.id, target: name, reason: tw.reason ?? '' });
  }
  if (Object.keys(targets).length === 0) return;
  if (isCreate(write)) step.created.add(item.id);
  const entry: ItemWrite = { at: input.at, station: input.station, stamp: step.stamp, op: write.op, html: step.render.html[index]!, targets };
  item.writes.push(entry);
  applyState(item, write, input.station);
}

/** Grava o item sob a trava; as escritas novas entram depois das que outra sessão gravou. */
async function saveItem(store: BoardStore, item: Item, known: number): Promise<void> {
  await store.updateItem<Item>(item.id, (current) => {
    if (!current) return item;
    return { ...current, ...item, keys: { ...current.keys, ...item.keys }, writes: [...current.writes, ...item.writes.slice(known)] };
  });
  const keys = Object.entries(item.keys).map(([target, key]) => [`${target}:${key}`, item.id]);
  if (keys.length) await store.addKeys(Object.fromEntries(keys));
}

export function batchText(result: BatchResult): string {
  const lines = [`Lote gravado no board (${result.items.length} ${result.items.length === 1 ? 'item' : 'itens'}).`];
  lines.push(...result.warnings.map((w) => `Atenção: ${w}.`));
  if (result.skipped.length) lines.push('Já existem no destino e não são criadas de novo:', ...result.skipped.map((s) => `- escrita ${s.write} (${s.item}): ${s.key} no ${s.target}`));
  if (result.calls.length) {
    lines.push(
      'Agora chame cada ferramenta abaixo, na ordem, com os argumentos exatamente como estão: não converta nem reescreva texto. Troque só os marcadores <...>: a chave de um item pela chave que a chamada que o criou devolveu, e o id da transição pelo que a leitura de transições mostrar.',
      JSON.stringify(result.calls, null, 2),
    );
  } else lines.push('Nenhuma chamada a destino externo agora.');
  if (result.waiting.length) lines.push('Escritas que ficam no board para subir depois:', ...result.waiting.map((w) => `- escrita ${w.write} (${w.item}) no ${w.target}: ${w.reason}`));
  return lines.join('\n');
}
