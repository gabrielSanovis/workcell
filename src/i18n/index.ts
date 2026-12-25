import * as adapter from './adapter.js';
import * as board from './board.js';
import * as boardBoth from './board-both.js';
import * as boardUi from './board-ui.js';
import * as commands from './commands.js';
import * as config from './config.js';
import * as core from './core.js';
import * as generate from './generate.js';
import * as generated from './generated.js';
import * as hooks from './hooks.js';
import { format, getLocale, type Locale, type Params } from './locale.js';
import * as lote from './lote.js';
import * as loteHtml from './lote-html.js';
import * as migrate from './migrate.js';
import * as preset from './preset.js';
import * as provider from './provider.js';
import * as repository from './repository.js';

/**
 * Mensagens da fábrica por chave (issue #52): `en` é a base e `pt-BR` é completo. Cada área tem o seu
 * arquivo, com um objeto por idioma; o tipo de `ptBR` obriga a ter toda chave do `en`. O idioma do
 * processo fica em `locale.ts`, que o board e o lote usam sem puxar o catálogo inteiro.
 */

export { DEFAULT_LOCALE, format, getLocale, isLocale, LOCALES, setLocale, type Locale, type Params } from './locale.js';

/** As áreas do catálogo, separadas para o teste achar chave repetida entre elas. */
export const AREAS = { core, config, preset, commands, migrate, generate, provider, hooks, generated, adapter, board, boardBoth, boardUi, lote, loteHtml, repository } as const;

const en = { ...core.en, ...config.en, ...preset.en, ...commands.en, ...migrate.en, ...generate.en, ...provider.en, ...hooks.en, ...generated.en, ...adapter.en, ...board.en, ...boardBoth.en, ...boardUi.en, ...lote.en, ...loteHtml.en, ...repository.en };
export type MessageKey = keyof typeof en;

export const CATALOGS: Readonly<Record<Locale, Readonly<Record<MessageKey, string>>>> = {
  en,
  'pt-BR': {
    ...core.ptBR,
    ...config.ptBR,
    ...preset.ptBR,
    ...commands.ptBR,
    ...migrate.ptBR,
    ...generate.ptBR,
    ...provider.ptBR,
    ...hooks.ptBR,
    ...generated.ptBR,
    ...adapter.ptBR,
    ...board.ptBR,
    ...boardBoth.ptBR,
    ...boardUi.ptBR,
    ...lote.ptBR,
    ...loteHtml.ptBR,
    ...repository.ptBR,
  },
};

/** A mensagem no idioma do processo, com cada `{nome}` trocado pelo parâmetro de mesmo nome. */
export function t(key: MessageKey, params: Params = {}, locale: Locale = getLocale()): string {
  return format(CATALOGS[locale][key], params);
}

/** Os textos dos hooks num idioma, sem trocar os `{nome}`: vão para o manifest.json, e o hook preenche. */
export function hookMessages(locale: Locale): Record<string, string> {
  return Object.fromEntries(Object.keys(hooks.en).map((key) => [key, CATALOGS[locale][key as MessageKey]]));
}
