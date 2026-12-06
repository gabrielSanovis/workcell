import { mkdir, readdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { BOARD_BUNDLE } from '../board/config.js';
import { looksLikeSecret } from '../config/check.js';
import { Diagnostics } from '../config/diagnostics.js';
import { type FactoryModel, loadFactory } from '../factory.js';
import { readLock } from '../generate/lock.js';
import { type Change, computePlan, type Plan } from '../generate/plan.js';
import { LOCK_FILE } from '../generate/types.js';
import { vendorFromLock, vendorOnline } from '../generate/vendor.js';
import type { PackDeps } from '../packs/packs.js';
import { getProvider } from '../provider/registry.js';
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
  /** Campos a mais no --json (bench). */
  extra?: Record<string, unknown>;
}

function packDeps(opts: CommandOptions, deps: CommandDeps): PackDeps {
  return { git: deps.git, cacheDir: deps.cacheDir, ...(opts.refreshPack ? { refresh: new Set([opts.refreshPack]) } : {}) };
}

/** Aviso (validate e doctor) de que os hooks gerados não rodam neste sistema (issue #47). */
export function warnPlatformGap(diag: Diagnostics, deps: CommandDeps): void {
  const provider = getProvider();
  const gap = provider.platformGap(deps.platform ?? process.platform);
  if (gap) diag.warn(provider.settingsFile, '', 'hooks-windows-only', gap);
}

/** validate: configuração, preset, máquinas e as skills pedidas nos pacotes; avisa se os hooks não rodam neste sistema. */
export async function runValidate(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  warnPlatformGap(diag, deps);
  const model = await loadFactory(opts.dir, loadDeps(opts, deps), diag);
  if (model) await vendorOnline(model, packDeps(opts, deps), diag, await readLock(opts.dir, diag));
  return { diag, model };
}

/** plan (e plan --check, sem rede, com as cópias de pacote vindas do lockfile). */
export async function runPlan(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const model = await loadFactory(opts.dir, loadDeps(opts, deps), diag);
  if (!model) return { diag };
  const oldLock = await readLock(opts.dir, diag);
  if (opts.check && !oldLock && diag.ok) diag.error(LOCK_FILE, '', 'missing-lockfile', 'o projeto não tem lockfile; rode workcell apply e commite o resultado');
  if (!diag.ok) return { diag, model };
  const vendored = opts.check ? await vendorFromLock(model, oldLock!, diag) : await vendorOnline(model, packDeps(opts, deps), diag, oldLock);
  if (!diag.ok) return { diag, model };
  const plan = await computePlan({ model, vendored, oldLock, mode: opts.check ? 'check' : 'apply' }, diag);
  scanSecrets(plan, diag);
  return { diag, model, plan };
}

/** apply: grava o plano; o lockfile por último. */
export async function runApply(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const outcome = await runPlan({ ...opts, check: false }, deps);
  if (!outcome.plan || !outcome.diag.ok) return outcome;
  // O plano já barra caminho fora do projeto; aqui, de novo, antes de gravar ou apagar qualquer coisa.
  const outside = outcome.plan.writes.filter((w) => !insideRoot(opts.dir, w.path));
  for (const w of outside) outcome.diag.error(w.path, '', 'path-outside-project', 'a fábrica não grava nem apaga fora da pasta do projeto');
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

/**
 * Nenhum arquivo gerado leva valor de segredo (FR-004). Ficam de fora as cópias de terceiros, o
 * lockfile, que só tem hashes, e o bundle do board, que é código do motor (nada da configuração entra
 * nele) e, minificado, tem nomes que parecem token.
 */
function scanSecrets(plan: Plan, diag: Diagnostics): void {
  for (const w of plan.writes) {
    if (w.content === null || w.path === LOCK_FILE || w.path === BOARD_BUNDLE || w.path.startsWith('.claude/skills/') && !w.path.startsWith('.claude/skills/factory-')) continue;
    const tokens = w.content.toString().split(/[\s"'`,;()<>{}[\]|]+/);
    if (tokens.some(looksLikeSecret)) diag.error(w.path, '', 'secret-in-generated', 'o arquivo gerado teria um valor com cara de segredo; confira a configuração');
  }
}

const LABEL: Record<Change['kind'], string> = { criar: 'criar', alterar: 'alterar', adotar: 'adotar', remover: 'remover', renomear: 'renomear' };

export function formatChanges(changes: Change[], withDiff: boolean): string {
  const count = (k: Change['kind']) => changes.filter((c) => c.kind === k).length;
  const renames = count('renomear') ? `, ${count('renomear')} a renomear` : '';
  const head = `${count('criar')} a criar, ${count('alterar')} a alterar, ${count('adotar')} a adotar, ${count('remover')} a remover${renames}\n`;
  const lines = changes.map((c) => {
    const detail = c.detail ? ` (${c.detail})` : '';
    return `  ${LABEL[c.kind].padEnd(8)} ${c.path}${detail}\n${withDiff && c.diff ? c.diff : ''}`;
  });
  return head + lines.join('');
}
