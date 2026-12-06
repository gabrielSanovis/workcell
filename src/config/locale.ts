import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_LOCALE, isLocale, type Locale } from '../i18n/index.js';
import { CONFIG_FILE } from './factory-config.js';
import { parseYamlText } from './files.js';
import { LOCAL_FILE } from './local-config.js';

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
