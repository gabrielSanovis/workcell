import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { exampleEngine, presetSdlcDir, skill } from './fixtures.js';
import { type FakeForge, acmeAnswer, githubAnswer, REPO } from './forge-plant.js';
import { ACME_FORGE_ANSWERS, ACME_FORGE_ANSWERS_EXAMPLES, acmeForgeFiles } from './forge.js';
import { forgeTool, type ForgeSession, forgeSession } from './forge-session.js';

/** A session of a plant with the preset of the repository, `presets/sdlc`, and one of two forges (spec 009, SC-006 and SC-007). */

type Args = Record<string, unknown>;

/** What changes from one forge to the other: its target in the plant, what its server answers and its reads. */
export interface ForgeKind {
  name: string;
  target: string;
  preset: Record<string, string>;
  answer: typeof githubAnswer;
  /** The pull request, its checks and its reviews with their threads, as calls. */
  reads: (forge: FakeForge) => { tool: string; args: Args }[];
  /** Whether the review goes in steps: then each finding is a call, with a stamp of its own. */
  steps: boolean;
  /** The ways to merge the agent could try. */
  merges: { tool: string; args: Args }[];
}

const [owner, repo] = REPO.split('/');
const shell = (command: string) => ({ tool: 'Bash', args: { command } });

export const GITHUB_KIND: ForgeKind = {
  name: 'github-forge',
  target: 'type: github-forge\n    mcpUrl: https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral',
  preset: {},
  answer: githubAnswer,
  reads: ({ pull }) => ['get_check_runs', 'get_status', 'get_reviews', 'get_review_comments', 'get'].map((method) => ({ tool: 'pull_request_read', args: { method, owner, repo, pullNumber: pull.number, ...(method === 'get' || method === 'get_status' ? {} : { perPage: 100 }) } })),
  steps: true,
  merges: [{ tool: forgeTool('merge_pull_request'), args: { owner, repo, pullNumber: 57 } }, shell('gh pr merge 57 --squash')],
};

export const ACME_KIND: ForgeKind = {
  name: 'a forge of the preset',
  target: 'type: acme-forge\n    mcpUrl: https://forge.acme.example/mcp',
  preset: acmeForgeFiles(ACME_FORGE_ANSWERS, ACME_FORGE_ANSWERS_EXAMPLES),
  answer: acmeAnswer,
  reads: ({ pull }) => ['get_change_builds', 'get_change_reviews', 'get_change_notes', 'get_change'].map((tool) => ({ tool, args: { repository: REPO, change: pull.number } })),
  steps: false,
  merges: [{ tool: forgeTool('merge_change'), args: { change: 57 } }, shell('acme change merge 57')],
};

const lives = (status: string): string => `{ lives: { jira: { status: "${status}" } } }`;

const plantOf = ({ target }: ForgeKind): string => `schemaVersion: 4
name: shop
preset:
  uses: ./factory/preset
targets:
  jira:
    mcpServer: mcp-atlassian
    mcpUrl: https://example.invalid/mcp
    keyEnv: TRACKER_MCP_KEY
    project: SHOP
  code:
    ${target}
    mcpServer: github-code
    keyEnv: FORGE_MCP_TOKEN
    repository: ${REPO}
    base: main
origins:
  jira: { target: jira, trigger: manual }
products:
  refined: ${lives('Refined')}
  mapped: ${lives('Mapped')}
  specified: ${lives('Specified')}
  ready: ${lives('Ready for dev')}
  change: { lives: { code: { pullRequest: draft } } }
  review-report: { lives: { code: { pullRequest: review } } }
`;

function filesOf(dir: string): Record<string, string> {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(files.map((entry) => join(entry.parentPath, entry.name)).map((path) => [relative(dir, path).replaceAll('\\', '/'), readFileSync(path, 'utf8')]));
}

/** A pack with every skill the machines of the preset use. */
function packOf(preset: Record<string, string>): Record<string, string> {
  const names = Object.values(preset).flatMap((text) => /^tooling: \{ pack: mattpocock, skill: ([a-z-]+) \}$/m.exec(text.replaceAll('\r', ''))?.[1] ?? []);
  return { LICENSE: 'MIT License\n', ...Object.fromEntries([...new Set(names)].map((name) => [`skills/${name}/SKILL.md`, skill(name, 'Works.')])) };
}

/** The files of the plant with its preset, the engine it asks for and its pack of skills. */
export function sdlcPlant(kind: ForgeKind) {
  const preset = filesOf(presetSdlcDir());
  const inPlant = Object.entries({ ...preset, ...kind.preset }).map(([path, text]) => [`factory/preset/${path}`, text]);
  return {
    plant: { 'factory/factory.yaml': plantOf(kind), ...(Object.fromEntries(inPlant) as Record<string, string>) },
    setting: { motorVersion: exampleEngine(presetSdlcDir()), pack: packOf(preset) },
  };
}

export async function sdlcSession(t: Parameters<typeof forgeSession>[0], kind: ForgeKind) {
  const p = await forgeSession(t, { ...sdlcPlant(kind), answer: kind.answer });
  return { ...p, readAll: () => readAll(p, kind) };
}

/** Everything the station reads of the pull request, which it reads last: that is what ties the checks to the commit. */
async function readAll(p: ForgeSession, kind: ForgeKind): Promise<void> {
  for (const { tool, args } of kind.reads(p.forge)) await p.call(forgeTool(tool), args);
}
