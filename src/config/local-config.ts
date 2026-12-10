import { type Locale, t } from '../i18n/index.js';
import { Reader, readLocale, rejectSecrets } from './check.js';
import type { Diagnostics } from './diagnostics.js';
import { FileFormatError, parseYamlText } from './files.js';

export const LOCAL_FILE = 'factory/local.yaml';

/** `factory/local.yaml`: fora do git, um por computador. */
export interface LocalConfig {
  person?: string;
  /** Idioma desta pessoa, sobre o da fábrica. */
  locale?: Locale;
  role?: 'reader';
  limits?: { enforce?: boolean };
}

/** Arquivo ausente vale como configuração vazia: ele é opcional. */
export function parseLocalConfig(text: string | undefined, diag: Diagnostics): LocalConfig {
  const raw = text === undefined ? undefined : readRoot(text, diag);
  if (raw === null || raw === undefined) return {};
  const r = new Reader(diag, LOCAL_FILE);
  const root = r.record(raw, '');
  if (!root) return {};
  r.onlyKeys(root, '', ['person', 'locale', 'role', 'limits']);
  rejectSecrets(diag, LOCAL_FILE, root);
  const person = r.string(root.person, 'person', false);
  const locale = root.locale === undefined ? undefined : readLocale(r, root.locale);
  const role = readRole(r, root.role);
  const limits = readLimits(r, root.limits);
  return { ...(person ? { person } : {}), ...(locale ? { locale } : {}), ...(role ? { role } : {}), ...(limits ? { limits } : {}) };
}

/** O YAML do arquivo; com erro de sintaxe, registra e devolve `undefined` (vale como vazio). */
function readRoot(text: string, diag: Diagnostics): unknown {
  try {
    return parseYamlText(text, LOCAL_FILE);
  } catch (e) {
    if (!(e instanceof FileFormatError)) throw e;
    diag.error(LOCAL_FILE, '', 'syntax-error', e.message);
    return undefined;
  }
}

function readRole(r: Reader, value: unknown): LocalConfig['role'] {
  if (value === undefined || value === 'reader') return value;
  r.diag.error(LOCAL_FILE, 'role', 'invalid-value', t('config.local.roleInvalid'));
  return undefined;
}

function readLimits(r: Reader, value: unknown): LocalConfig['limits'] {
  const limits = r.record(value, 'limits', false);
  if (!limits) return undefined;
  r.onlyKeys(limits, 'limits', ['enforce']);
  const enforce = r.boolean(limits.enforce, 'limits.enforce', false);
  return enforce === undefined ? {} : { enforce };
}
