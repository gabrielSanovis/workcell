import { mkdir, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BOARD_BUNDLE } from '../board/config.js';
import { HOOKS_BUNDLE } from '../generate/hooks.js';
import { REPO_BUNDLE } from '../repository/names.js';
import { looksLikeSecret } from '../config/check.js';
import { CONFIG_FILE } from '../config/factory-config.js';
import { Diagnostics } from '../config/diagnostics.js';
import { type FactoryModel, loadFactory } from '../factory.js';
import { readLock } from '../generate/lock.js';
import { buildGraph, type PlantGraph } from '../generate/graph.js';
import { type Change, computePlan, type Plan } from '../generate/plan.js';
import { LOCK_FILE } from '../generate/types.js';
import { vendorFromLock, vendorOnline } from '../generate/vendor.js';
import type { PackDeps } from '../packs/packs.js';
import { presetAdapter, warnReads } from '../preset/adapters.js';
import { t } from '../i18n/index.js';
import { insideRoot } from '../util/paths.js';
import { type CommandDeps, type CommandOptions, loadDeps } from './context.js';

export interface Outcome {
  diag: Diagnostics;
  model?: FactoryModel;
  plan?: Plan;
  /** Arquivo gravado (installer). */
  file?: string;
  /** Resumo pronto para o terminal (update, bench). */
  summary?: string;
  /** What the command cannot check and the person has to look at (doctor); shown whatever the result, and in the `--json`. */
  notes?: string[];
  /** Campos a mais no --json (bench). */
  extra?: Record<string, unknown>;
  /** The plant graph (`plan` only): Mermaid in the terminal, nodes and edges in the `--json` (issue #105). */
  graph?: PlantGraph;
}

function packDeps(opts: CommandOptions, deps: CommandDeps): PackDeps {
  return { git: deps.git, cacheDir: deps.cacheDir, ...(opts.refreshPack ? { refresh: new Set([opts.refreshPack]) } : {}) };
}

/** `validate` and `plan` list the reads the target's preset adapter frees, for whoever adopts the preset (spec 008, R7). */
function listReads(model: FactoryModel, diag: Diagnostics): void {
  const { tracker } = model.config;
  const own = presetAdapter(model.preset, tracker.type);
  if (own) warnReads(own, CONFIG_FILE, `${tracker.path}.type`, diag);
}

/** validate: configuration, preset, machines, and the skills requested in the packs. */
export async function runValidate(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const model = await loadFactory(opts.dir, loadDeps(opts, deps), diag);
  if (!model) return { diag, model };
  listReads(model, diag);
  await vendorOnline(model, packDeps(opts, deps), diag, await readLock(opts.dir, diag));
  return { diag, model };
}

/** plan (e plan --check, sem rede, com as cópias de pacote vindas do lockfile). */
export async function runPlan(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const model = await loadFactory(opts.dir, loadDeps(opts, deps), diag);
  if (!model) return { diag };
  listReads(model, diag);
  const oldLock = await readLock(opts.dir, diag);
  if (opts.check && !oldLock && diag.ok) diag.error(LOCK_FILE, '', 'missing-lockfile', t('commands.run.noLockfile'));
  if (!diag.ok) return { diag, model };
  const vendored = opts.check ? await vendorFromLock(model, oldLock!, diag) : await vendorOnline(model, packDeps(opts, deps), diag, oldLock);
  if (!diag.ok) return { diag, model };
  const plan = await computePlan({ model, vendored, oldLock, mode: opts.check ? 'check' : 'apply', git: deps.git }, diag);
  scanSecrets(plan, diag);
  return { diag, model, plan, graph: buildGraph(model.config, model.preset) };
}

/** apply: grava o plano; o lockfile por último. */
export async function runApply(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const outcome = await runPlan({ ...opts, check: false }, deps);
  delete outcome.graph;
  if (!outcome.plan || !outcome.diag.ok) return outcome;
  // O plano já barra caminho fora do projeto; aqui, de novo, antes de gravar ou apagar qualquer coisa.
  const outside = outcome.plan.writes.filter((w) => !insideRoot(opts.dir, w.path));
  for (const w of outside) outcome.diag.error(w.path, '', 'path-outside-project', t('commands.run.outsideProject'));
  if (outside.length) return outcome;
  for (const w of outcome.plan.writes) {
    const full = join(opts.dir, w.path);
    if (w.content === null) {
      await rm(full, { force: true });
      await pruneEmptyDirs(opts.dir, dirname(w.path));
    } else {
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, w.content);
    }
  }
  return outcome;
}

async function pruneEmptyDirs(root: string, rel: string): Promise<void> {
  for (let dir = rel; dir.includes('/'); dir = dirname(dir)) {
    const entries = await readdir(join(root, dir)).catch(() => undefined);
    if (!entries || entries.length > 0) return;
    await rmdir(join(root, dir));
  }
}

const BUNDLES: readonly string[] = [BOARD_BUNDLE, HOOKS_BUNDLE, REPO_BUNDLE];

/**
 * No generated file carries a secret value (FR-004). Left out are third-party copies, the lockfile,
 * which only has hashes, and the engine's bundles, which are its own code (nothing from the
 * configuration goes into them) and, minified, have names that look like tokens.
 */
function scanSecrets(plan: Plan, diag: Diagnostics): void {
  for (const w of plan.writes) {
    if (w.content === null || w.path === LOCK_FILE || BUNDLES.includes(w.path) || w.path.startsWith('.claude/skills/') && !w.path.startsWith('.claude/skills/factory-')) continue;
    const tokens = w.content.toString().split(/[\s"'`,;()<>{}[\]|]+/);
    if (tokens.some(looksLikeSecret)) diag.error(w.path, '', 'secret-in-generated', t('commands.run.secret'));
  }
}

export function formatChanges(changes: Change[], withDiff: boolean): string {
  const count = (k: Change['kind']) => changes.filter((c) => c.kind === k).length;
  const head = t('cli.changesHead', { create: count('criar'), change: count('alterar'), adopt: count('adotar'), remove: count('remover') });
  // A linha só ganha a contagem de renomeados quando há algum: a saída de quem não renomeia não muda.
  const full = count('renomear') ? head.replace(/\n$/, t('cli.changesRenames', { rename: count('renomear') })) : head;
  const lines = changes.map((c) => {
    const detail = c.detail ? ` (${c.detail})` : '';
    return `  ${t(`cli.change.${c.kind}`).padEnd(8)} ${c.path}${detail}\n${withDiff && c.diff ? c.diff : ''}`;
  });
  return full + lines.join('');
}
