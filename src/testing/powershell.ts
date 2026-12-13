import { powershell } from '../util/powershell.js';

export { powershell };

/**
 * Why to skip the tests that run real PowerShell (the Windows installer), or `false` to run them. The
 * pre-push sets `FACTORY_SKIP_POWERSHELL_TESTS`: each of these tests opens a PowerShell (≈1 s on
 * Windows). They still run in `npm test` and in CI.
 */
export function powershellSkip(): string | false {
  if (process.env.FACTORY_SKIP_POWERSHELL_TESTS === '1') return 'testes de PowerShell fora do pre-push (rodam no npm test e no pipeline)';
  return powershell() === null ? 'sem PowerShell neste ambiente' : false;
}
