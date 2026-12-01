import { randomUUID } from 'node:crypto';
import { link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Armazenamento do board local (docs/specs/005-board-local/contracts/board.md#armazenamento): JSON em
 * arquivos na pasta do usuário, um por item, para o hook em PowerShell ler sem iniciar o Node (R3).
 * Gravação atômica (temporário + rename) e uma trava por arquivo, para duas sessões não perderem
 * escrita no mesmo item.
 */

export const BOARD_FORMAT = 1;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export class BoardBusyError extends Error {}
export class BoardReadOnlyError extends Error {}
/** Id de item fora do formato: vem da entrada (do hook ou da tela), não de um defeito do board. */
export class InvalidItemIdError extends Error {}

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
/** Erros do Windows quando outro processo está com o arquivo aberto ou apagando-o. */
const TRANSIENT = ['EPERM', 'EACCES', 'EBUSY'];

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
    if (!ID.test(id)) throw new InvalidItemIdError(`id de item inválido: ${id}`);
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

  /**
   * A trava é um arquivo criado com `wx` com um token (pid, uuid e o instante de `now()`). Só quem tem
   * o token a apaga, e a trava velha sai por `rename` para um nome único: de duas sessões que a acham
   * velha ao mesmo tempo, só uma consegue tirá-la do lugar.
   */
  private async lock(file: string): Promise<() => Promise<void>> {
    const lockFile = `${file}.lock`;
    const token = `${process.pid}:${randomUUID()}:${this.opts.now()}`;
    const deadline = this.opts.now() + this.opts.lockWaitMs;
    for (;;) {
      try {
        await writeFile(lockFile, token, { flag: 'wx' });
        return () => this.unlock(lockFile, token);
      } catch (e) {
        if (!isCode(e, 'EEXIST', 'EPERM')) throw e;
      }
      if (await this.breakStale(lockFile)) continue;
      if (this.opts.now() > deadline) throw new BoardBusyError(`o board está ocupado por outra sessão (${lockFile}); tente de novo`);
      await sleep(15);
    }
  }

  private async unlock(lockFile: string, token: string): Promise<void> {
    // No Windows, um leitor da trava (outra sessão conferindo a idade) faz a leitura falhar por um instante.
    for (let attempt = 0; ; attempt++) {
      try {
        if ((await readFile(lockFile, 'utf8')) === token) await rm(lockFile, { force: true });
        return;
      } catch (e) {
        if (isCode(e, 'ENOENT') || attempt >= 20 || !isCode(e, ...TRANSIENT)) return;
        await sleep(10);
      }
    }
  }

  /** Idade da trava pelo instante gravado nela; trava sem instante legível usa a data do arquivo. */
  private async lockAge(lockFile: string, content: string): Promise<number> {
    const at = Number(content.split(':')[2]);
    if (Number.isFinite(at) && content.split(':').length === 3) return this.opts.now() - at;
    return Date.now() - (await stat(lockFile)).mtimeMs;
  }

  /** Tira do lugar uma trava de processo que morreu; `true` quando vale tentar travar de novo já. */
  private async breakStale(lockFile: string): Promise<boolean> {
    try {
      const content = await readFile(lockFile, 'utf8');
      if ((await this.lockAge(lockFile, content)) <= this.opts.staleLockMs) return false;
      const moved = `${lockFile}.${randomUUID()}.stale`;
      await rename(lockFile, moved);
      // Entre ler e renomear, outra sessão pode ter trocado a trava velha por uma nova: devolve.
      if ((await readFile(moved, 'utf8')) !== content) await link(moved, lockFile).catch(() => undefined);
      await rm(moved, { force: true });
      return true;
    } catch (e) {
      if (isCode(e, 'ENOENT')) return true;
      // Trava sendo apagada ou aberta por outra sessão no Windows: espera e tenta de novo.
      if (isCode(e, ...TRANSIENT)) return false;
      throw e;
    }
  }
}
