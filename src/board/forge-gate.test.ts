import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerAppTool, RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from '@modelcontextprotocol/ext-apps/server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Diagnostics } from '../config/diagnostics.js';
import { loadFactory } from '../factory.js';
import { setLocale } from '../i18n/locale.js';
import { PROJECT_CONFIG_V4, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { forgeManifest, githubForge } from '../testing/forge-plant.js';
import { VERSION } from '../version.js';
import { BoardConfigError, MANIFEST_FILE, readBoardConfig } from './config.js';
import type { Item } from './items.js';
import { BOARD_UI_URI, createBoardServer, UI_META, UI_MIME_TYPE } from './server.js';
import { checksLabel, pullRequestLabel } from './ui/model.js';
import { toCard } from './view.js';

setLocale('en');

/** No plant can use a forge yet (spec 009): only a test opens the board of one. */

async function plant(t: Parameters<typeof tempDir>[0]): Promise<string> {
  const root = await tempDir(t);
  const { forges, ...manifest } = forgeManifest(githubForge());
  assert.ok(forges, 'the file does not have the adapter');
  await writeTree(root, { [MANIFEST_FILE]: JSON.stringify(manifest) });
  return root;
}

test('validate still refuses a target of a forge', async (t) => {
  const root = await tempDir(t);
  const config = PROJECT_CONFIG_V4.replace(/^targets:\n/m, 'targets:\n  code:\n    type: github-forge\n    mcpServer: github\n    mcpUrl: https://api.githubcopilot.com/mcp/\n    repository: example-org/app\n    base: main\n    keyEnv: GITHUB_MCP_TOKEN\n    approval: ask\n');
  assert.match(config, /github-forge/);
  await writeTree(root, projectFixture(config));
  const diag = new Diagnostics();
  await loadFactory(root, { motorVersion: VERSION }, diag);
  assert.equal(diag.errors.length > 0, true);
  assert.match(diag.toText(), /targets\.code/);
});

test('the board of a plant with a forge does not open, and only the option of the loader changes that', async (t) => {
  const root = await plant(t);
  await assert.rejects(readBoardConfig(root), BoardConfigError);
  const { manifest } = await readBoardConfig(root, { forge: true });
  assert.deepEqual(Object.keys(manifest.forges!), ['github-forge']);
});

test('the server refuses it too, and with the option it records and shows', async (t) => {
  const root = await plant(t);
  const data = await tempDir(t);
  const env = { ...process.env, LOCALAPPDATA: data, XDG_DATA_HOME: data };
  const open = async (forge: boolean): Promise<CallToolResult> => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([createBoardServer({ root, env, html: '<!doctype html>', ...(forge ? { forge } : {}) }).connect(serverSide), client.connect(clientSide)]);
    t.after(() => client.close());
    return (await client.callTool({ name: 'pending', arguments: {} })) as CallToolResult;
  };
  assert.equal((await open(false)).isError, true);
  assert.notEqual((await open(true)).isError, true);
});

test('the screen is declared as the MCP Apps library declares it', () => {
  let meta: Record<string, unknown> | undefined;
  const server = { registerTool: (_name: string, config: { _meta?: Record<string, unknown> }) => (meta = config._meta) };
  registerAppTool(server as unknown as Parameters<typeof registerAppTool>[0], 'x', { _meta: { ui: { resourceUri: BOARD_UI_URI } } }, () => ({ content: [] }));
  assert.deepEqual(UI_META, meta);
  assert.deepEqual([UI_MIME_TYPE, UI_META[RESOURCE_URI_META_KEY as 'ui/resourceUri']], [RESOURCE_MIME_TYPE, BOARD_UI_URI]);
});

test('the card says the state of the pull request and the commit of the checks', () => {
  const pr = { number: 57, url: 'https://github.com/example-org/app/pull/57', state: 'open', draft: true, headSha: 'a'.repeat(40), title: 'T', body: 'B', readAt: 'then' } as const;
  const code = { target: 'code', branch: 'factory/demo-1', base: 'main', baseCommit: 'b'.repeat(40), commits: [], deliveries: [], reviews: [], threads: [], pullRequest: pr };
  const item: Item = { id: 'jira-DEMO-1', keys: {}, writes: [], code: { ...code, checks: { sha: 'a'.repeat(40), state: 'passing', failing: [], readAt: 'then' } } };
  const card = toCard(item).code!;
  assert.deepEqual([pullRequestLabel(card.pullRequest!), checksLabel(card.checks!)], ['#57 draft', 'checks passing · aaaaaaa']);
  assert.equal(pullRequestLabel({ ...card.pullRequest!, state: 'merged' }), '#57 merged');
  assert.equal(checksLabel({ state: 'pending', failing: [] }), 'checks running');
  // An item without a branch has nothing of this in its card.
  assert.equal('code' in toCard({ id: 'x', keys: {}, writes: [] }), false);
});
