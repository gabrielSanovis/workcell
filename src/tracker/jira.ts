import type { TrackerAdapter } from './adapter.js';
import { builtinAdapter } from './builtin.js';

/** Jira through mcp-atlassian: a built-in declarative adapter (spec 008), `adapters/jira/adapter.yaml`. */
export const jira: TrackerAdapter = builtinAdapter('jira');
