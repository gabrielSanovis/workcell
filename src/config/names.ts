import type { Locale } from '../i18n/locale.js';

/**
 * The names the factory generates that people see or automate on (issue #53, docs/glossary.md). From
 * `schemaVersion` 3 on they are in English; a project on 1 or 2 keeps the Portuguese ones until it runs
 * `workcell migrate` and `workcell apply`, so an engine update alone never renames anything.
 */

export interface GeneratedNames {
  /** Prefix of the inspector subagent of each station (`<prefix><station>`). */
  inspectorPrefix: string;
  /** Prefix of the first-time installer (`<prefix><factory>.ps1`). */
  installerPrefix: string;
  /** Storage format the generated board writes: 2 has the target statuses in English. */
  boardFormat: number;
}

const LEGACY: GeneratedNames = { inspectorPrefix: 'factory-inspetor-', installerPrefix: 'instalar-', boardFormat: 1 };
const CURRENT: GeneratedNames = { inspectorPrefix: 'factory-inspector-', installerPrefix: 'install-', boardFormat: 2 };

/** The first `schemaVersion` with the names in English. */
export const ENGLISH_NAMES_SCHEMA = 3;

export function generatedNames(schemaVersion: number): GeneratedNames {
  return schemaVersion >= ENGLISH_NAMES_SCHEMA ? CURRENT : LEGACY;
}

export const inspectorName = (schemaVersion: number, stationId: string): string => `${generatedNames(schemaVersion).inspectorPrefix}${stationId}`;

/**
 * The installer's default file name. From `schemaVersion` 3 on it is always `install-<factory>.ps1`;
 * before, it followed the factory's language (`instalar-` in pt-BR, `install-` in en).
 */
export function installerFile(schemaVersion: number, factory: string, locale: Locale): string {
  const prefix = schemaVersion < ENGLISH_NAMES_SCHEMA && locale === 'en' ? CURRENT.installerPrefix : generatedNames(schemaVersion).installerPrefix;
  return `${prefix}${factory}.ps1`;
}

/**
 * The path a generated file had before the English names, when it was renamed (only the inspectors
 * are files the plan owns); `undefined` when the name did not change. The plan uses it to show a
 * removal and a creation as one rename.
 */
export function legacyPath(path: string): string | undefined {
  const name = path.split('/').pop() ?? '';
  if (!name.startsWith(CURRENT.inspectorPrefix)) return undefined;
  return path.slice(0, path.length - name.length) + LEGACY.inspectorPrefix + name.slice(CURRENT.inspectorPrefix.length);
}
