/** Cabeçalho dos arquivos inteiros gerados (contracts/gerados.md). */
export const GENERATED_NOTE = 'gerado pelo workcell apply a partir de factory/factory.yaml; não edite';
export const GENERATED_MD = `<!-- ${GENERATED_NOTE} -->`;

/** Arquivo inteiro do motor: texto gerado ou cópia de skill (conteúdo conhecido ou só o hash). */
export interface OwnedFile {
  path: string;
  /** Ausente no `plan --check`, quando a cópia vem do lockfile e só o hash é conhecido. */
  content?: Buffer;
  sha256: string;
  origin: 'gerado' | 'pacote' | 'local';
}

/** Chave gerenciada num JSON compartilhado (settings.json, .mcp.json). */
export interface ManagedJsonItem {
  /** Como a chave aparece no lockfile, ex.: `permissions.ask[mcp__x__y]`. */
  key: string;
  path: string[];
  /** `factoryHook`: troca, num array de hooks, as entradas da fábrica pela atual. */
  kind: 'set' | 'setIfAbsent' | 'arrayItem' | 'factoryHook';
  value: unknown;
}

export interface ManagedOutput {
  json: { file: string; items: ManagedJsonItem[] }[];
  /** Bloco entre marcadores num Markdown escrito à mão. */
  block?: { file: string; content: string };
  /** Linhas que precisam existir no arquivo (ex.: `.gitignore`). */
  lines?: { file: string; lines: string[] };
}

export interface PackLock {
  source: string;
  ref: string;
  commit: string;
  files: Record<string, string>;
}

export interface Lock {
  lockVersion: 1;
  motor: string;
  preset: { uses: string; resolved: string; version: string; sha256: string };
  packs: Record<string, PackLock>;
  generated: Record<string, string>;
  managed: Record<string, string[]>;
  adopted: Record<string, string>;
}

export const LOCK_FILE = 'factory/factory.lock.json';
