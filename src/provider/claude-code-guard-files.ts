/**
 * The files of the project that hold Claude Code's guards (spec 009, contracts/guards.md): who can change them
 * can turn the factory's hooks off. In its own module so that the run-time bundles do not bring the generator.
 */
export const GUARD_FILES: readonly string[] = ['.claude/settings.json', '.claude/settings.local.json', '.claude/agents/**', '.claude/skills/factory*/**', '.mcp.json'];
