/** Troca `{param}` pelo valor do parâmetro; o que não é parâmetro fica como está. */
export function fillParams(text: string, params: Record<string, string | number | boolean>): string {
  return text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** JSON com chaves em ordem alfabética em todos os níveis, dois espaços e `\n` no fim. */
export function stableJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
    );
  }
  return value;
}

/** Diferença por linha (LCS) no formato `-`/`+`/` `, só com as linhas mudadas e uma de contexto. */
export function lineDiff(before: string, after: string, maxLines = 1500): string {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > maxLines || b.length > maxLines) return '  (arquivo grande: diferença omitida)\n';
  return keepContext(diffOps(a, b)).map((l) => `  ${l}\n`).join('');
}

/** Tabela do maior trecho comum: lcs[i][j] = tamanho do LCS de a[i..] e b[j..]. */
function lcsTable(a: string[], b: string[]): number[][] {
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  return lcs;
}

function diffOps(a: string[], b: string[]): string[] {
  const lcs = lcsTable(a, b);
  const ops: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      ops.push(`  ${a[i++]}`);
      j++;
    } else if (j < b.length && (i >= a.length || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) ops.push(`+ ${b[j++]}`);
    else ops.push(`- ${a[i++]}`);
  }
  return ops;
}

function keepContext(ops: string[]): string[] {
  const changed = (k: number) => k >= 0 && k < ops.length && !ops[k]!.startsWith('  ');
  const out: string[] = [];
  ops.forEach((op, k) => {
    if (changed(k) || changed(k - 1) || changed(k + 1)) out.push(op);
    else if (out.length > 0 && out[out.length - 1] !== '…') out.push('…');
  });
  while (out[out.length - 1] === '…') out.pop();
  return out;
}
