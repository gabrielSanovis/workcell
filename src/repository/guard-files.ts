import { getHooksProvider } from '../provider/hooks-registry.js';

/**
 * The files that hold the factory's guards: `factory-repo` neither commits nor pushes them (spec 009,
 * contracts/guards.md#guard-files). git's own folder needs no pattern: git refuses a path in it.
 */

/** The engine's own: the plant and what `apply` writes. */
const ENGINE_FILES = ['factory/**', '.claude/factory/**'];

const escape = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** `**` crosses folders and `*` does not. */
const source = (pattern: string): string =>
  pattern
    .split('**')
    .map((part) => part.split('*').map(escape).join('[^/]*'))
    .join('.*');

/** Whether a git path is one of the patterns (`ci`, `pipelines`, `impact`): the case counts, as in git. */
export function pathMatcher(patterns: readonly string[]): (path: string) => boolean {
  const found = new RegExp(`^(?:${patterns.map(source).join('|')})$`, 's');
  return (path) => patterns.length > 0 && found.test(path);
}

/** A git path that is itself one of the folders of a pattern is a link or a submodule in its place. */
function folders(pattern: string): string[] {
  const parts = pattern.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Windows drops the dots and spaces at the end of a name: `.claude./settings.json` opens the same file. */
const asWindows = (path: string): string => path.split('/').map((part) => part.replace(/[. ]+$/, '') || part).join('/');

/** `prefix` is the project's folder inside the repository, ending in `/`, or ''. */
export function guardMatcher(prefix = '', platform: NodeJS.Platform = process.platform): (path: string) => boolean {
  const patterns = [...getHooksProvider().guardFiles, ...ENGINE_FILES];
  const all = [...new Set([...patterns, ...patterns.flatMap(folders)])].map((p) => escape(prefix) + source(p));
  const sameCase = platform === 'win32' || platform === 'darwin';
  const guard = new RegExp(`^(?:${all.join('|')})$`, sameCase ? 'is' : 's');
  return (path) => guard.test(platform === 'win32' ? asWindows(path) : path);
}
