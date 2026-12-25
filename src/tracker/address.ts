/**
 * The `owner/name` a git address gives by the forge's `remotes` patterns. The whole address must match: a
 * pattern found in the middle of another address says nothing.
 */
export function repositoryOfAddress(remotes: readonly string[], address: string): string | undefined {
  for (const source of remotes) {
    const found = new RegExp(`^(?:${source})$`).exec(address)?.[1];
    if (found) return found;
  }
  return undefined;
}
