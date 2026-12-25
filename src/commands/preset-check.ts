import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { t } from '../i18n/index.js';
import { checkAgainstPrevious, checkCompatConfigs } from '../preset/compat.js';
import { reportBroken, warnForge, warnReads } from '../preset/adapters.js';
import type { Preset } from '../preset/model.js';
import { loadPreset } from '../preset/preset.js';
import { parsePresetSource, resolvePreset } from '../preset/resolve.js';
import { conformanceProblems } from '../tracker/conformance.js';
import { forgeProblems } from '../tracker/forge-conformance.js';
import { type CommandDeps, type CommandOptions, loadDeps } from './context.js';
import type { Outcome } from './run.js';

/**
 * preset-check: roda no repositório do preset (`--dir` na pasta dele), no pipeline que publica.
 * Valida as configurações de exemplo de `compat/` e, com `--previous`, as regras de versão contra a
 * última versão publicada (FR-002e, FR-002g).
 */
export async function runPresetCheck(opts: CommandOptions, deps: CommandDeps): Promise<Outcome> {
  const diag = new Diagnostics();
  const label = relative(process.cwd(), opts.dir).replaceAll('\\', '/') || '.';
  const preset = await loadPreset(opts.dir, label, deps.motorVersion, diag);
  if (!preset) return { diag };
  await checkPackageVersion(opts.dir, label, preset.version, diag);
  checkAdapters(preset, diag);
  const examples = await checkCompatConfigs(preset, label, diag);
  let against: string | undefined;
  if (opts.previous && !parsePresetSource(opts.previous)) {
    diag.error('--previous', '', 'invalid-source', t('commands.presetCheck.badSource', { source: opts.previous }));
    return { diag };
  }
  if (opts.previous) {
    const ref = await resolvePreset(opts.previous, opts.dir, loadDeps(opts, deps).remote);
    const previous = await loadPreset(ref.dir, opts.previous, deps.motorVersion, diag);
    if (previous) {
      checkAgainstPrevious(preset, previous, label, diag);
      against = previous.version;
    }
  }
  const params = { name: preset.name, version: preset.version, examples };
  const summary = against === undefined ? t('commands.presetCheck.ok', params) : t('commands.presetCheck.okCompatible', { ...params, previous: against });
  return { diag, summary };
}

/**
 * Every adapter of the preset, whether or not a `compat/` plant uses it: its problems, the reads it frees
 * and the conformance suite (spec 008, contracts/preset.md).
 */
function checkAdapters(preset: Preset, diag: Diagnostics): void {
  for (const adapter of preset.adapters) {
    if ('error' in adapter) {
      reportBroken(adapter, diag);
      continue;
    }
    warnReads(adapter, adapter.file, 'reads', diag);
    if ('forge' in adapter) warnForge(adapter, diag);
    for (const problem of 'forge' in adapter ? forgeProblems(adapter.forge, adapter.examples) : conformanceProblems(adapter.adapter)) {
      diag.error(adapter.file, '', 'adapter-not-conformant', t('preset.adapterNotConformant', { problem }));
    }
  }
}

/** O pacote do feed e o preset.yaml dizem a mesma versão: é ela que vai para o lockfile dos projetos. */
async function checkPackageVersion(dir: string, label: string, version: string, diag: Diagnostics): Promise<void> {
  const text = await readFile(join(dir, 'package.json'), 'utf8').catch(() => undefined);
  if (text === undefined) return;
  const pkg = JSON.parse(text) as { version?: string };
  if (pkg.version !== version) {
    diag.error(`${label}/package.json`, 'version', 'version-mismatch', t('commands.presetCheck.versionMismatch', { pkg: pkg.version ?? t('commands.presetCheck.noVersion'), version }));
  }
}
