import { readFileSync } from 'node:fs';
import { normalizeEol } from '../../config/files.js';
import { GENERATED_NOTE } from '../../generate/types.js';

/** No pacote publicado, o esbuild troca isto pelo texto dos .ps1 (scripts/bundle.mjs). */
declare const FACTORY_HOOK_SOURCES: Record<string, string> | undefined;

export const HOOK_SOURCES = ['common.ps1', 'pre-tool-use.ps1', 'post-tool-use.ps1', 'session-start.ps1', 'stop.ps1', 'statusline.ps1'] as const;
export type HookName = Exclude<(typeof HOOK_SOURCES)[number], 'common.ps1'>;

function source(name: (typeof HOOK_SOURCES)[number]): string {
  const text =
    typeof FACTORY_HOOK_SOURCES === 'object'
      ? FACTORY_HOOK_SOURCES[name]!
      : readFileSync(new URL(`../../../src/templates/hooks/${name}`, import.meta.url), 'utf8');
  return normalizeEol(text).replace(/^﻿/, '');
}

/**
 * Script pronto para o projeto: cabeçalho de gerado, funções comuns e o corpo do hook. Vai com BOM
 * UTF-8 porque o Windows PowerShell 5.1 lê .ps1 sem BOM na página de código do sistema e estragaria
 * os acentos das mensagens.
 */
export function hookScript(name: HookName): string {
  return `﻿# ${GENERATED_NOTE}\n\n${source('common.ps1')}\n${source(name)}`;
}
