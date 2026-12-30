import assert from 'node:assert/strict';
import { Diagnostics } from '../config/diagnostics.js';
import { type FactoryModel, loadFactory } from '../factory.js';
import { readLock } from '../generate/lock.js';
import { computePlan } from '../generate/plan.js';
import { vendorOnline } from '../generate/vendor.js';
import { VERSION } from '../version.js';
import { fakeGit, projectFixture, tempDir, writeTree } from './fixtures.js';

/**
 * A project whose plant has a forge (docs/specs/009-repository-forge): Jira for the issues, GitHub for the
 * pull requests, and a line that implements and reviews. The tests make its plan here, without the network.
 */

export const FORGE_BLOCK = `  code:
    type: github-forge
    mcpServer: github-code
    mcpUrl: https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral&tools=add_issue_comment
    keyEnv: FORGE_MCP_TOKEN
    repository: acme/shop
    base: main
    impact:
      low: ["docs/**"]
`;

export const FORGE_CONFIG = `schemaVersion: 4
name: shop
preset:
  uses: ./factory/preset
targets:
  jira:
    mcpServer: mcp-atlassian
    mcpUrl: https://example.invalid/mcp
    keyEnv: TRACKER_MCP_KEY
    project: SHOP
${FORGE_BLOCK}
origins:
  jira: { target: jira, trigger: manual }

products:
  ready:
    lives: { jira: { status: "Ready for dev" } }
  change:
    lives: { code: { pullRequest: draft } }
  review-report:
    lives: { code: { pullRequest: review }, jira: { status: "In review" } }
`;

const station = (id: string, head: string, writes: string): string =>
  `---\nid: ${id}\ntitle: ${id} a ticket\nissueTypes: [Story]\n${head}writes: [${writes}]\ndefaultMachine: ${id}-machine\ninspection:\n  maxReturns: 2\n  checks: [it serves the ticket]\n---\nContract of ${id}.\n`;
const machine = (id: string, skill: string, can: string): string =>
  `---\nstation: ${id}\nversion: 1.0.0\ntooling: { pack: exemplo, skill: ${skill} }\nengine: { model: opus, effort: high }\noperator: claude-code\ncan: [${can}]\n---\nA machine.\n`;

const IMPLEMENT = 'start_branch, commit, push_branch, open_pull_request, update_pull_request, reply_review_comment, add_comment';
const REVIEW = 'submit_review, reply_review_comment, transition_issue';

export function forgePreset(): Record<string, string> {
  return {
    'preset.yaml': `presetSchema: 2
name: forge-example
version: 1.0.0
motor: ">=0.1.0 <1.0.0"
products:
  ready: { description: "Work ready for development" }
  change: { description: "The change, in a pull request" }
  review-report: { description: "The review of a change" }
lines:
  build:
    type: Story
    stations: [tickets, implement, review]
    delivers: review-report
    loops:
      rethink: { from: implement, to: tickets, early: true }
      rework: { from: review, to: implement }
packs:
  exemplo: { source: "https://example.invalid/skills", ref: v1.0.0, exclude: [setup] }
`,
    'stations/tickets.md': station('tickets', 'receives: []\ndelivers: ready\n', 'update_issue, transition_issue'),
    'stations/implement.md': station('implement', 'receives: [ready, review-report]\ndelivers: change\n', IMPLEMENT),
    'stations/review.md': station('review', 'receives: [change]\ndelivers: review-report\n', REVIEW),
    'machines/tickets-machine.md': machine('tickets', 'entrevista', 'update_issue, transition_issue'),
    'machines/implement-machine.md': machine('implement', 'fatiador', IMPLEMENT),
    'machines/review-machine.md': machine('review', 'pesquisa', REVIEW),
  };
}

/** The files of the project; `preset` adds files to the preset or replaces them. */
export function forgeProject(config = FORGE_CONFIG, preset: Record<string, string> = {}): Record<string, string> {
  const base = projectFixture(config);
  const files = Object.fromEntries(Object.entries({ ...forgePreset(), ...preset }).map(([path, text]) => [`factory/preset/${path}`, text]));
  return { 'factory/factory.yaml': base['factory/factory.yaml']!, ...files };
}

type Test = Parameters<typeof tempDir>[0];

/** What a project with another preset changes: the engine it runs on and the packs its machines use. */
export interface Setting {
  motorVersion?: string;
  pack?: Record<string, string>;
}

export async function loadForgeProject(t: Test, files = forgeProject(), { motorVersion = VERSION }: Setting = {}): Promise<{ root: string; diag: Diagnostics; model: FactoryModel | undefined }> {
  const root = await tempDir(t);
  await writeTree(root, files);
  const diag = new Diagnostics();
  const model = await loadFactory(root, { motorVersion }, diag);
  return { root, diag, model };
}

/** The files `apply` would write, with the packs coming from a fake git. */
async function generated(t: Test, model: FactoryModel, { pack }: Setting): Promise<Record<string, string>> {
  const diag = new Diagnostics();
  const vendored = await vendorOnline(model, { git: fakeGit(pack).git, cacheDir: await tempDir(t) }, diag, await readLock(model.root, diag));
  const { writes } = await computePlan({ model, vendored, oldLock: await readLock(model.root, diag), mode: 'apply' }, diag);
  assert.deepEqual(diag.errors, []);
  return Object.fromEntries(writes.map(({ path, content }) => [path, String(content)]));
}

/** The project with its generated files written, as `apply` does it. */
export async function applied(t: Test, files = forgeProject(), setting: Setting = {}): Promise<{ root: string; model: FactoryModel; files: Record<string, string> }> {
  const { root, model, diag } = await loadForgeProject(t, files, setting);
  assert.ok(model, diag.toText());
  const out = await generated(t, model, setting);
  await writeTree(root, out);
  assert.deepEqual(await generated(t, model, setting), {}, 'a second plan has nothing to change');
  return { root, model, files: out };
}
