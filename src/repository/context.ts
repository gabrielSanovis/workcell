import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ManifestForgeTarget } from '../board/code.js';
import { MANIFEST_FILE, parseBoardConfig } from '../board/config.js';
import type { Item } from '../board/items.js';
import type { ManifestStation } from '../board/manifest.js';
import { boardDir, BoardStore } from '../board/store.js';
import { RepoError } from './error.js';
import { createGit, type Git } from './git.js';
import { guardMatcher } from './guard-files.js';

/** What a call works with: the plant's forge target, the item the board has, and git in the repository's root. */
export interface RepoContext {
  git: Git;
  target: ManifestForgeTarget;
  stations: Record<string, ManifestStation>;
  item: Item;
  /** The key of the item in the tracker. */
  key: string;
  branch: string;
  isGuardFile: (path: string) => boolean;
  /** The project's folder in the repository, ending in `/`, or ''. */
  prefix: string;
}

/** git in the root of the repository, which the project may be a folder of: git gives its paths from there. */
export async function openRepository(root: string, env: NodeJS.ProcessEnv, keyVariables: readonly string[]): Promise<{ git: Git; prefix: string }> {
  const [top = root, prefix = ''] = (await createGit(root, env, keyVariables).run(['rev-parse', '--show-toplevel', '--show-prefix'])).split(/\r?\n/);
  return { git: createGit(top, env, keyVariables), prefix };
}

const TEXTS = ['gitServer', 'repository', 'base', 'branch'] as const;
const LISTS = ['remotes', 'keyVariables'] as const;

export function isForgeTarget(value: unknown): value is ManifestForgeTarget {
  const target = value as Partial<ManifestForgeTarget> | null;
  if (target?.kind !== 'forge') return false;
  const isText = (v: unknown): boolean => typeof v === 'string' && v !== '';
  return TEXTS.every((name) => isText(target[name])) && LISTS.every((name) => Array.isArray(target[name]) && target[name].every(isText));
}

/** `SHOP-12` → `factory/shop-12` (contracts/configuration.md). */
export const branchName = (template: string, key: string): string => template.replace('{key}', () => key.toLowerCase().replace(/[^a-z0-9-]/g, '-'));

/** The item of a key in the plant's tracker, the only target that is not the forge. */
async function findItem(store: BoardStore, trackers: string[], issue: string): Promise<{ item: Item; key: string }> {
  const keys = await store.readKeys();
  for (const tracker of trackers) {
    const id = keys[`${tracker}:${issue}`];
    const item = id === undefined ? undefined : await store.readItem<Item>(id);
    if (item?.keys[tracker] === issue) return { item, key: issue };
  }
  throw new RepoError('repo.noKey', { issue });
}

/** The branch the board has for the item, or the one of the template; never the base, nor another item's. */
async function itemBranch(store: BoardStore, git: Git, target: ManifestForgeTarget, item: Item, key: string): Promise<string> {
  const branch = item.code?.branch ?? branchName(target.branch, key);
  const same = (other: string | undefined): boolean => other?.toLowerCase() === branch.toLowerCase();
  if (same(target.base) || (await git.try(['check-ref-format', `refs/heads/${branch}`])).code !== 0) throw new RepoError('repo.badBranch', { branch });
  const other = (await store.listItems<Item>()).find((i) => i.id !== item.id && same(i.code?.branch));
  if (other) throw new RepoError('repo.branchTaken', { branch, item: other.id });
  return branch;
}

export async function repoContext(root: string, env: NodeJS.ProcessEnv, issue: string): Promise<RepoContext> {
  const config = parseBoardConfig(await readFile(join(root, MANIFEST_FILE), 'utf8').catch(() => '{}'));
  const targets = Object.entries<unknown>(config.manifest.targets);
  const target = targets.map(([, t]) => t).find(isForgeTarget);
  if (!target) throw new RepoError('repo.notConfigured', { file: MANIFEST_FILE });
  const trackers = targets.filter(([, t]) => (t as { kind?: string }).kind !== 'forge').map(([name]) => name);
  const store = await BoardStore.open(boardDir(config.factory, env), config.factory, { format: config.manifest.board.format });
  const { item, key } = await findItem(store, trackers, issue);
  const { git, prefix } = await openRepository(root, env, target.keyVariables);
  return { git, target, stations: config.manifest.stations, item, key, branch: await itemBranch(store, git, target, item, key), isGuardFile: guardMatcher(prefix), prefix };
}
