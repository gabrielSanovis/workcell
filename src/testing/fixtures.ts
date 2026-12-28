import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Diagnostics } from '../config/diagnostics.js';
import { type FactoryModel, loadFactory } from '../factory.js';
import { VERSION } from '../version.js';

/** Pasta temporária apagada pelo `after` do teste. */
export async function tempDir(t: { after: (fn: () => Promise<void>) => void }, prefix = 'factory-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

export async function writeTree(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

/** The repository's English example preset (presets/example), seen from dist/testing. */
export function presetExampleDir(): string {
  return fileURLToPath(new URL('../../presets/example', import.meta.url));
}

/** The preset that goes up to the reviewed pull request (presets/sdlc). */
export function presetSdlcDir(): string {
  return fileURLToPath(new URL('../../presets/sdlc', import.meta.url));
}

/**
 * The lowest engine the example preset's `motor` range allows (its `>=` bound). The tests load the
 * example as that engine, not as the package version: a preset that needs the next engine (1.3.0 and
 * `presetSchema` 2 need 0.43.0) is testable before the release bumps `package.json`.
 */
export function exampleEngine(dir = presetExampleDir()): string {
  const text = readFileSync(join(dir, 'preset.yaml'), 'utf8');
  const bound = /^motor:\s*["']?[^"'\n]*?>=\s*(\d+\.\d+\.\d+)/m.exec(text)?.[1];
  if (!bound) throw new Error(`${dir}/preset.yaml has no >= bound in motor`);
  return bound;
}

const station = (id: string, head: string, body = 'Contrato.\n'): string => `---\nid: ${id}\n${head}---\n${body}`;
const machine = (station: string, skill: string, can: string): string =>
  `---\nstation: ${station}\nversion: 1.0.0\ntooling: { pack: exemplo, skill: ${skill} }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [${can}]\n---\nMáquina de exemplo.\n`;

/** Preset pequeno e válido: Story → refinar, tickets. Cada teste troca o arquivo que quer quebrar. */
export function miniPreset(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    'preset.yaml':
      'presetSchema: 1\nname: preset-exemplo\nversion: 1.2.0\nmotor: ">=0.1.0 <1.0.0"\nstates: [refined, ready]\n' +
      'routes:\n  Story: [refinar, tickets]\npacks:\n  exemplo: { source: "https://example.invalid/skills", ref: v1.0.0, exclude: [setup] }\n' +
      'prices:\n  sonnet: { input: 3, output: 15 }\n',
    'stations/refinar.md': station(
      'refinar',
      'issueTypes: [Story]\naccepts: []\nproduces: refined\nwrites: [update_issue, transition_issue]\ndefaultMachine: entrevista\n' +
        'params:\n  perguntas: { type: number, default: 3 }\ninspection:\n  maxReturns: 2\n  checks: [tem critério de aceite]\n',
      'Rodadas de {perguntas} perguntas.\n',
    ),
    'stations/tickets.md': station(
      'tickets',
      'issueTypes: [Story]\naccepts: [refined]\nproduces: ready\nwrites: [create_subtask, link_issues, transition_issue]\n' +
        'defaultMachine: fatiador\ninspection:\n  maxReturns: 2\n  checks: [bloqueios sem ciclo]\n',
    ),
    'machines/entrevista.md': machine('refinar', 'entrevista', 'update_issue, transition_issue'),
    'machines/fatiador.md': machine('tickets', 'fatiador', 'create_subtask, link_issues, transition_issue'),
    ...overrides,
  };
}

export const skill = (name: string, body: string): string => `---\nname: ${name}\ndescription: skill ${name} de exemplo\n---\n\n${body}\n`;

/**
 * Pacote de skills de exemplo, no formato do `mattpocock/skills`: skills em subpastas, uma
 * dependência citada pelo nome (`entrevista` → `perguntas`), uma citada que é excluída (`setup`) e
 * uma que ninguém cita.
 */
export function packFixture(): Record<string, string> {
  return {
    LICENSE: 'MIT License\n\nCopyright (c) exemplo\n',
    'README.md': 'Pacote de exemplo.\n',
    'skills/produtividade/entrevista/SKILL.md': skill('entrevista', 'Call the Skill tool with "perguntas".'),
    'skills/produtividade/perguntas/SKILL.md': skill('perguntas', 'Pergunte uma coisa por vez.'),
    'skills/produtividade/perguntas/FORMATO.md': 'Formato das perguntas.\n',
    'skills/engenharia/fatiador/SKILL.md': skill('fatiador', 'Se faltar o tracker, rode `/setup`. Use `pesquisa` quando precisar.'),
    'skills/engenharia/pesquisa/SKILL.md': skill('pesquisa', 'Pesquise.'),
    'skills/engenharia/setup/SKILL.md': skill('setup', 'Configura o tracker.'),
    'skills/engenharia/solta/SKILL.md': skill('solta', 'Ninguém me cita.'),
  };
}

/** `git` falso: o clone copia o pacote de exemplo, sem rede. Guarda as chamadas. */
export function fakeGit(pack: Record<string, string> = packFixture(), commit = 'c0ffee0000000000000000000000000000000000') {
  const calls: { args: string[]; cwd?: string }[] = [];
  const git = async (args: string[], cwd?: string): Promise<string> => {
    calls.push({ args, cwd });
    if (args[0] === 'clone') {
      const dir = args[args.length - 1]!;
      await writeTree(dir, { ...pack, '.git/HEAD': 'ref\n' });
      return '';
    }
    if (args[0] === 'rev-parse') return `${commit}\n`;
    throw new Error(`git ${args.join(' ')} não esperado no teste`);
  };
  return { git, calls };
}

/** `factory.yaml` de exemplo para o preset pequeno; cada teste acrescenta o que precisa. */
export const PROJECT_CONFIG = `schemaVersion: 1
name: exemplo
locale: pt-BR
preset:
  uses: ./factory/preset
tracker:
  type: jira
  mcpServer: mcp-atlassian
  mcpUrl: https://example.invalid/mcp
  project: DEMO
  states:
    refined: "Refinada"
    ready: "Pronto para dev"
access:
  apimKeyEnv: TRACKER_MCP_KEY
`;

/** O `PROJECT_CONFIG` (schemaVersion 1) escrito na schemaVersion 2. */
export const PROJECT_CONFIG_V2 = `schemaVersion: 2
name: exemplo
locale: pt-BR
preset:
  uses: ./factory/preset
trackers:
  jira:
    mcpServer: mcp-atlassian
    mcpUrl: https://example.invalid/mcp
    project: DEMO
    keyEnv: TRACKER_MCP_KEY
    approval: ask
    states:
      refined: "Refinada"
      ready: "Pronto para dev"
`;

/** O `PROJECT_CONFIG_V2` na schemaVersion 3: o mesmo formato, com os nomes gerados em inglês. */
export const PROJECT_CONFIG_V3 = PROJECT_CONFIG_V2.replace('schemaVersion: 2', 'schemaVersion: 3');

/** The `PROJECT_CONFIG_V3` in `schemaVersion` 4 (spec 007), as `workcell migrate` writes it: targets, the origin and where each product lives. */
export const PROJECT_CONFIG_V4 = `schemaVersion: 4
name: exemplo
locale: pt-BR
preset:
  uses: ./factory/preset
targets:
  jira:
    mcpServer: mcp-atlassian
    mcpUrl: https://example.invalid/mcp
    project: DEMO
    keyEnv: TRACKER_MCP_KEY
    approval: ask

origins:
  jira: { target: jira, trigger: manual }

products:
  refined:
    lives:
      jira: { status: "Refinada" }
  ready:
    lives:
      jira: { status: "Pronto para dev" }
`;

/** The same project with GitHub Issues as the external target (issue #83). */
export const PROJECT_CONFIG_GITHUB = `schemaVersion: 3
name: exemplo
locale: pt-BR
preset:
  uses: ./factory/preset
trackers:
  github:
    mcpServer: github
    mcpUrl: https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies
    project: DEMO
    repository: octo-org/app
    keyEnv: GITHUB_MCP_TOKEN
    approval: ask
    states:
      refined: "factory:refined"
      ready: "factory:ready"
`;

/** The `PROJECT_CONFIG_GITHUB` in `schemaVersion` 4, as `workcell migrate` writes it: the products live as labels (spec 007 R4). */
export const PROJECT_CONFIG_GITHUB_V4 = `schemaVersion: 4
name: exemplo
locale: pt-BR
preset:
  uses: ./factory/preset
targets:
  github:
    mcpServer: github
    mcpUrl: https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies
    project: DEMO
    repository: octo-org/app
    keyEnv: GITHUB_MCP_TOKEN
    approval: ask

origins:
  github: { target: github, trigger: manual }

products:
  refined:
    lives:
      github: { label: "factory:refined" }
  ready:
    lives:
      github: { label: "factory:ready" }
`;

/** Projeto de exemplo: a configuração e o preset pequeno numa pasta local. */
export function projectFixture(config = PROJECT_CONFIG, overrides: Record<string, string> = {}): Record<string, string> {
  const preset = Object.fromEntries(Object.entries(miniPreset()).map(([k, v]) => [`factory/preset/${k}`, v]));
  return { 'factory/factory.yaml': config, ...preset, ...overrides };
}

/** Monta a fábrica de um projeto de exemplo já gravado em `root`; falha o teste se não validar. */
export async function loadModel(root: string, motorVersion = VERSION): Promise<FactoryModel> {
  const diag = new Diagnostics();
  const model = await loadFactory(root, { motorVersion }, diag);
  if (!model) throw new Error(diag.toText());
  return model;
}

/**
 * Token falso no formato do GitHub, montado em execução para que a varredura de segredos do
 * repositório não o confunda com um token de verdade.
 */
export const FAKE_GITHUB_TOKEN = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
