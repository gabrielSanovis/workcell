import { powershell } from '../util/powershell.js';

export { powershell };

/**
 * Por que pular os testes que rodam o PowerShell de verdade (o instalador do Windows), ou `false` para
 * rodá-los. O pre-push liga `FACTORY_SKIP_POWERSHELL_TESTS`: cada teste desses abre um PowerShell
 * (≈1 s no Windows). Eles continuam no `npm test` e no CI.
 */
export function powershellSkip(): string | false {
  if (process.env.FACTORY_SKIP_POWERSHELL_TESTS === '1') return 'testes de PowerShell fora do pre-push (rodam no npm test e no pipeline)';
  return powershell() === null ? 'sem PowerShell neste ambiente' : false;
}
