import { keyWarning } from '../config/forge.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ManifestForgeTarget } from '../board/code.js';
import type { Diagnostics } from '../config/diagnostics.js';
import { MANIFEST } from '../generate/manifest.js';
import { t } from '../i18n/index.js';
import { resolveAddress } from '../repository/address.js';
import { RepoError } from '../repository/error.js';
import { createGit } from '../repository/git.js';

/**
 * The checks of `workcell doctor` on the repository of the plant's forge (spec 009,
 * contracts/configuration.md): git starts, and `origin` goes where the plant says. They read the clone, with
 * no network, and through the same code `factory-repo` uses before a push.
 */

const CODES: Partial<Record<RepoError['key'], string>> = { 'repo.credentialInRemote': 'credential-in-remote', 'repo.remoteMismatch': 'remote-mismatch', 'repo.addressRewritten': 'remote-mismatch' };

const REMOTE = 'git remote origin';

function forgeOf(dir: string): [name: string, target: ManifestForgeTarget] | undefined {
  const { targets } = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as { targets: Record<string, { kind?: string }> };
  return Object.entries(targets).find((entry): entry is [string, ManifestForgeTarget] => entry[1].kind === 'forge');
}

/** Reports what is wrong, and gives what the doctor cannot check, for the person to look at; nothing without a forge. */
export async function checkForge(dir: string, env: NodeJS.ProcessEnv, diag: Diagnostics): Promise<string[]> {
  const found = forgeOf(dir);
  if (!found) return [];
  const [name, target] = found;
  if (target.keyEnv) diag.warn(MANIFEST, `targets.${name}`, 'key-visible-to-shell', keyWarning(target.keyEnv, target.hideKeys !== false));
  const git = createGit(dir, env, target.keyVariables);
  const { code, stderr } = await git.try(['--version']);
  if (code !== 0) diag.error('git', '', 'git-missing', t('commands.doctor.gitMissing', { detail: git.clean(stderr.trim()) || t('commands.doctor.noOutput') }));
  else for (const problem of await addressProblems(git, target)) diag.error(REMOTE, '', problem.code, problem.message);
  return [t('commands.doctor.forgeReminder', { base: target.base, repository: target.repository, forge: target.displayName })];
}

/** The address to read from and the one to send to; the same problem in both is one. */
async function addressProblems(git: ReturnType<typeof createGit>, target: ManifestForgeTarget): Promise<{ code: string; message: string }[]> {
  const problems = new Map<string, string>();
  for (const use of ['fetch', 'push'] as const) {
    try {
      await resolveAddress(git, target, use);
    } catch (e) {
      if (!(e instanceof RepoError)) throw e;
      problems.set(e.message, CODES[e.key] ?? 'remote-mismatch');
    }
  }
  return [...problems].map(([message, code]) => ({ code, message }));
}
