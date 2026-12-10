/**
 * O idioma do processo e a troca dos `{nome}`, sem catálogo nenhum: o board e o lote vão para o
 * bundle do board e para a tela no navegador, e lá não cabe o catálogo inteiro do CLI. Cada um usa só
 * a sua área por `translator`; o CLI usa `t` de `index.ts`. O idioma é um só por processo.
 */

export const LOCALES = ['en', 'pt-BR'] as const;
export type Locale = (typeof LOCALES)[number];
/** Idioma de uma fábrica que não declara `locale`: as novas saem em inglês. */
export const DEFAULT_LOCALE: Locale = 'en';

export type Params = Readonly<Record<string, string | number>>;

let current: Locale = DEFAULT_LOCALE;

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && (LOCALES as readonly string[]).includes(value);
}

/** O idioma das mensagens deste processo: o CLI escolhe pelo `locale` da fábrica antes do comando. */
export function setLocale(locale: Locale): void {
  current = locale;
}

export function getLocale(): Locale {
  return current;
}

export function format(template: string, params: Params): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** O `t` de uma área só do catálogo: a mensagem no idioma do processo, ou no pedido. */
export function translator<K extends string>(en: Readonly<Record<K, string>>, ptBR: Readonly<Record<K, string>>): (key: K, params?: Params, locale?: Locale) => string {
  return (key, params = {}, locale = current) => format((locale === 'en' ? en : ptBR)[key], params);
}
