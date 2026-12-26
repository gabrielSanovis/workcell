import { t } from '../i18n/index.js';
import type { Reader } from './check.js';

/** What the factory may merge, by path (docs/specs/009-repository-forge/contracts/merge.md#impact). */
export const IMPACT_LEVELS = ['low', 'medium', 'high'] as const;
export type ImpactLevels = Partial<Record<(typeof IMPACT_LEVELS)[number], string[]>>;

/**
 * Relative to the repository's root, with `/`: the paths come from git, which writes them so. A pattern
 * git never writes (`./x`, `x/`, `x//y`) would match nothing, and a `high` would count for nothing.
 */
function isPattern(value: unknown): value is string {
  if (typeof value !== 'string' || value !== value.trim() || value.includes('\\') || /^[A-Za-z]:/.test(value)) return false;
  return !value.split('/').some((part) => ['', '.', '..'].includes(part));
}

/** `**` alone, or only with other `*` and `/`: no path of the repository is left out. */
const matchesAll = (pattern: string): boolean => /^[*/]+$/.test(pattern) && pattern.includes('**');

function readLevel(r: Reader, value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    r.diag.error(r.file, field, 'invalid-type', t('check.textList'));
    return [];
  }
  value.forEach((pattern, i) => {
    if (!isPattern(pattern)) r.diag.error(r.file, `${field}[${i}]`, 'invalid-impact', t('config.forge.impactPattern'));
  });
  return value.filter(isPattern);
}

export function readImpact(r: Reader, value: unknown, field: string): ImpactLevels | undefined {
  const map = r.record(value, field, false);
  if (!map) return undefined;
  for (const key of Object.keys(map).filter((k) => !(IMPACT_LEVELS as readonly string[]).includes(k))) {
    r.diag.error(r.file, `${field}.${key}`, 'invalid-impact', t('config.forge.impactLevel', { levels: IMPACT_LEVELS.join(', ') }));
  }
  const levels: ImpactLevels = {};
  for (const level of IMPACT_LEVELS.filter((l) => map[l] !== undefined)) levels[level] = readLevel(r, map[level], `${field}.${level}`);
  if (levels.low?.some(matchesAll)) r.diag.warn(r.file, `${field}.low`, 'impact-all-low', t('config.forge.impactAllLow'));
  return levels;
}
