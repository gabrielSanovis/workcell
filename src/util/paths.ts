import { isAbsolute, relative, resolve } from 'node:path';

/**
 * Caminho relativo seguro para gravar ou apagar dentro do projeto: com `/`, sem `..`, sem barra
 * invertida, sem letra de unidade e sem começar por barra. O que vem de arquivo versionado (o
 * lockfile) ou de terceiros (pacotes, casos de bancada) passa por aqui antes de virar caminho no disco.
 */
export function isSafeRelative(path: string): boolean {
  if (path === '' || path.includes('\\') || path.includes(':') || path.startsWith('/')) return false;
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/**
 * O caminho completo, se ele fica dentro de `root`; `undefined` se sai. Confere o resultado, não a
 * entrada: no Windows, `D:x` não é absoluto, mas `resolve` o leva para outra unidade.
 */
export function insideRoot(root: string, path: string): string | undefined {
  const full = resolve(root, path);
  const rel = relative(resolve(root), full);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return full;
}
