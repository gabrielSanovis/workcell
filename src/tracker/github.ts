import type { TrackerAdapter } from './adapter.js';
import { builtinAdapter } from './builtin.js';

export { issueNumber } from './declarative/template.js';

/** GitHub Issues through the GitHub MCP server: a built-in declarative adapter (spec 008), `adapters/github/adapter.yaml`. */
export const github: TrackerAdapter = builtinAdapter('github');
