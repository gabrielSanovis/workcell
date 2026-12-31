import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { ItemCode, ManifestForgeTarget } from '../board/code.js';
import { MANIFEST_FILE } from '../board/config.js';
import type { Item } from '../board/items.js';
import { BOARD_FORMAT, boardDir, BoardStore } from '../board/store.js';
import { type RepoMessageKey, tRepo } from '../i18n/repository.js';
import { createRepoServer } from '../repository/server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { tempDir, writeTree } from './fixtures.js';

/** A project with a real git repository, and a bare one in a folder as its remote (spec 009, SC-004). */

export const KEY = 'SHOP-12';
export const BRANCH = 'factory/shop-12';
export const KEY_VALUE = 'key-value-of-the-forge-0001';

type Test = Parameters<typeof tempDir>[0];

const TARGET: ManifestForgeTarget = {
  kind: 'forge',
  type: 'acme-forge',
  displayName: 'Acme Forge',
  mcpServer: 'acme-forge',
  gitServer: 'factory-repo',
  repository: 'acme/shop',
  base: 'main',
  keyVariables: ['FORGE_MCP_TOKEN', 'TRACKER_MCP_KEY'],
  branch: 'factory/{key}',
  remotes: ['.*/(acme/[a-z]+)\\.git', 'https://(?:[^@/]+@)?forge\\.example/(.+)\\.git'],
  pipelines: [],
  ci: [],
  readToolPattern: '^$',
  ops: {},
  writeTools: {},
  stampFormat: '[{stamp}]',
};

const station = (tools: string[]) => ({ machine: 'implement', version: '1.0.0', model: 'opus', effort: 'high', produces: 'change', tools, inspector: 'i', maxReturns: 2 });

export async function repositoryProject(t: Test, { target = {}, folder = '' }: { target?: Partial<ManifestForgeTarget>; folder?: string } = {}) {
  // With `/`, as git answers it.
  const base = (await tempDir(t)).replaceAll('\\', '/');
  const [data, remote, top] = [`${base}/data`, `${base}/acme/shop.git`, `${base}/work`];
  const root = folder === '' ? top : `${top}/${folder}`;
  mkdirSync(data, { recursive: true });
  const globalConfig = `${base}/gitconfig`;
  writeFileSync(globalConfig, '[user]\n\tname = Ana\n\temail = ana@example.invalid\n[init]\n\tdefaultBranch = main\n');
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    LOCALAPPDATA: data,
    XDG_DATA_HOME: data,
    FORGE_MCP_TOKEN: KEY_VALUE,
  };
  /** git as a person in a shell. */
  const git = (args: string[], cwd = top): string => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  git(['init', '--quiet', '--bare', remote], base);
  git(['init', '--quiet', top], base);
  const manifest = {
    manifestVersion: 2,
    factory: 'shop',
    locale: 'en',
    board: { server: 'factory-board', dir: 'shop', bundle: '', format: BOARD_FORMAT, columns: [] },
    targets: { jira: { type: 'jira', displayName: 'Jira' }, code: { ...TARGET, ...target } },
    stations: { implement: station(['mcp__factory-repo__commit']), review: { ...station([]), produces: 'review-report' } },
  };
  await writeTree(root, { [MANIFEST_FILE]: JSON.stringify(manifest), 'src/a.ts': 'a\n', 'src/b.ts': 'b\n', 'factory/factory.yaml': 'name: shop\n' });
  git(['add', '-A']);
  git(['commit', '--quiet', '-m', 'first']);
  git(['remote', 'add', 'origin', remote]);
  git(['push', '--quiet', 'origin', 'main']);
  const first = git(['rev-parse', 'HEAD']);

  const store = await BoardStore.open(boardDir('shop', env), 'shop');
  const addItem = async (key: string, code?: Partial<ItemCode>): Promise<void> => {
    await store.updateItem<Item>(`jira-${key}`, () => ({ id: `jira-${key}`, keys: { jira: key }, writes: [], ...(code ? { code: code as ItemCode } : {}) }));
    await store.addKeys({ [`jira:${key}`]: `jira-${key}` });
  };
  await addItem(KEY);

  const server = createRepoServer({ root, env });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const answers: string[] = [];
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> => {
    const result = (await client.callTool({ name, arguments: { issue: KEY, ...args } })) as CallToolResult;
    const text = result.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
    answers.push(text);
    return { text, isError: result.isError === true };
  };
  const ok = async <T = Record<string, unknown>>(name: string, args?: Record<string, unknown>): Promise<T> => {
    const { text, isError } = await call(name, args);
    assert.equal(isError, false, text);
    return JSON.parse(text) as T;
  };
  const remoteRefs = (): Record<string, string> => Object.fromEntries(git(['for-each-ref', '--format=%(refname) %(objectname)'], remote).split('\n').map((line) => line.split(' ') as [string, string]));

  /** The branch and base the remote may have: nothing else, and the base where it was unless the test moved it. */
  let baseCommit = first;
  t.after(async () => {
    await client.close();
  });
  const checkRemote = (): void => {
    const refs = remoteRefs();
    assert.equal(refs['refs/heads/main'], baseCommit, 'the base moved');
    assert.deepEqual(Object.keys(refs).filter((ref) => ref !== 'refs/heads/main' && ref !== `refs/heads/${BRANCH}`), [], 'another ref on the remote');
    for (const text of answers) assert.ok(!text.includes(KEY_VALUE), 'the value of a key in an answer');
  };

  return {
    top, root, remote, env, git, store, first, call, ok, remoteRefs, checkRemote, globalConfig,
    write: (files: Record<string, string>) => writeTree(top, files),
    addItem,
    /** As the hook does after the call (part 7). */
    record: async (...shas: string[]): Promise<void> => {
      await store.updateItem<Item>(`jira-${KEY}`, (item) => {
        const code = item!.code ?? ({ target: 'code', branch: BRANCH, base: 'main', baseCommit: first, commits: [], deliveries: [], reviews: [], threads: [] } satisfies ItemCode);
        return { ...item!, code: { ...code, commits: [...code.commits, ...shas.map((sha) => ({ sha, at: '', station: 'implement', session: 's', subject: '' }))] } };
      });
    },
    /** A commit of another person, straight in the remote. */
    elsewhere: async (branch: string, files: Record<string, string>, message = 'by hand'): Promise<string> => {
      const clone = await tempDir(t);
      git(['clone', '--quiet', remote, join(clone, 'c')], base);
      const at = join(clone, 'c');
      git(['checkout', '--quiet', branch], at);
      await writeTree(at, files);
      git(['add', '-A'], at);
      git(['commit', '--quiet', '-m', message], at);
      git(['push', '--quiet', 'origin', branch], at);
      const sha = git(['rev-parse', 'HEAD'], at);
      if (branch === 'main') baseCommit = sha;
      return sha;
    },
  };
}

export type RepositoryProject = Awaited<ReturnType<typeof repositoryProject>>;

export type Options = Parameters<typeof repositoryProject>[1];

export const scenario = (name: string, run: (p: RepositoryProject, t: Test) => Promise<void>, options?: Options): void => {
  test(name, async (t) => {
    const p = await repositoryProject(t, options);
    await run(p, t);
    p.checkRemote();
  });
};

/** The fixed part of a message, before its first parameter, says which refusal it is. */
export async function refused(p: RepositoryProject, key: RepoMessageKey, name: string, args?: Record<string, unknown>): Promise<string> {
  const { text, isError } = await p.call(name, args);
  assert.equal(isError, true, text);
  const pattern = tRepo(key).split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^]*');
  assert.match(text, new RegExp(`^${pattern}$`), key);
  return text;
}

export interface Made {
  commit: string;
  added: string[];
  suspects: { file: string; line: number }[];
}
export const commitArgs = (paths: string[], message = 'fix: a thing'): Record<string, unknown> => ({ station: 'implement', message, paths });
export const push = (commit: string): Record<string, unknown> => ({ commit });

/** The branch started, with one commit made and on the board's record. */
export async function oneCommit(p: RepositoryProject): Promise<string> {
  await p.ok('start_branch');
  await p.write({ 'src/a.ts': 'changed\n' });
  const { commit } = await p.ok<Made>('commit', commitArgs(['src/a.ts']));
  await p.record(commit);
  return commit;
}

export const hook = (p: RepositoryProject, name: string, script: string): void => {
  const file = join(p.top, '.git/hooks', name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
};

export const TOKEN = ['ghp', 'a1B2c3D4e5F6a7B8c9D0'].join('_');
/** The first line of a private key. */
export const HEADER = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
