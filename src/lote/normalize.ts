import { createHash } from 'node:crypto';

/**
 * Mesma classe de espaço do `\s` do .NET (`[\f\n\r\t\v\x85\p{Z}]`), que o `Get-Normalized` do
 * `common.ps1` usa: o hook e o board precisam chegar ao mesmo texto e ao mesmo hash.
 */
const DOTNET_SPACE = /[\f\n\r\t\v\x85\p{Z}]+/gu;

/** Texto para comparar o que vai ser gravado com o que foi aprovado (igual ao `Get-Normalized`). */
export function normalizeText(text: string): string {
  return text.replace(DOTNET_SPACE, ' ').replace(/^ | $/g, '');
}

/** sha256 do texto normalizado em UTF-8, em hexadecimal minúsculo: o que o aval do board guarda. */
export function textHash(text: string): string {
  return createHash('sha256').update(normalizeText(text), 'utf8').digest('hex');
}
