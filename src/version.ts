import { readFileSync } from 'node:fs';

declare const FACTORY_VERSION: string | undefined;

/**
 * O empacotamento troca `FACTORY_VERSION` pela versão do package.json. Fora do pacote (testes,
 * `dist/`), lê o mesmo package.json, para que o preset confira a faixa do motor com a versão real.
 */
export const VERSION =
  typeof FACTORY_VERSION === 'string'
    ? FACTORY_VERSION
    : (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
