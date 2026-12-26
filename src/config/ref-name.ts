/**
 * The names of branches the plant gives (spec 009, contracts/configuration.md), checked with no git at hand:
 * `validate` does not look at the clone. The rules are the ones of `git check-ref-format`, and `factory-repo`
 * still asks git before it creates a branch.
 */

const KEY = '{key}';
/** What a key becomes in a branch (src/repository/context.ts, `branchName`). */
const KEY_TEXT = '[a-z0-9-]+';

const FORBIDDEN = /[\u0000-\u0020\u007f~^:?*[\\]|\.\.|@\{|\/\/|^[/-]|[/.]$|^@$/;

export function isBranchName(name: string): boolean {
  if (name === '' || FORBIDDEN.test(name) || name.toUpperCase() === 'HEAD') return false;
  return name.split('/').every((part) => !part.startsWith('.') && !part.toLowerCase().endsWith('.lock'));
}

/** A fixed prefix that ends in `/`, then text with exactly one `{key}`, valid as a branch. */
export function isBranchTemplate(template: string): boolean {
  const [before, after, ...more] = template.split(KEY);
  if (after === undefined || more.length > 0 || !before!.includes('/')) return false;
  return isBranchName(template.replace(KEY, 'a'));
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether the branch of some key could be the base, or be on its way: git keeps `a` and `a/b` in one place and
 * refuses to have both. Case is ignored, as a file system may do.
 */
export function branchCanBe(template: string, base: string): boolean {
  const parts = base.split('/');
  return template
    .split('/')
    .slice(0, parts.length)
    .every((part, i) => new RegExp(`^${part.split(KEY).map(escaped).join(KEY_TEXT)}$`, 'i').test(parts[i]!));
}
