/**
 * O veredito do inspetor (issue #37): o inspetor passa um código, e o começo do texto sai daqui, num
 * `switch`; o modelo nunca escreve a primeira palavra. O hook lê o `code` da chamada, não o texto
 * (docs/specs/004-fabrica-primeiro-corte/contracts/hooks.md).
 */

export const VERDICT_CODES = ['APPROVED', 'REJECTED'] as const;
export type VerdictCode = (typeof VERDICT_CODES)[number];

/** A ferramenta, como o Claude Code a chama (os hooks e a lista de ferramentas do inspetor usam este nome). */
export const VERDICT_TOOL = 'verdict';

export class VerdictError extends Error {}

/** O texto do veredito: a primeira linha vem do código; os motivos, um por linha, abaixo. */
export function verdictText(code: VerdictCode, reasons: readonly string[]): string {
  const lines = reasons.map((r) => r.trim()).filter((r) => r !== '');
  let head: string;
  switch (code) {
    case 'APPROVED':
      head = 'APPROVED: o lote passou nas checagens da inspeção.';
      break;
    case 'REJECTED':
      if (lines.length === 0) throw new VerdictError('REJECTED precisa de ao menos um motivo em reasons, um por checagem que falhou');
      head = 'REJECTED: o lote não passou nas checagens da inspeção.';
      break;
    default: {
      const never: never = code;
      throw new VerdictError(`código de veredito desconhecido: ${String(never)}`);
    }
  }
  return [head, ...lines.map((r) => `- ${r.replace(/\s*\n\s*/g, ' ')}`)].join('\n');
}
