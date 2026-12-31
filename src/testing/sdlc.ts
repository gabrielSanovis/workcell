import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Item } from '../board/items.js';
import { exampleEngine, presetSdlcDir, skill } from './fixtures.js';
import { type FakeForge, acmeAnswer, githubAnswer, REPO } from './forge-plant.js';
import { ACME_FORGE_ANSWERS, ACME_FORGE_ANSWERS_EXAMPLES, acmeForgeFiles } from './forge.js';
import { forgeTool, type ForgeSession, forgeSession, gitTool, KEY, trackerTool } from './forge-session.js';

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
  target: 'type: github-forge\n    mcpUrl: https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral&tools=add_issue_comment',
  preset: {},
  answer: githubAnswer,
  reads: ({ pull }) => ['get_check_runs', 'get_status', 'get_reviews', 'get_review_comments', 'get'].map((method) => ({ tool: 'pull_request_read', args: { method, owner, repo, pullNumber: pull.number, ...(method === 'get' || method === 'get_status' ? {} : { perPage: 100 }) } })),
  steps: true,
  merges: [{ tool: forgeTool('merge_pull_request'), args: { owner, repo, pullNumber: 57, expectedHeadSha: 'a'.repeat(40) } }, shell('gh pr merge 57 --squash')],
};

export const ACME_KIND: ForgeKind = {
  name: 'a forge of the preset',
  target: 'type: acme-forge\n    mcpUrl: https://forge.acme.example/mcp',
  preset: acmeForgeFiles(ACME_FORGE_ANSWERS, ACME_FORGE_ANSWERS_EXAMPLES),
  answer: acmeAnswer,
  reads: ({ pull }) => ['get_change_builds', 'get_change_reviews', 'get_change_notes', 'get_change'].map((tool) => ({ tool, args: { repository: REPO, change: pull.number } })),
  steps: false,
  merges: [{ tool: forgeTool('merge_change'), args: { project_owner: owner, project_name: repo, change: 57, commit: 'a'.repeat(40) } }, shell('acme change merge 57')],
};

const lives = (status: string): string => `{ lives: { jira: { status: "${status}" } } }`;

interface PlantOptions {
  /** The status the plant gives to `merged` in the tracker; without it, the issue keeps the one it has. */
  mergedStatus?: string;
  /** Other keys of `factory.yaml`, such as `stations`. */
  more?: string;
}

const plantOf = ({ target }: ForgeKind, { mergedStatus, more = '' }: PlantOptions): string => `schemaVersion: 4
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
    impact:
      low: ["src/**"]
origins:
  jira: { target: jira, trigger: manual }
products:
  refined: ${lives('Refined')}
  mapped: ${lives('Mapped')}
  specified: ${lives('Specified')}
  ready: ${lives('Ready for dev')}
  change: { lives: { code: { pullRequest: draft } } }
  pr-description: { lives: { code: { pullRequest: description } } }
  review-report: { lives: { code: { pullRequest: review } } }
  qa-report: { lives: { code: { pullRequest: comment } } }
  merged: { lives: { ${mergedStatus === undefined ? '' : `jira: { status: "${mergedStatus}" }, `}code: { pullRequest: merged } } }
${more}`;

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
export function sdlcPlant(kind: ForgeKind, options: PlantOptions = {}) {
  const preset = filesOf(presetSdlcDir());
  const inPlant = Object.entries({ ...preset, ...kind.preset }).map(([path, text]) => [`factory/preset/${path}`, text]);
  return {
    plant: { 'factory/factory.yaml': plantOf(kind, options), ...(Object.fromEntries(inPlant) as Record<string, string>) },
    setting: { motorVersion: exampleEngine(presetSdlcDir()), pack: packOf(preset) },
  };
}

export async function sdlcSession(t: Parameters<typeof forgeSession>[0], kind: ForgeKind, options: PlantOptions = {}) {
  const p = await forgeSession(t, { ...sdlcPlant(kind, options), answer: kind.answer });
  return { ...p, readAll: () => readAll(p, kind) };
}

/** Everything the station reads of the pull request, which it reads last: that is what ties the checks to the commit. */
async function readAll(p: ForgeSession, kind: ForgeKind): Promise<void> {
  for (const { tool, args } of kind.reads(p.forge)) await p.call(forgeTool(tool), args);
}

export type SdlcSession = Awaited<ReturnType<typeof sdlcSession>>;

export const opened = (commit: string): string => `<write op="open_pull_request" issue="${KEY}" commit="${commit}"><field name="summary">Accept a pasted email</field><field name="description"><p>Trims the email. To verify: npm test.</p></field></write>`;

export const described = (commit: string, words = 'An email pasted with spaces is accepted. src/login.ts trims it.'): string => `<write op="update_pull_request" issue="${KEY}" commit="${commit}"><field name="description"><p>${words}</p></field></write>`;
export const brief = (commit: string): string => `<write op="pull_request_comment" issue="${KEY}" commit="${commit}"><field name="comment"><p>To test, at ${commit}: paste an email with spaces.</p></field></write>`;

export const qaReport = (commit: string, route?: string): string => `<write op="pull_request_comment" issue="${KEY}" commit="${commit}"><field name="comment"><p>At ${commit}: a pasted email, tested.</p>${route === undefined ? '' : `<p>route: ${route}</p>`}</field></write>`;

/** What a session does in each station, checking on the way that nothing else merges. */
export function flowOf(kind: ForgeKind) {
  /** No way to merge but the call of the board, whatever station is active. */
  const noMerge = async (p: SdlcSession): Promise<void> => {
    for (const { tool, args } of kind.merges) assert.equal((await p.ask(tool, args)).decision, 'deny', `${tool} ${JSON.stringify(args)}`);
  };

  /** The next call of a write: the one that is not done, of a review in steps, or the only one. */
  const nextCall = (item: Item, at: number) => {
    const [target] = Object.values(item.writes[at]!.targets);
    if (target!.status === 'pushed') return undefined;
    return target!.steps ? target!.steps.find((s) => !item.code!.openReview?.done.includes(s.key)) : target!.call;
  };

  /** Inspects and records the batch, and makes its writes in order; the person accepts each question. Gives how many there were. */
  const deliver = async (p: SdlcSession, station: string, lote: string): Promise<number> => {
    const before = (await p.item()).writes.length;
    await p.batch(station, lote);
    // A review and a merge need reads made after their batch.
    if (station === 'review' || station === 'merge') await p.readAll();
    const after = (await p.item()).writes.length;
    assert.ok(after > before, 'the batch is on the board');
    let asked = 0;
    for (let at = before; at < after; at++) {
      for (let next = nextCall(await p.item(), at); next; next = nextCall(await p.item(), at)) {
        const args = next.tool === trackerTool('jira_transition_issue') ? { ...next.args, transition_id: '31' } : next.args;
        const made = await p.call(next.tool, args);
        assert.ok(['ask', 'allow'].includes(made.decision), made.reason);
        assert.doesNotMatch(made.text, /^failed/);
        if (made.decision === 'ask') asked++;
        if (station === 'review') await p.readAll();
      }
    }
    await noMerge(p);
    return asked;
  };

  const begin = async (p: SdlcSession, station: string): Promise<void> => {
    p.newSession(`${station}-${Math.random().toString(36).slice(2)}`);
    await p.say(`/factory-${station} ${KEY}`);
    await noMerge(p);
  };

  const pushed = async (p: SdlcSession, code: string): Promise<string> => {
    const commit = await p.committed({ 'src/login.ts': code });
    assert.match((await p.call(gitTool('branch_diff'), { issue: KEY, commit })).text, /"files":\["M\\tsrc\/login\.ts"\]/, 'the inspector has the diff before the pull request');
    assert.equal((await p.call(gitTool('push_branch'), { issue: KEY, commit })).decision, 'allow');
    return commit;
  };

  const implemented = async (p: SdlcSession): Promise<string> => {
    await begin(p, 'implement');
    const commit = await pushed(p, 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
    assert.equal(await deliver(p, 'implement', opened(commit)), 1);
    await p.readAll();
    return commit;
  };

  /** The two texts of `handoff`, about the commit at the head. */
  const handedOff = async (p: SdlcSession, commit: string, words?: string): Promise<void> => {
    await begin(p, 'handoff');
    await p.readAll();
    assert.equal(await deliver(p, 'handoff', described(commit, words) + brief(commit)), 2, 'one question for each text');
    assert.equal((await p.item()).state, 'pr-description');
    await p.readAll();
  };

  /** The report of `qa` about the commit; `route` is its last line. */
  const tested = async (p: SdlcSession, commit: string, route?: string): Promise<void> => {
    await begin(p, 'qa');
    await p.readAll();
    assert.equal(await deliver(p, 'qa', qaReport(commit, route)), 1);
    await p.readAll();
  };

  return { noMerge, nextCall, tested, deliver, begin, pushed, implemented, handedOff };
}
