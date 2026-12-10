import { mkdir, readdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { GitRunner } from '../packs/packs.js';
import { t } from '../i18n/index.js';
import { ExternalError, type RemoteFetcher } from './resolve.js';

/** Roda um programa e devolve a saída; falha com erro comum. */
/** Roda um programa; `env` troca o ambiente inteiro (a bancada roda sem as chaves dos destinos). */
export type Runner = (cmd: string, args: string[], cwd?: string, input?: string, env?: NodeJS.ProcessEnv) => Promise<string>;

export interface RemoteDeps {
  git: GitRunner;
  run: Runner;
  /** Cache de pacotes de skills; os presets ficam ao lado, em `presets/`. */
  cacheDir: string;
  /** O `npm pack` roda aqui para usar o `.npmrc` do projeto (feed e autenticação, R6). */
  projectRoot: string;
}

const SAFE = /[^A-Za-z0-9._-]/g;
const exists = async (path: string) => (await stat(path).catch(() => undefined)) !== undefined;

/** Origens remotas do preset (FR-002b, R6): baixadas uma vez por versão no cache do usuário. */
export function remoteFetcher(deps: RemoteDeps): RemoteFetcher {
  const base = join(dirname(deps.cacheDir), 'presets');
  return {
    git: async (url, ref) => {
      const dir = join(base, 'git', url.replace(SAFE, '_'), ref.replace(SAFE, '_'));
      if (await exists(join(dir, '.git'))) return dir;
      try {
        await deps.git(['clone', '--quiet', '--depth', '1', '--branch', ref, '--', url, dir]);
      } catch (e) {
        throw new ExternalError(t('preset.gitFailed', { source: `${url}#${ref}`, detail: (e as Error).message }));
      }
      return dir;
    },
    feed: async (name, version) => {
      const dir = join(base, 'feed', name.replace(SAFE, '_'), version);
      const pkg = join(dir, 'package');
      if (await exists(join(pkg, 'preset.yaml'))) return pkg;
      try {
        await mkdir(dir, { recursive: true });
        await deps.run('npm', ['pack', `${name}@${version}`, '--pack-destination', dir, '--silent'], deps.projectRoot);
        const tarball = (await readdir(dir)).find((f) => f.endsWith('.tgz'));
        if (!tarball) throw new Error(t('preset.npmPackEmpty'));
        await deps.run('tar', ['-xzf', join(dir, tarball), '-C', dir]);
      } catch (e) {
        throw new ExternalError(t('preset.feedFailed', { package: `${name}@${version}`, detail: (e as Error).message }));
      }
      if (!(await exists(join(pkg, 'preset.yaml')))) throw new ExternalError(t('preset.packageNoPreset', { package: `${name}@${version}` }));
      return pkg;
    },
  };
}
