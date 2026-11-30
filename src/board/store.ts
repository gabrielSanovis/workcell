import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Armazenamento do board local (specs/005-board-local/contracts/board.md#armazenamento): JSON em
 * arquivos na pasta do usuário, um por item, para o hook em PowerShell ler sem iniciar o Node (R3).
 * Gravação atômica (temporário + rename) e uma trava por arquivo, para duas sessões não perderem
 * escrita no mesmo item.
 */

export const BOARD_FORMAT = 1;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export class BoardBusyError extends Error {}
export class BoardReadOnlyError extends Error {}

/** Pasta do board da fábrica neste computador, fora do repositório (FR-001). */
export function boardDir(factory: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home = homedir()): string {
  const base = platform === 'win32' ? (env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')) : (env.XDG_DATA_HOME ?? join(home, '.local', 'share'));
  return join(base, 'workcell', 'boards', factory);
}

export interface StoreOptions {
  /** Quanto esperar pela trava de outra sessão antes de desistir. */
  lockWaitMs?: number;
  /** Trava mais velha que isto é de um processo que morreu: é descartada. */
  staleLockMs?: number;
  now?: () => number;
}

interface BoardInfo {
  format: number;
  factory: string;
  createdAt: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isCode(e: unknown, ...codes: string[]): boolean {
  return typeof e === 'object' && e !== null && codes.includes((e as { code?: string }).code ?? '');
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (e) {
    if (isCode(e, 'ENOENT')) return undefined;
    throw e;
  }
}

/** Grava num temporário da mesma pasta e renomeia; no Windows, o rename pode esbarrar num leitor. */
async function writeAtomic(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (e) {
      if (attempt >= 20 || !isCode(e, 'EPERM', 'EACCES', 'EBUSY')) {
        await rm(tmp, { force: true });
        throw e;
      }
      await sleep(10);
    }
  }
}

export class BoardStore {
  private constructor(
    readonly dir: string,
    readonly readOnly: boolean,
    private readonly opts: Required<StoreOptions>,
  ) {}

  /** Abre o board (cria se não existe). Formato mais novo que o deste motor abre só para leitura. */
  static async open(dir: string, factory: string, opts: StoreOptions = {}): Promise<BoardStore> {
    const full = { lockWaitMs: 2000, staleLockMs: 30_000, now: Date.now, ...opts };
    await mkdir(join(dir, 'items'), { recursive: true });
    const infoFile = join(dir, 'board.json');
    let info = await readJson<BoardInfo>(infoFile);
    if (!info) {
      info = { format: BOARD_FORMAT, factory, createdAt: new Date(full.now()).toISOString() };
      await writeAtomic(infoFile, info);
    }
    return new BoardStore(dir, info.format > BOARD_FORMAT, full);
  }

  private itemFile(id: string): string {
    if (!ID.test(id)) throw new Error(`id de item inválido: ${id}`);
    return join(this.dir, 'items', `${id}.json`);
  }

  async readItem<T>(id: string): Promise<T | undefined> {
    return readJson<T>(this.itemFile(id));
  }

  async listItems<T>(): Promise<T[]> {
    const names = (await readdir(join(this.dir, 'items'))).filter((n) => n.endsWith('.json')).sort();
    const items = await Promise.all(names.map((n) => readJson<T>(join(this.dir, 'items', n))));
    return items.filter((i): i is Awaited<T> => i !== undefined) as T[];
  }

  /** Lê, muda e grava um item sob a trava; `change` recebe `undefined` quando o item não existe. */
  async updateItem<T>(id: string, change: (current: T | undefined) => T): Promise<T> {
    return this.update(this.itemFile(id), change);
  }

  async readKeys(): Promise<Record<string, string>> {
    return (await readJson<Record<string, string>>(join(this.dir, 'keys.json'))) ?? {};
  }

  /** Acrescenta ao mapa de chaves (`<destino>:<chave>` → id do item). */
  async addKeys(entries: Record<string, string>): Promise<void> {
    await this.update<Record<string, string>>(join(this.dir, 'keys.json'), (keys) => ({ ...(keys ?? {}), ...entries }));
  }

  /** Próximo número de uma sequência do board (ex.: a das chaves locais), sob a mesma trava. */
  async nextSequence(name: string): Promise<number> {
    const seq = await this.update<Record<string, number>>(join(this.dir, 'seq.json'), (current) => ({ ...(current ?? {}), [name]: (current?.[name] ?? 0) + 1 }));
    return seq[name]!;
  }

  private async update<T>(file: string, change: (current: T | undefined) => T): Promise<T> {
    if (this.readOnly) throw new BoardReadOnlyError('o board foi gravado por uma versão mais nova da fábrica: atualize o motor; até lá ele abre só para leitura');
    const release = await this.lock(file);
    try {
      const next = change(await readJson<T>(file));
      await mkdir(dirname(file), { recursive: true });
      await writeAtomic(file, next);
      return next;
    } finally {
      await release();
    }
  }

  private async lock(file: string): Promise<() => Promise<void>> {
    const lockFile = `${file}.lock`;
    const deadline = this.opts.now() + this.opts.lockWaitMs;
    for (;;) {
      try {
        const handle = await open(lockFile, 'wx');
        await handle.close();
        return () => rm(lockFile, { force: true });
      } catch (e) {
        if (!isCode(e, 'EEXIST', 'EPERM')) throw e;
      }
      if (await this.isStale(lockFile)) {
        await rm(lockFile, { force: true });
        continue;
      }
      if (this.opts.now() > deadline) throw new BoardBusyError(`o board está ocupado por outra sessão (${lockFile}); tente de novo`);
      await sleep(15);
    }
  }

  private async isStale(lockFile: string): Promise<boolean> {
    try {
      return this.opts.now() - (await stat(lockFile)).mtimeMs > this.opts.staleLockMs;
    } catch (e) {
      if (isCode(e, 'ENOENT')) return false;
      throw e;
    }
  }
}
