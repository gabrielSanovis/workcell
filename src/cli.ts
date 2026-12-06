import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Diagnostics, UNKNOWN_SCHEMA } from './config/diagnostics.js';
import { type CommandDeps, type CommandOptions, defaultCacheDir, realGit } from './commands/context.js';
import { runDoctor } from './commands/doctor.js';
import { runBench } from './commands/bench.js';
import { runInstaller } from './commands/installer.js';
import { runMigrate } from './commands/migrate.js';
import { runPresetCheck } from './commands/preset-check.js';
import { runUpdate } from './commands/update.js';
import { formatChanges, type Outcome, runApply, runPlan, runValidate } from './commands/run.js';
import type { Change } from './generate/plan.js';
import { ExternalError } from './preset/resolve.js';
import { VERSION } from './version.js';

export const EXIT = { ok: 0, failed: 1, usage: 2, external: 3, schema: 4 } as const;

const USAGE = `Uso: workcell <comando> [--dir <pasta>] [--json]

  validate          valida a configuração, o preset, as máquinas e as skills pedidas
  plan [--check]    mostra o que o apply mudaria; com --check, falha se os gerados não batem (pipeline)
  apply             gera os arquivos do agente e atualiza o lockfile
  doctor            o mesmo diagnóstico do início de sessão: fábrica atualizada, chave, lockfile
  installer [--out <arquivo>]
                    gera o instalador de primeiro acesso para produto e QA
  update <pacote|preset> [--to <versão>]
                    sobe a versão de um pacote de skills ou do preset e mostra a diferença
  bench <estação> [--machine <nome>] [--runs <1-10>]
                    roda a bancada da estação com o claude -p, sem gravar no tracker
  preset-check [--previous <origem>]
                    no repositório do preset (--dir): valida compat/ e as regras de versão
  migrate [--check] passa o factory/factory.yaml para a schemaVersion 3 (nomes gerados em inglês), sem mexer no resto
  --version         versão do CLI

Códigos de saída: 0 ok, 1 validação ou diferença, 2 uso, 3 dependência externa, 4 schemaVersion desconhecida.
`;

export function defaultDeps(): CommandDeps {
  return {
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
    git: realGit,
    cacheDir: defaultCacheDir(process.env),
    motorVersion: VERSION,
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
    deps.err(`${(e as Error).message}\n\n${USAGE}`);
    return { kind: 'exit', code: EXIT.usage };
  }
  const { values, positionals } = parsed;
  if (values.version || values.help) {
    deps.out(values.version ? `${VERSION}\n` : USAGE);
    return { kind: 'exit', code: EXIT.ok };
  }
  const [name = '', ...rest] = positionals;
  if (!isValidCall(name, rest, values)) {
    deps.err(USAGE);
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
  const parsed = parse(argv, deps, cwd);
  if (parsed.kind === 'exit') return parsed.code;
  const { name, opts } = parsed;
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
  if (diag.errors.length > 0 || diag.warnings.length > 0) (diag.ok ? deps.out : deps.err)(diag.toText());
  if (diag.ok) deps.out(summary(name, opts, outcome, changes));
  return code;
}

/** Formato do `--json` (contracts/cli.md): só cresce. */
function jsonReport({ diag, plan, file, extra }: Outcome, changes: Change[], code: number): Record<string, unknown> {
  const listed = plan ? { changes: changes.map((c): Omit<Change, 'diff'> => ({ kind: c.kind, path: c.path, ...(c.from ? { from: c.from } : {}), ...(c.detail ? { detail: c.detail } : {}) })) } : {};
  return { ...diag.toJson(listed), ...(file ? { file } : {}), ...extra, ok: code === EXIT.ok };
}

function summary(name: string, opts: CommandOptions, { model, file, summary: ready }: Outcome, changes: Change[]): string {
  if (ready) return ready;
  if (name === 'doctor') return 'workcell doctor: tudo certo\n';
  if (name === 'installer') return `workcell installer: ${file}\nCompartilhe o arquivo com produto e QA; ele não tem segredo.\n`;
  const what = model ? `fábrica ${model.config.name}, preset ${model.preset.name}@${model.preset.version}, ${model.setups.length} estações` : '';
  if (name === 'validate') return `workcell validate: ok (${what})\n`;
  if (opts.check) {
    return changes.length
      ? `workcell plan --check: os arquivos gerados não batem com a configuração\n${formatChanges(changes, false)}Rode workcell apply e commite o resultado.\n`
      : `workcell plan --check: ok (${what})\n`;
  }
  if (changes.length === 0) return `workcell ${name}: nada a mudar\n`;
  return `workcell ${name}: ${formatChanges(changes, name === 'plan')}`;
}
