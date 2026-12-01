import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isScalar, parseDocument } from 'yaml';
import { CONFIG_FILE } from '../config/factory-config.js';
import { Diagnostics } from '../config/diagnostics.js';
import { compareVersions, parseVersion } from '../config/semver.js';
import { type FactoryModel, loadFactory } from '../factory.js';
import type { Change } from '../generate/plan.js';
import { rootSkills, SKILLS_DIR } from '../generate/vendor.js';
import { ExternalError, parsePresetSource } from '../preset/resolve.js';
import { type CommandDeps, type CommandOptions, loadDeps, realRun } from './context.js';
import { type Outcome, runApply } from './run.js';

/** Uma mudança de versão num arquivo YAML do repositório: só o valor muda, o resto fica como está. */
interface VersionEdit {
  /** O que muda, para as mensagens (ex.: `pacote mattpocock`). */
  what: string;
  file: string;
  label: string;
  path: string[];
  from: string;
  to: string;
  /** O pacote de skills, quando é ele que muda. */
  pack?: string;
}

/**
 * update: sobe a versão de um pacote de skills (no preset local) ou do preset (no factory.yaml),
 * gera os arquivos e mostra a diferença de cada skill usada e das dependências. Se a versão nova
 * quebra a configuração (skill renomeada ou removida), desfaz a mudança e aponta a máquina (FR-027).
 * Na mesma tag de um pacote, baixa de novo e aceita outro commit: é o único jeito de aceitar uma tag
 * que o upstream moveu, que o `apply` recusa.
 */
export async function runUpdate(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const model = await loadFactory(opts.dir, loadDeps(opts, deps), diag);
  if (!model) return { diag };
  const edit = opts.target === 'preset' ? await presetEdit(model, opts, deps, diag) : await packEdit(model, opts, deps, diag);
  if (!edit) return { diag, model };
  const same = edit.from === edit.to;
  const already = { diag, model, summary: `workcell update: o ${edit.what} já está em ${edit.to}\n` };
  if (same && !edit.pack) return already;
  const outcome = await applyEdit(edit, opts, deps);
  if (!outcome.plan) return outcome;
  if (same && outcome.plan.changes.length === 0) return { ...outcome, ...already };
  return { ...outcome, summary: updateSummary(edit, outcome.plan.changes, new Set(rootSkills(model))) };
}

/** Grava a versão nova e gera; se não serve (ou falha), o arquivo volta como estava. */
async function applyEdit(edit: VersionEdit, opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const same = edit.from === edit.to;
  const before = await readFile(edit.file, 'utf8');
  if (!same) await writeFile(edit.file, setValue(before, edit.path, edit.to));
  let outcome: Outcome;
  try {
    outcome = await runApply({ ...opts, check: false, ...(same ? { refreshPack: edit.pack } : {}) }, deps);
  } catch (e) {
    // Versão que não existe ou sem rede: o arquivo volta como estava antes de o erro subir.
    await writeFile(edit.file, before);
    throw e;
  }
  if (outcome.diag.ok && outcome.plan) return outcome;
  await writeFile(edit.file, before);
  outcome.diag.error(edit.label, edit.path.join('.'), 'atualizacao-desfeita', `a versão ${edit.to} não serve para esta configuração; ${edit.label} voltou para ${edit.from}`);
  return { ...outcome, plan: undefined };
}

/**
 * Troca só o texto do valor, na posição dele no arquivo: comentários, aspas e o estilo do resto
 * ficam como estão (o `toString` da biblioteca reformataria o arquivo inteiro).
 */
export function setValue(text: string, path: string[], value: string): string {
  const doc = parseDocument(text);
  const node = doc.getIn(path, true);
  if (!isScalar(node) || !node.range) {
    doc.setIn(path, value);
    return doc.toString();
  }
  const [start, end] = node.range;
  return text.slice(0, start) + scalarText(node.type, value) + text.slice(end);
}

function scalarText(type: string | undefined, value: string): string {
  if (type === 'QUOTE_SINGLE') return `'${value.replace(/'/g, "''")}'`;
  const plainIsSafe = /^[A-Za-z0-9._/+~=$^()-][^#]*$/.test(value) && !value.includes(': ');
  return type === 'QUOTE_DOUBLE' || !plainIsSafe ? JSON.stringify(value) : value;
}

async function packEdit(model: FactoryModel, opts: CommandOptions, deps: CommandDeps, diag: Diagnostics): Promise<VersionEdit | undefined> {
  const name = opts.target!;
  const pack = model.preset.packs[name];
  if (!pack) {
    diag.error(model.presetRef.label, 'packs', 'pacote-desconhecido', `o preset não tem o pacote ${name}; os pacotes são ${Object.keys(model.preset.packs).join(', ') || 'nenhum'} (ou use workcell update preset)`);
    return undefined;
  }
  if (parsePresetSource(model.presetRef.uses)?.kind !== 'local') {
    diag.error(CONFIG_FILE, 'preset.uses', 'pacote-do-preset', `a versão do pacote ${name} é do preset ${model.presetRef.uses}: peça a quem mantém o preset ou suba o preset (workcell update preset)`);
    return undefined;
  }
  const to = opts.to ?? latest(await gitTags(deps, pack.source));
  if (!to) {
    diag.error(model.presetRef.label, `packs.${name}.ref`, 'sem-versao', `não achei tags com versão em ${pack.source}; diga qual com --to`);
    return undefined;
  }
  const label = `${model.presetRef.label}/preset.yaml`;
  return { what: `pacote ${name}`, file: join(model.presetRef.dir, 'preset.yaml'), label, path: ['packs', name, 'ref'], from: pack.ref, to, pack: name };
}

async function presetEdit(model: FactoryModel, opts: CommandOptions, deps: CommandDeps, diag: Diagnostics): Promise<VersionEdit | undefined> {
  const uses = model.presetRef.uses;
  const source = parsePresetSource(uses);
  if (!source || source.kind === 'local') {
    diag.error(CONFIG_FILE, 'preset.uses', 'preset-sem-versao', 'o preset está numa pasta local e não tem versão para subir: mude os arquivos da pasta e rode workcell apply');
    return undefined;
  }
  const available = source.kind === 'feed' ? await feedVersions(deps, opts.dir, source.name) : await gitTags(deps, source.url);
  const version = opts.to ?? latest(available);
  if (!version) {
    diag.error(CONFIG_FILE, 'preset.uses', 'sem-versao', 'não achei versões do preset; diga qual com --to');
    return undefined;
  }
  const to = source.kind === 'feed' ? `${source.name}@${version.replace(/^v/, '')}` : `git+${source.url}#${version}`;
  return { what: 'preset', file: join(opts.dir, CONFIG_FILE), label: CONFIG_FILE, path: ['preset', 'uses'], from: uses, to };
}

/**
 * Falha de rede, de acesso ou do git/npm é dependência externa (saída 3), com a mensagem deles;
 * "sem versão" fica só para quando a consulta rodou e não achou tag ou versão semântica.
 */
async function gitTags(deps: CommandDeps, url: string): Promise<string[]> {
  // `--` antes do endereço: uma source começando com - não vira opção do git.
  const out = await deps.git(['ls-remote', '--tags', '--refs', '--', url]).catch((e: Error) => {
    throw new ExternalError(`não foi possível listar as tags de ${url}: ${e.message}`);
  });
  return out.split('\n').map((l) => l.split('refs/tags/')[1]?.trim() ?? '').filter(Boolean);
}

async function feedVersions(deps: CommandDeps, dir: string, name: string): Promise<string[]> {
  const out = await (deps.run ?? realRun)('npm', ['view', name, 'versions', '--json'], dir).catch((e: Error) => {
    throw new ExternalError(`não foi possível listar as versões de ${name} no feed: ${e.message}`);
  });
  const parsed = JSON.parse(out || '[]') as string[] | string;
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** A maior versão semântica da lista, com o prefixo `v` que ela tiver; pré-versões ficam de fora. */
export function latest(versions: string[]): string | undefined {
  const valid = versions.map((v) => ({ v, parsed: parseVersion(v.replace(/^v/, '')) })).filter((x) => x.parsed);
  valid.sort((a, b) => compareVersions(b.parsed!, a.parsed!));
  return valid[0]?.v;
}

/** A diferença agrupada por skill: as usadas pelas máquinas e as dependências (FR-027). */
/** A skill externa de um caminho em `.claude/skills/`; as skills de entrada da fábrica não contam. */
function packSkill(path: string): string | undefined {
  const skill = path.startsWith(`${SKILLS_DIR}/`) ? path.split('/')[2] : undefined;
  return skill && !skill.startsWith('factory-') ? skill : undefined;
}

function skillLines(skill: string, list: Change[], used: boolean): string[] {
  const status = list.every((c) => c.kind === 'criar') ? 'nova' : list.every((c) => c.kind === 'remover') ? 'removida' : 'alterada';
  const diffs = list.filter((c) => c.diff).map((c) => `    ${c.path}\n${c.diff!.replace(/^/gm, '    ').trimEnd()}`);
  return [`  ${used ? 'skill usada' : 'dependência'} ${skill}: ${status} (${list.length} arquivo(s))`, ...diffs];
}

export function updateSummary(edit: Pick<VersionEdit, 'what' | 'from' | 'to'>, changes: Change[], roots: Set<string>): string {
  const bySkill = new Map<string, Change[]>();
  const others: string[] = [];
  for (const c of changes) {
    const skill = packSkill(c.path);
    if (skill) bySkill.set(skill, [...(bySkill.get(skill) ?? []), c]);
    else others.push(c.path);
  }
  const lines = [`workcell update: ${edit.what} ${edit.from} → ${edit.to}`];
  for (const [skill, list] of [...bySkill.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) lines.push(...skillLines(skill, list, roots.has(skill)));
  if (bySkill.size === 0) lines.push('  nenhuma skill mudou');
  if (others.length) lines.push(`  outros arquivos da fábrica: ${others.join(', ')}`);
  lines.push('Revise a diferença, rode a bancada das estações afetadas (workcell bench) e abra o PR; nada foi enviado.');
  return `${lines.join('\n')}\n`;
}
