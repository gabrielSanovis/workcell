import { stat } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { t } from '../i18n/index.js';
import { hashDir } from '../util/hash.js';

export type PresetSource =
  | { kind: 'local'; path: string }
  | { kind: 'feed'; name: string; version: string }
  | { kind: 'git'; url: string; ref: string };

const FEED = /^(@[a-z0-9-]+\/[a-z0-9.-]+)@(\d+\.\d+\.\d+)$/;
const GIT = /^git\+(https:\/\/[^#\s]+)#([^\s#]+)$/;

/** As três formas de `preset.uses` (FR-002b). `undefined` quando o texto não é nenhuma delas. */
export function parsePresetSource(uses: string): PresetSource | undefined {
  if (uses.startsWith('./') || uses.startsWith('../')) return { kind: 'local', path: uses };
  const feed = FEED.exec(uses);
  if (feed) return { kind: 'feed', name: feed[1]!, version: feed[2]! };
  const git = GIT.exec(uses);
  if (git) return { kind: 'git', url: git[1]!, ref: git[2]! };
  return undefined;
}

export interface ResolvedPreset {
  uses: string;
  /** Onde o conteúdo foi achado, como vai para o lockfile. */
  resolved: string;
  dir: string;
  /** Como os arquivos do preset aparecem nas mensagens. */
  label: string;
  sha256: string;
}

/** Falha de origem externa (rede, feed, git): o CLI sai com o código 3. */
export class ExternalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExternalError';
  }
}

/** Busca as origens remotas num diretório local (preset/remote.ts). */
export interface RemoteFetcher {
  feed?: (name: string, version: string) => Promise<string>;
  git?: (url: string, ref: string) => Promise<string>;
}

export async function resolvePreset(uses: string, projectRoot: string, remote: RemoteFetcher = {}): Promise<ResolvedPreset> {
  const source = parsePresetSource(uses);
  if (!source) throw new Error(t('preset.usesInvalid', { uses }));
  const dir = await fetchSource(source, projectRoot, remote);
  const label = source.kind === 'local' ? relative(projectRoot, dir).replaceAll('\\', '/') || '.' : uses;
  const resolved = source.kind === 'local' ? `file:${label}` : uses;
  return { uses, resolved, dir, label, sha256: await hashDir(dir) };
}

async function fetchSource(source: PresetSource, projectRoot: string, remote: RemoteFetcher): Promise<string> {
  if (source.kind === 'local') {
    const dir = resolve(projectRoot, source.path);
    const info = await stat(dir).catch(() => undefined);
    if (!info?.isDirectory()) throw new LocalPresetMissing(source.path);
    return dir;
  }
  if (source.kind === 'feed') {
    if (!remote.feed) throw new ExternalError(t('preset.noFeedFetcher', { package: `${source.name}@${source.version}` }));
    return remote.feed(source.name, source.version);
  }
  if (!remote.git) throw new ExternalError(t('preset.noGitFetcher', { source: `${source.url}#${source.ref}` }));
  return remote.git(source.url, source.ref);
}

export class LocalPresetMissing extends Error {
  constructor(readonly path: string) {
    super(t('preset.localMissing', { path }));
    this.name = 'LocalPresetMissing';
  }
}
