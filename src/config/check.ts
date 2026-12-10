import { DEFAULT_LOCALE, isLocale, type Locale, LOCALES, t } from '../i18n/index.js';
import type { Diagnostics } from './diagnostics.js';
import { FileFormatError, parseFrontmatter } from './files.js';

/** Leitura tipada de um objeto vindo de YAML, que registra o erro e segue em vez de lançar. */
export class Reader {
  constructor(
    readonly diag: Diagnostics,
    readonly file: string,
  ) {}

  record(value: unknown, field: string, required = true): Record<string, unknown> | undefined {
    if (value === undefined || value === null) {
      if (required) this.missing(field);
      return undefined;
    }
    if (!isRecord(value)) {
      this.diag.error(this.file, field, 'tipo-invalido', t('check.map'));
      return undefined;
    }
    return value;
  }

  string(value: unknown, field: string, required = true): string | undefined {
    if (value === undefined || value === null) {
      if (required) this.missing(field);
      return undefined;
    }
    if (typeof value !== 'string' || value.trim() === '') {
      this.diag.error(this.file, field, 'tipo-invalido', t('check.text'));
      return undefined;
    }
    return value;
  }

  stringList(value: unknown, field: string, required = true): string[] | undefined {
    if (value === undefined || value === null) {
      if (required) this.missing(field);
      return undefined;
    }
    if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && v.trim() !== '')) {
      this.diag.error(this.file, field, 'tipo-invalido', t('check.textList'));
      return undefined;
    }
    return value as string[];
  }

  positive(value: unknown, field: string, required = true): number | undefined {
    if (value === undefined || value === null) {
      if (required) this.missing(field);
      return undefined;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      this.diag.error(this.file, field, 'valor-invalido', t('check.positive'));
      return undefined;
    }
    return value;
  }

  boolean(value: unknown, field: string, required = true): boolean | undefined {
    if (value === undefined || value === null) {
      if (required) this.missing(field);
      return undefined;
    }
    if (typeof value !== 'boolean') {
      this.diag.error(this.file, field, 'tipo-invalido', t('check.boolean'));
      return undefined;
    }
    return value;
  }

  envName(value: unknown, field: string, required = true): string | undefined {
    const name = this.string(value, field, required);
    if (name !== undefined && !ENV_NAME.test(name)) {
      this.diag.error(
        this.file,
        field,
        'nome-de-variavel',
        t('check.envName'),
      );
      return undefined;
    }
    return name;
  }

  /** Campos que o arquivo não conhece viram erro; os desconhecidos com nome de invariante, erro próprio. */
  onlyKeys(value: Record<string, unknown>, prefix: string, allowed: readonly string[]): void {
    for (const key of Object.keys(value)) {
      if (allowed.includes(key)) continue;
      const field = prefix ? `${prefix}.${key}` : key;
      if (INVARIANT_KEYS.has(key.toLowerCase())) {
        this.diag.error(
          this.file,
          field,
          'invariante',
          t('check.invariant'),
        );
      } else {
        this.diag.error(this.file, field, 'campo-desconhecido', t('check.unknownField', { allowed: allowed.join(', ') }));
      }
    }
  }

  missing(field: string): void {
    this.diag.error(this.file, field, 'campo-obrigatorio', t('check.required'));
  }
}

/** Sem `locale`, o padrão; com um idioma que o motor não tem, erro (a fábrica não sai num idioma pela metade). */
export function readLocale(r: Reader, value: unknown): Locale | undefined {
  if (value === undefined) return DEFAULT_LOCALE;
  if (isLocale(value)) return value;
  const locales = LOCALES.join(', ');
  // Só um texto curto, sem cara de segredo, volta na mensagem: um token colado ali não vaza no terminal nem no --json.
  const shown = typeof value === 'string' && value.length <= SHOWN_LOCALE_MAX && !looksLikeSecret(value);
  r.diag.error(r.file, 'locale', 'locale-invalido', shown ? t('config.localeInvalid', { value: JSON.stringify(value), locales }) : t('config.localeInvalidHidden', { locales }));
  return undefined;
}

/** Tamanho máximo de um `locale` desconhecido que a mensagem repete (um idioma de verdade cabe com folga). */
const SHOWN_LOCALE_MAX = 20;

/** Todos os campos lidos vieram; usado no fim de cada leitor para decidir se devolve o objeto. */
export function allDefined(...values: unknown[]): boolean {
  return values.every((v) => v !== undefined);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Nomes que, se aparecerem na configuração, tentam mexer numa invariante do motor. */
const INVARIANT_KEYS = new Set([
  'approval',
  'aval',
  'ask',
  'stamp',
  'carimbo',
  'merge',
  'automerge',
  'permissions',
  'permissoes',
  'secrets',
  'segredos',
  'skipapproval',
]);

const SECRET_PREFIXES = [/^ghp_/, /^gho_/, /^github_pat_/, /^xox[abpr]-/, /^sk-/, /^AKIA[0-9A-Z]{12}/, /^eyJ[A-Za-z0-9_-]{10,}\./];
/** Os mesmos prefixos no meio de um texto (numa URL, depois de `token=` ou de `usuario:`), com o corpo do token depois. */
const EMBEDDED_SECRET = /(^|[^A-Za-z0-9])((ghp_|gho_|github_pat_|xox[abpr]-|sk-|ATATT)[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{12}|eyJ[A-Za-z0-9_-]{10,}\.)/;

/**
 * Valor com cara de chave ou token (FR-004). Nomes de variável, endereços, caminhos e versões não
 * contam: só textos longos sem espaço que misturam letras e números como um segredo gerado.
 */
export function looksLikeSecret(value: string): boolean {
  if (SECRET_PREFIXES.some((p) => p.test(value)) || EMBEDDED_SECRET.test(value)) return true;
  if (!isTokenShaped(value)) return false;
  if (/^[0-9a-f]{32,}$/i.test(value)) return true;
  const mixedCase = /[a-z]/.test(value) && /[A-Z]/.test(value);
  const digits = value.replace(/\D/g, '').length;
  return (mixedCase && digits >= 3) || (value.length >= 40 && digits >= 5);
}

/** Longo, sem espaço, só caracteres de token, com letra e número, e não é nome de variável nem endereço. */
function isTokenShaped(value: string): boolean {
  return [
    value.length >= 20,
    /^[A-Za-z0-9+=_.-]+$/.test(value),
    !/^[A-Z][A-Z0-9_]*$/.test(value),
    /\d/.test(value),
    /[A-Za-z]/.test(value),
  ].every(Boolean);
}

/** Recusa todo texto com cara de segredo em qualquer ponto da configuração. */
export function rejectSecrets(diag: Diagnostics, file: string, value: unknown, path = ''): void {
  if (typeof value === 'string') {
    if (looksLikeSecret(value)) {
      diag.error(
        file,
        path,
        'segredo',
        t('check.secret'),
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => rejectSecrets(diag, file, v, `${path}[${i}]`));
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) rejectSecrets(diag, file, v, path ? `${path}.${k}` : k);
  }
}

/** Cabeçalho (como mapa) e corpo de um Markdown; erro de sintaxe vira diagnóstico. */
export function readMarkdownHead(text: string, r: Reader): { head: Record<string, unknown>; body: string } | undefined {
  let parsed;
  try {
    parsed = parseFrontmatter(text, r.file);
  } catch (e) {
    if (!(e instanceof FileFormatError)) throw e;
    r.diag.error(r.file, '', 'sintaxe', e.message);
    return undefined;
  }
  const head = r.record(parsed.data, '');
  return head ? { head, body: parsed.body } : undefined;
}
