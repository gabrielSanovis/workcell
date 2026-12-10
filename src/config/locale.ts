import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_LOCALE, isLocale, type Locale } from '../i18n/index.js';
import { Diagnostics } from './diagnostics.js';
import { CONFIG_FILE } from './factory-config.js';
import { parseYamlText } from './files.js';
import { LOCAL_FILE, parseLocalConfig } from './local-config.js';

/** O `locale` de um arquivo, sem validar o resto: arquivo ausente, quebrado ou sem idioma conhecido não decide. */
async function declared(root: string, file: string): Promise<Locale | undefined> {
  const text = await readFile(join(root, file), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const raw = parseYamlText(text, file) as { locale?: unknown } | null;
    return isLocale(raw?.locale) ? raw.locale : undefined;
  } catch {
    return undefined;
  }
}

/**
 * O idioma das mensagens, lido antes do comando: o `factory/local.yaml` da pessoa vale sobre o
 * `factory/factory.yaml`, e sem nenhum dos dois, o padrão. Um `locale` inválido não decide aqui; a
 * validação da configuração é que o aponta.
 */
export async function detectLocale(root: string): Promise<Locale> {
  return (await declared(root, LOCAL_FILE)) ?? (await declared(root, CONFIG_FILE)) ?? DEFAULT_LOCALE;
}

/**
 * O `locale` do `factory/local.yaml`, validado antes do comando: nenhum comando do CLI lê esse
 * arquivo, e um idioma desconhecido ali seria ignorado em silêncio. Só o erro do `locale` volta; o
 * resto do arquivo é dos hooks, que o validam no início de sessão.
 */
export async function checkLocalLocale(root: string): Promise<Diagnostics> {
  const text = await readFile(join(root, LOCAL_FILE), 'utf8').catch(() => undefined);
  const all = new Diagnostics();
  parseLocalConfig(text, all);
  const diag = new Diagnostics();
  for (const e of all.errors) if (e.code === 'locale-invalido') diag.error(e.file, e.field, e.code, e.message);
  return diag;
}
