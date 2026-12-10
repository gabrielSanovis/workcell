import { t } from '../i18n/index.js';
import { canonicalCode, legacyCode } from './codes.js';

export interface Diagnostic {
  file: string;
  field: string;
  code: string;
  message: string;
}

/** Formato do `--json`: só cresce; mudança incompatível sobe a versão (contracts/cli.md). */
export const FORMAT_VERSION = 1;

/** Código do erro que vira a saída 4: configuração de uma versão que este CLI não conhece (FR-028). */
export const UNKNOWN_SCHEMA = 'unknown-schema';

export class Diagnostics {
  readonly errors: Diagnostic[] = [];
  readonly warnings: Diagnostic[] = [];

  error(file: string, field: string, code: string, message: string): void {
    this.errors.push({ file, field, code: canonicalCode(code), message });
  }

  warn(file: string, field: string, code: string, message: string): void {
    this.warnings.push({ file, field, code: canonicalCode(code), message });
  }

  get ok(): boolean {
    return this.errors.length === 0;
  }

  has(code: string): boolean {
    return this.errors.some((d) => d.code === canonicalCode(code));
  }

  toJson(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { formatVersion: FORMAT_VERSION, ok: this.ok, errors: this.errors.map(toJson), warnings: this.warnings.map(toJson), ...extra };
  }

  toText(): string {
    return [...this.errors.map((d) => line(d, '')), ...this.warnings.map((d) => line(d, t('diag.warning')))].join('');
  }
}

/**
 * Um diagnóstico no `--json`. Na 0.41.x, o código antigo (em português) segue ao lado como `legacyCode`,
 * para quem automatiza ter uma versão para trocar (issue #53); sai na 0.42.0.
 */
export function toJson(d: Diagnostic): Diagnostic & { legacyCode?: string } {
  const legacy = legacyCode(d.code);
  return legacy ? { ...d, legacyCode: legacy } : d;
}

function line(d: Diagnostic, prefix: string): string {
  const where = [d.file, d.field].filter(Boolean).join(': ');
  const [first = '', ...rest] = d.message.split('\n');
  return `${prefix}${where ? `${where}: ` : ''}${first}\n${rest.map((l) => `  ${l}\n`).join('')}`;
}
