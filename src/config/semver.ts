export type Version = readonly [number, number, number];

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(text: string): Version | undefined {
  const m = SEMVER.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

const COMPARATOR = /^(>=|<=|>|<|=)?(\S+)$/;

/** Faixa simples: comparadores separados por espaço, todos têm de valer (ex.: `>=0.1.0 <1.0.0`). */
export function isValidRange(range: string): boolean {
  const parts = range.trim().split(/\s+/);
  return parts.length > 0 && parts.every((p) => {
    const m = COMPARATOR.exec(p);
    return m !== null && parseVersion(m[2] ?? '') !== undefined;
  });
}

export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v || !isValidRange(range)) return false;
  return range
    .trim()
    .split(/\s+/)
    .every((p) => {
      const [, op = '=', target = ''] = COMPARATOR.exec(p) ?? [];
      const c = compareVersions(v, parseVersion(target) ?? [0, 0, 0]);
      if (op === '>=') return c >= 0;
      if (op === '<=') return c <= 0;
      if (op === '>') return c > 0;
      if (op === '<') return c < 0;
      return c === 0;
    });
}
