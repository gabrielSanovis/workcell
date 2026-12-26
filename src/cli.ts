import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Diagnostics, UNKNOWN_SCHEMA } from './config/diagnostics.js';
import { checkLocalLocale, detectLocale } from './config/locale.js';
import { type CommandDeps, type CommandOptions, defaultCacheDir, realGit } from './commands/context.js';
import { runDoctor } from './commands/doctor.js';
import { runBench } from './commands/bench.js';
import { runInstaller } from './commands/installer.js';
import { runMigrate } from './commands/migrate.js';
import { runPresetCheck } from './commands/preset-check.js';
import { runUpdate } from './commands/update.js';
import { formatChanges, type Outcome, runApply, runPlan, runValidate } from './commands/run.js';
import type { Change } from './generate/plan.js';
import { graphMermaid } from './generate/graph.js';
import { setLocale, t } from './i18n/index.js';
import { ExternalError } from './preset/resolve.js';
import { VERSION } from './version.js';

export const EXIT = { ok: 0, failed: 1, usage: 2, external: 3, schema: 4 } as const;

export function defaultDeps(): CommandDeps {
  return {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    git: realGit,
    cacheDir: defaultCacheDir(process.env),
    motorVersion: VERSION,
    // This file is bin/workcell.js in the package and dist/cli.js in a build: the package root is one up.
    engineRoot: fileURLToPath(new URL('../', import.meta.url)),
  };
}

type Runner = (opts: CommandOptions, deps: CommandDeps) => Promise<Outcome>;

/** Opções que só valem em alguns comandos. */
const SPECIFIC = ['check', 'out', 'to', 'machine', 'runs', 'previous'] as const;
type Specific = (typeof SPECIFIC)[number];

interface CommandSpec {
  run: Runner;
  /** Recebe um argumento: o pacote ou `preset` (update), a estação (bench). */
  target?: true;
  options?: Specific[];
}

const COMMANDS: Record<string, CommandSpec> = {
  validate: { run: runValidate },
  plan: { run: runPlan, options: ['check'] },
  apply: { run: runApply },
  doctor: { run: runDoctor },
  installer: { run: runInstaller, options: ['out'] },
  update: { run: runUpdate, target: true, options: ['to'] },
  bench: { run: runBench, target: true, options: ['machine', 'runs'] },
  'preset-check': { run: runPresetCheck, options: ['previous'] },
  migrate: { run: runMigrate, options: ['check'] },
};

type Parsed = { kind: 'run'; name: string; opts: CommandOptions } | { kind: 'exit'; code: number };

const OPTIONS = {
  dir: { type: 'string' },
  out: { type: 'string' },
  to: { type: 'string' },
  machine: { type: 'string' },
  runs: { type: 'string' },
  previous: { type: 'string' },
  json: { type: 'boolean' },
  check: { type: 'boolean' },
  version: { type: 'boolean' },
  help: { type: 'boolean' },
} as const;

type Values = ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; options: typeof OPTIONS }>>['values'];

function parse(argv: string[], deps: CommandDeps, cwd: string): Parsed {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
  } catch (e) {
    deps.err(`${(e as Error).message}\n\n${t('cli.usage')}`);
    return { kind: 'exit', code: EXIT.usage };
  }
  const { values, positionals } = parsed;
  if (values.version || values.help) {
    deps.out(values.version ? `${VERSION}\n` : t('cli.usage'));
    return { kind: 'exit', code: EXIT.ok };
  }
  const [name = '', ...rest] = positionals;
  if (!isValidCall(name, rest, values)) {
    deps.err(t('cli.usage'));
    return { kind: 'exit', code: EXIT.usage };
  }
  return { kind: 'run', name, opts: toOptions(values, rest[0], cwd) };
}

/** Comando conhecido, com o argumento que ele pede, só as opções dele e `--runs` de 1 a 10. */
function isValidCall(name: string, rest: string[], values: Values): boolean {
  const spec = COMMANDS[name];
  if (!spec) return false;
  const used = SPECIFIC.filter((o) => values[o] !== undefined && values[o] !== false);
  const runs = values.runs === undefined ? 1 : Number(values.runs);
  return rest.length === (spec.target ? 1 : 0) && used.every((o) => spec.options?.includes(o)) && Number.isInteger(runs) && runs >= 1 && runs <= 10;
}

function toOptions(values: Values, target: string | undefined, cwd: string): CommandOptions {
  return {
    dir: resolve(cwd, values.dir ?? '.'),
    json: values.json === true,
    check: values.check === true,
    ...(values.out ? { out: resolve(cwd, values.out) } : {}),
    ...(target ? { target } : {}),
    ...(values.to ? { to: values.to } : {}),
    ...(values.machine ? { machine: values.machine } : {}),
    ...(values.runs ? { runs: Number(values.runs) } : {}),
    ...(values.previous ? { previous: values.previous } : {}),
  };
}

export async function run(argv: string[], deps: CommandDeps = defaultDeps(), cwd = process.cwd()): Promise<number> {
  // O uso sai no idioma da fábrica da pasta atual; o comando, no da fábrica do --dir.
  setLocale(await detectLocale(cwd));
  const parsed = parse(argv, deps, cwd);
  if (parsed.kind === 'exit') return parsed.code;
  const { name, opts } = parsed;
  setLocale(await detectLocale(opts.dir));
  const localLocale = await checkLocalLocale(opts.dir);
  if (!localLocale.ok) return report(name, opts, { diag: localLocale }, deps);
  try {
    return report(name, opts, await COMMANDS[name]!.run(opts, deps), deps);
  } catch (e) {
    if (!(e instanceof ExternalError)) throw e;
    if (opts.json) {
      const diag = new Diagnostics();
      diag.error('', '', 'external-dependency', e.message);
      deps.out(`${JSON.stringify(diag.toJson())}\n`);
    } else deps.err(`${e.message}\n`);
    return EXIT.external;
  }
}

function exitCode(diag: Diagnostics, differs: boolean): number {
  if (diag.has(UNKNOWN_SCHEMA)) return EXIT.schema;
  return diag.ok && !differs ? EXIT.ok : EXIT.failed;
}

function report(name: string, opts: CommandOptions, outcome: Outcome, deps: CommandDeps): number {
  const { diag, plan } = outcome;
  const changes = plan?.changes ?? [];
  const code = exitCode(diag, opts.check && changes.length > 0);
  if (opts.json) {
    deps.out(`${JSON.stringify(jsonReport(outcome, changes, code))}\n`);
    return code;
  }
  printFindings(outcome, deps);
  if (diag.ok) deps.out(summary(name, opts, outcome, changes) + graphText(opts, outcome));
  return code;
}

/** The errors and warnings, then what the command could not check. */
function printFindings({ diag, notes = [] }: Outcome, deps: CommandDeps): void {
  if (diag.errors.length > 0 || diag.warnings.length > 0) (diag.ok ? deps.out : deps.err)(diag.toText());
  for (const note of notes) deps.out(`${note}\n`);
}

/** `plan` draws the plant after the changes; `plan --check` stays a pass or fail for the CI. */
function graphText(opts: CommandOptions, { graph }: Outcome): string {
  return graph && !opts.check ? t('cli.planGraph', { mermaid: graphMermaid(graph) }) : '';
}

/** Formato do `--json` (contracts/cli.md): só cresce. */
function jsonReport({ diag, plan, file, extra, graph, notes }: Outcome, changes: Change[], code: number): Record<string, unknown> {
  const listed = plan ? { changes: changes.map((c): Omit<Change, 'diff'> => ({ kind: c.kind, path: c.path, ...(c.from ? { from: c.from } : {}), ...(c.detail ? { detail: c.detail } : {}) })) } : {};
  return { ...diag.toJson(listed), ...(file ? { file } : {}), ...(graph ? { graph } : {}), ...(notes ? { notes } : {}), ...extra, ok: code === EXIT.ok };
}

function summary(name: string, opts: CommandOptions, { model, file, summary: ready }: Outcome, changes: Change[]): string {
  if (ready) return ready;
  if (name === 'doctor') return t('cli.doctorOk');
  if (name === 'installer') return t('cli.installerDone', { file: file ?? '' });
  const what = model ? t('cli.factorySummary', { name: model.config.name, preset: model.preset.name, version: model.preset.version, stations: model.setups.length }) : '';
  if (name === 'validate') return t('cli.validateOk', { what });
  if (opts.check) return changes.length ? t('cli.checkDiffers', { changes: formatChanges(changes, false) }) : t('cli.checkOk', { what });
  if (changes.length === 0) return t('cli.nothingToChange', { command: name });
  return `workcell ${name}: ${formatChanges(changes, name === 'plan')}`;
}
