import assert from 'node:assert/strict';
import type { ItemCode, ItemPullRequest, ItemReview, ManifestForgeTarget } from '../board/code.js';
import type { Item, ItemWrite } from '../board/items.js';
import type { MergeCondition, MergeReport } from '../repository/merge-conditions.js';
import { commitArgs, KEY, type Made, type Options, type RepositoryProject } from './repository.js';

/** An item whose merge is ready, for the tests that take one condition away (spec 009, SC-009). */

export const T = { delivery: '2026-12-28T10:00:00.000Z', review: '2026-12-28T11:00:00.000Z', read: '2026-12-28T12:00:00.000Z' };
const IMPACT = { low: ['src/**', 'docs/**', '.ci/**', 'factory/**'], medium: ['src/api/**'], high: ['src/api/keys/**'] };
export const withImpact = (target: Partial<ManifestForgeTarget> = {}): Options => ({ target: { impact: IMPACT, ...target } });

export interface Changed {
  pr?: Partial<ItemPullRequest>;
  review?: Partial<ItemReview>;
  code?: Partial<ItemCode>;
}

/** A plant whose `qa` publishes a report in the pull request (#92). */
export const withReport: Options = { target: { impact: IMPACT, places: { change: 'comment' } } };

/** The item as the board has it when its merge is ready, but for what the test changes. */
export async function ready(p: RepositoryProject, commit: string, { pr, review, code }: Changed = {}): Promise<void> {
  const pullRequest: ItemPullRequest = { number: 57, url: 'https://forge.example/57', state: 'open', draft: false, base: 'main', headSha: commit, title: 'T', body: 'B', readAt: T.read, ...pr };
  const reviews = [{ id: 'r1', station: 'review', sha: commit, at: T.review, session: 'reviewer', origin: 'station', findings: [], ...review } as ItemReview];
  const current = (await p.store.readItem<{ id: string; code?: ItemCode }>(`jira-${KEY}`))!.code!;
  await p.addItem(KEY, {
    ...current, pullRequest, reviews,
    checks: { sha: commit, state: 'passing', failing: [], readAt: T.read } as unknown as ItemCode['checks'] & object,
    deliveries: [{ station: 'implement', session: 's', commit, at: T.delivery }] as unknown as ItemCode['deliveries'],
    ...code,
  });
}

/** The batch of the merge, recorded on the board at this instant and not sent yet. */
export async function recorded(p: RepositoryProject, commit: string, at: string): Promise<void> {
  const write = { at, station: 'merge', stamp: '', op: 'merge', html: {}, attrs: { commit }, targets: { code: { status: 'to-push', fields: {}, hashes: {} } } } as ItemWrite;
  await p.store.updateItem<Item>(`jira-${KEY}`, (item) => ({ ...item!, writes: [...item!.writes, write] }));
}

export const check = (p: RepositoryProject, commit: string): Promise<MergeReport> => p.ok<MergeReport>('merge_check', { commit });

/** The conditions that do not hold, with what each one found. */
export async function failing(p: RepositoryProject, commit: string, names = ['pullRequest', 'review', 'session', 'checks', 'impact', 'commits']): Promise<[MergeCondition['condition'], string][]> {
  const { ready: isReady, conditions } = await check(p, commit);
  assert.deepEqual(conditions.map((c) => c.condition), names);
  const failed = conditions.filter((c) => !c.holds);
  assert.equal(isReady, failed.length === 0);
  return failed.map((c) => [c.condition, c.found]);
}

export async function fails(p: RepositoryProject, commit: string, condition: MergeCondition['condition'], why: RegExp): Promise<void> {
  const failed = await failing(p, commit);
  assert.deepEqual(failed.map(([name]) => name), [condition], JSON.stringify(failed));
  assert.match(failed[0]![1], why);
}

/** Another commit of the item with the files. */
export async function changing(p: RepositoryProject, files: Record<string, string>): Promise<string> {
  await p.write(files);
  const { commit } = await p.ok<Made>('commit', commitArgs(Object.keys(files)));
  await p.record(commit);
  return commit;
}
