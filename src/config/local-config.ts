import { Reader, rejectSecrets } from './check.js';
import type { Diagnostics } from './diagnostics.js';
import { FileFormatError, parseYamlText } from './files.js';

export const LOCAL_FILE = 'factory/local.yaml';

/** `factory/local.yaml`: fora do git, um por computador. */
export interface LocalConfig {
  person?: string;
  role?: 'reader';
  limits?: { enforce?: boolean };
}

/** Arquivo ausente vale como configuração vazia: ele é opcional. */
export function parseLocalConfig(text: string | undefined, diag: Diagnostics): LocalConfig {
  if (text === undefined) return {};
  let raw: unknown;
  try {
    raw = parseYamlText(text, LOCAL_FILE);
  } catch (e) {
    if (!(e instanceof FileFormatError)) throw e;
    diag.error(LOCAL_FILE, '', 'syntax-error', e.message);
    return {};
  }
  if (raw === null || raw === undefined) return {};
  const r = new Reader(diag, LOCAL_FILE);
  const root = r.record(raw, '');
  if (!root) return {};
  r.onlyKeys(root, '', ['person', 'role', 'limits']);
  rejectSecrets(diag, LOCAL_FILE, root);
  const person = r.string(root.person, 'person', false);
  const role = readRole(r, root.role);
  const limits = readLimits(r, root.limits);
  return { ...(person ? { person } : {}), ...(role ? { role } : {}), ...(limits ? { limits } : {}) };
}

function readRole(r: Reader, value: unknown): LocalConfig['role'] {
  if (value === undefined || value === 'reader') return value;
  r.diag.error(LOCAL_FILE, 'role', 'invalid-value', 'o único papel aceito é reader');
  return undefined;
}

function readLimits(r: Reader, value: unknown): LocalConfig['limits'] {
  const limits = r.record(value, 'limits', false);
  if (!limits) return undefined;
  r.onlyKeys(limits, 'limits', ['enforce']);
  const enforce = r.boolean(limits.enforce, 'limits.enforce', false);
  return enforce === undefined ? {} : { enforce };
}
