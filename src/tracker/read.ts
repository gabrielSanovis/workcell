/** Helpers the adapters share to read a tracker's JSON responses. */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first non-empty text found at one of the paths. */
export function pick(obj: Record<string, unknown>, ...paths: string[][]): string | undefined {
  for (const path of paths) {
    const value = path.reduce<unknown>((cur, p) => (isRecord(cur) ? cur[p] : undefined), obj);
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}
