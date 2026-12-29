import type { EngineOperation } from '../preset/model.js';
import type { WriteTool } from '../tracker/adapter.js';

/** The engine's server for git and its bundle, by the names the plant, the generators and the hooks use. */
export const REPO_SERVER = 'factory-repo';
export const REPO_BUNDLE = '.claude/factory/repo.mjs';

/** What each git operation takes: the rules are the engine's, no adapter can name them, and the hook reads them from the manifest. */
export const GIT_WRITES: Readonly<Record<EngineOperation, WriteTool>> = {
  start_branch: { tool: 'start_branch', class: 'local', args: { issue: 'stationItem' } },
  commit: { tool: 'commit', class: 'local', args: { issue: 'stationItem', station: 'activeStation', message: 'free', paths: 'free' } },
  push_branch: { tool: 'push_branch', class: 'local', args: { issue: 'stationItem', commit: 'itemCommit' } },
};
/** The reads of the server: they pass in every station, and the inspectors have them. */
export const BRANCH_STATUS = 'branch_status';
export const BRANCH_DIFF = 'branch_diff';
export const MERGE_CHECK = 'merge_check';
export const GIT_READS: readonly string[] = [BRANCH_STATUS, BRANCH_DIFF, MERGE_CHECK];
