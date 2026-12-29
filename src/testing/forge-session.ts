import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { BATCH_RECORDED, type BatchResult, recordBatch } from '../board/batch.js';
import type { ManifestForgeTarget } from '../board/code.js';
import { readBoardConfig } from '../board/config.js';
import { gitContains, gitDiff } from '../board/diff.js';
import type { Item } from '../board/items.js';
import type { Manifest } from '../board/manifest.js';
import { boardDir, BoardStore } from '../board/store.js';
import { type HookName, runHook } from '../hooks/main.js';
import { createRepoServer } from '../repository/server.js';
import { type Conversation, conversation } from './conversation.js';
import { tempDir, writeTree } from './fixtures.js';
import { FakeForge, ForgeRefusal, githubAnswer, REPO } from './forge-plant.js';
import { applied, FORGE_CONFIG, forgeProject, type Setting } from './forge-project.js';

/**
 * A session of a generated plant with a forge (spec 009, part 7): the hook decides each call, and the ones it
 * lets through run for real in git, with a folder as the remote, and in a fake forge. The hooks run in this
 * process, from their entry point.
 */

type Test = Parameters<typeof tempDir>[0];
type Args = Record<string, unknown>;

export const KEY = 'SHOP-12';
export const ITEM = `jira-${KEY}`;
export const gitTool = (name: string): string => `mcp__factory-repo__${name}`;
export const forgeTool = (name: string): string => `mcp__github-code__${name}`;
export const trackerTool = (name: string): string => `mcp__mcp-atlassian__${name}`;

export interface Verdict {
  /** '' is no opinion. */
  decision: '' | 'allow' | 'ask' | 'deny';
  reason: string;
  input?: Args;
  err: string;
}

export const denied = ({ decision, reason }: Verdict, why: RegExp): void => {
  assert.equal(decision, 'deny', reason);
  assert.match(reason, why);
};

const manifestFile = (root: string): string => join(root, '.claude/factory/manifest.json');

interface SessionOptions {
  files?: Record<string, string>;
  config?: string;
  /** The files of the plant and its preset, in place of the small preset of the tests. */
  plant?: Record<string, string>;
  setting?: Setting;
  /** What the server of the forge answers. */
  answer?: typeof githubAnswer;
}

/** The tracker takes every write: what it stores is not looked at here. */
const trackerAnswer = (): string => JSON.stringify({ id: '10001', message: 'ok' });

export async function forgeSession(t: Test, { files = {}, config = FORGE_CONFIG, plant, setting, answer: forgeAnswer = githubAnswer }: SessionOptions = {}) {
  const { root } = await applied(t, plant ?? forgeProject(config.replace('acme/shop', REPO)), setting);
  const base = (await tempDir(t)).replaceAll('\\', '/');
  const [data, remote] = [`${base}/data`, `${base}/${REPO}.git`];
  mkdirSync(data, { recursive: true });
  writeFileSync(`${base}/gitconfig`, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[init]\n\tdefaultBranch = main\n');
  const own = { GIT_CONFIG_GLOBAL: `${base}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', LOCALAPPDATA: data, XDG_DATA_HOME: data };
  const chat = await conversation(t, root, own);
  const env: NodeJS.ProcessEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))), ...chat.env, CLAUDE_PROJECT_DIR: root };
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  /** Changes the manifest as another plant, or a newer engine, would have it. */
  const editManifest = (edit: (m: Manifest & { targets: { code: ManifestForgeTarget } }) => void): void => {
    const manifest = JSON.parse(readFileSync(manifestFile(root), 'utf8')) as Parameters<typeof edit>[0];
    edit(manifest);
    writeFileSync(manifestFile(root), JSON.stringify(manifest));
  };
  editManifest((m) => (m.targets.code.remotes = [`.*/(${REPO})\\.git`]));
  await writeTree(root, { 'factory/local.yaml': 'person: Ana\n', '.gitignore': '.claude/factory/state/\nfactory/local.yaml\n', 'src/login.ts': 'const a = 1;\n', ...files });
  git('init', '--quiet', '--bare', remote);
  git('init', '--quiet');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'first');
  git('remote', 'add', 'origin', remote);
  git('push', '--quiet', 'origin', 'main');

  const forge = new FakeForge();
  const store = await BoardStore.open(boardDir('shop', env), 'shop');
  await store.updateItem<Item>(ITEM, () => ({ id: ITEM, keys: { jira: KEY }, writes: [] }));
  await store.addKeys({ [`jira:${KEY}`]: ITEM });

  const client = new Client({ name: 'test', version: '1' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([createRepoServer({ root, env }).connect(serverSide), client.connect(clientSide)]);
  t.after(() => client.close());

  let session = chat.session;
  const hook = async (name: HookName, input: Args): Promise<{ out: string; err: string }> => {
    let [out, err] = ['', ''];
    const stdin = JSON.stringify({ session_id: session, transcript_path: chat.transcript, cwd: root, ...input });
    const code = await runHook(name, { stdin, env, cwd: root, out: (text) => (out += text), err: (text) => (err += text) });
    assert.equal(code, 0, err);
    return { out, err };
  };

  /** What the hook says before the tool. */
  const ask = async (tool_name: string, tool_input: Args = {}): Promise<Verdict> => {
    const { out, err } = await hook('pre-tool-use', { hook_event_name: 'PreToolUse', tool_name, tool_input });
    const answer = out === '' ? {} : (JSON.parse(out) as { hookSpecificOutput: { permissionDecision?: Verdict['decision']; permissionDecisionReason?: string; updatedInput?: Args } }).hookSpecificOutput;
    return { decision: answer.permissionDecision ?? '', reason: answer.permissionDecisionReason ?? '', ...(answer.updatedInput ? { input: answer.updatedInput } : {}), err };
  };

  const answerOf = async (tool: string, args: Args): Promise<string> => {
    const name = tool.split('__').at(-1)!;
    if (tool.startsWith(trackerTool(''))) return trackerAnswer();
    if (!tool.startsWith(gitTool(''))) return forgeAnswer(forge, name, args);
    const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
    const text = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
    if (result.isError) throw new ForgeRefusal(text);
    if (name === 'push_branch') forge.heads.set(`factory/${String(args.issue).toLowerCase()}`, String(args.commit));
    return text;
  };

  /** Runs the tool and tells the board, as after an allowed call. */
  const run = async (tool_name: string, tool_input: Args): Promise<string> => {
    let text: string;
    try {
      text = await answerOf(tool_name, tool_input);
    } catch (e) {
      if (!(e instanceof ForgeRefusal)) throw e;
      await hook('post-tool-use', { hook_event_name: 'PostToolUseFailure', tool_name, tool_input, error: e.message });
      return `failed: ${e.message}`;
    }
    await hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name, tool_input, tool_response: [{ type: 'text', text }] });
    return text;
  };

  /** The agent calls the tool, and the person accepts a question. */
  const call = async (tool: string, args: Args): Promise<Verdict & { text: string }> => {
    const verdict = await ask(tool, args);
    return { ...verdict, text: verdict.decision === 'deny' ? '' : await run(tool, verdict.input ?? args) };
  };

  const say = async (prompt: string): Promise<void> => {
    const message = `message-${Math.random().toString(36).slice(2)}`;
    await hook('pre-tool-use', { hook_event_name: 'UserPromptSubmit', prompt, prompt_id: message });
    chat.arrive(prompt, message);
  };

  const item = async (): Promise<Item> => (await store.readItem<Item>(ITEM))!;

  let agents = 0;
  /** The inspector approves the batch and the board records it. */
  const batch = async (station: string, lote: string): Promise<BatchResult> => {
    const agent_id = `inspector-${++agents}`;
    const agent_type = `factory-inspector-${station}`;
    await hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: 'mcp__factory-board__verdict', tool_input: { code: 'APPROVED', reasons: [] }, agent_id, agent_type });
    await hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { subagent_type: agent_type, prompt: `<<<LOTE\n${lote}\nLOTE>>>` }, tool_response: { status: 'completed', agentId: agent_id } });
    const input = { station, issue: KEY, lote };
    const allowed = await ask('mcp__factory-board__record_batch', input);
    assert.equal(allowed.decision, 'allow', allowed.reason);
    const { manifest } = await readBoardConfig(root);
    const result = await recordBatch(store, manifest, { ...input, at: new Date().toISOString() }, { diff: gitDiff(root, env), contains: gitContains(root, env) });
    await hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: 'mcp__factory-board__record_batch', tool_input: input, tool_response: [{ type: 'text', text: BATCH_RECORDED }] });
    return result;
  };

  const read = (method: string): Promise<Verdict & { text: string }> => {
    const [owner, repo] = REPO.split('/');
    return call(forgeTool('pull_request_read'), { method, owner, repo, pullNumber: forge.pull.number, ...(method.startsWith('get_review') ? { perPage: 100 } : {}) });
  };

  /** The branch with a commit that adds two lines to src/login.ts, or the given files. */
  const committed = async (changes: Record<string, string> = { 'src/login.ts': 'const a = 1;\nconst b = 2;\nconst c = 3;\n' }): Promise<string> => {
    await call(gitTool('start_branch'), { issue: KEY });
    await writeTree(root, changes);
    const { text, decision, reason } = await call(gitTool('commit'), { issue: KEY, station: 'implement', message: 'feat: a change', paths: Object.keys(changes) });
    assert.equal(decision, 'allow', reason);
    return (JSON.parse(text) as { commit: string }).commit;
  };

  /** `implement` delivers its pull request, and the board reads it. */
  const delivered = async (): Promise<string> => {
    await say(`/factory-implement ${KEY}`);
    const commit = await committed();
    await call(gitTool('push_branch'), { issue: KEY, commit });
    const { calls } = await batch('implement', openLote(commit));
    const opened = await call(calls[0]!.tool, calls[0]!.args);
    assert.equal(opened.decision, 'ask', opened.reason);
    await read('get');
    return commit;
  };

  return {
    root, env, git, forge, store, chat, editManifest, hook, ask, run, call, say, item, batch, read, committed, delivered,
    state: () => JSON.parse(readFileSync(join(root, '.claude/factory/state', `${session}.json`), 'utf8')) as Record<string, unknown>,
    session: () => session,
    /** The same board and files, in another conversation. */
    newSession: (id: string) => (session = id),
  };
}

export type ForgeSession = Awaited<ReturnType<typeof forgeSession>>;
export type { Conversation };

export const openLote = (commit: string): string =>
  `<write op="open_pull_request" issue="${KEY}" commit="${commit}"><field name="summary">Accept a pasted email</field><field name="description"><p>Trims the email.</p></field></write>`;

export const reviewLote = (commit: string): string =>
  `<write op="submit_review" issue="${KEY}" commit="${commit}"><field name="comment"><p>Not yet.</p><p>route: rework</p></field>` +
  `<finding id="f1" severity="high" path="src/login.ts" line="2"><field name="summary">First</field><field name="comment"><p>The first problem.</p></field></finding>` +
  `<finding id="f2" severity="low" path="src/login.ts" line="3"><field name="summary">Second</field><field name="comment"><p>The second problem.</p></field></finding></write>`;
