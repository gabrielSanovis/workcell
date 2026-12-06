import * as commands from './commands.js';
import * as config from './config.js';
import * as core from './core.js';
import * as generate from './generate.js';
import * as generated from './generated.js';
import * as hooks from './hooks.js';
import * as migrate from './migrate.js';
import * as preset from './preset.js';
import * as provider from './provider.js';

/**
 * Mensagens da fábrica por chave (issue #52): `en` é a base e `pt-BR` é completo. Cada área tem o seu
 * arquivo, com um objeto por idioma; o tipo de `ptBR` obriga a ter toda chave do `en`.
 */

export const LOCALES = ['en', 'pt-BR'] as const;
export type Locale = (typeof LOCALES)[number];
/** Idioma de uma fábrica que não declara `locale`: as novas saem em inglês. */
export const DEFAULT_LOCALE: Locale = 'en';

/** As áreas do catálogo, separadas para o teste achar chave repetida entre elas. */
export const AREAS = { core, config, preset, commands, migrate, generate, provider, hooks, generated } as const;

const en = { ...core.en, ...config.en, ...preset.en, ...commands.en, ...migrate.en, ...generate.en, ...provider.en, ...hooks.en, ...generated.en };
export type MessageKey = keyof typeof en;
export type Params = Readonly<Record<string, string | number>>;

export const CATALOGS: Readonly<Record<Locale, Readonly<Record<MessageKey, string>>>> = {
  en,
  'pt-BR': { ...core.ptBR, ...config.ptBR, ...preset.ptBR, ...commands.ptBR, ...migrate.ptBR, ...generate.ptBR, ...provider.ptBR, ...hooks.ptBR, ...generated.ptBR },
};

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

/** A mensagem no idioma do processo, com cada `{nome}` trocado pelo parâmetro de mesmo nome. */
export function t(key: MessageKey, params: Params = {}, locale: Locale = current): string {
  return format(CATALOGS[locale][key], params);
}

export function format(template: string, params: Params): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** Os textos dos hooks num idioma, sem trocar os `{nome}`: vão para o manifest.json, e o hook preenche. */
export function hookMessages(locale: Locale): Record<string, string> {
  return Object.fromEntries(Object.keys(hooks.en).map((key) => [key, CATALOGS[locale][key as MessageKey]]));
}
