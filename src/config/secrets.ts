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

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/;

/**
 * The same formats for a text that is code. There `sk-` and `github_pat_` also start ordinary names
 * (`.sk-folding-cube`, `github_pat_expires_at`), so after them it takes a body that looks generated: 20
 * characters or more, 12 of them letters and digits in a row, in a run that has a digit.
 */
const GENERATED_BODY = String.raw`(?=[A-Za-z0-9_-]{20})[A-Za-z0-9_-]{0,200}?(?=[A-Za-z]{0,64}\d)[A-Za-z0-9]{12}`;
const SECRET_IN_CODE = new RegExp(String.raw`(^|[^A-Za-z0-9])((ghp_|gho_|xox[abpr]-|ATATT)[A-Za-z0-9_-]{10,}|(sk-|github_pat_)${GENERATED_BODY}|AKIA[0-9A-Z]{12}|eyJ[A-Za-z0-9_-]{10,}\.)`);

/** A text with a known format of key in it: certain enough to refuse, unlike the general rule above. */
export const hasKnownSecret = (text: string): boolean => SECRET_IN_CODE.test(text) || PRIVATE_KEY.test(text);
