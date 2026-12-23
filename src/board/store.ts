import { tBoard } from '../i18n/board.js';
import { randomUUID } from 'node:crypto';
import { link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { itemFromDisk, itemToDisk } from './items.js';

/**
 * Armazenamento do board local (docs/specs/005-board-local/contracts/board.md#armazenamento): JSON em
 * arquivos na pasta do usuário, um por item, para o hook em PowerShell ler sem iniciar o Node (R3).
 * Gravação atômica (temporário + rename) e uma trava por arquivo, para duas sessões não perderem
 * escrita no mesmo item.
 */

/**
 * The newest storage format this engine knows. Format 2 has the target statuses in English (issue
 * #53); format 1 is the one of factories before `schemaVersion` 3. The generated manifest says which
 * one the board writes (`board.format`): a format-1 board moves to 2 when the factory does.
 */
export const BOARD_FORMAT = 2;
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
  /** The format to write, from the manifest (`board.format`); a board in an older one is upgraded. */
  format?: number;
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

/** O item sumiu entre listar e travar: não há o que regravar. */
class SkipRewrite extends Error {}

export class BoardStore {
  private constructor(
    readonly dir: string,
    readonly readOnly: boolean,
    /** The format of the files on disk: items are always read and handled in the newest one. */
    readonly format: number,
    private readonly opts: Required<Omit<StoreOptions, 'format'>>,
  ) {}

  /**
   * Abre o board (cria se não existe). Formato mais novo que o deste motor abre só para leitura;
   * formato mais velho que o da fábrica é atualizado. Um board num formato mais novo que o da
   * fábrica, mas que este motor conhece, continua no formato dele: a pasta do board é uma por fábrica
   * neste computador, e uma branch ainda na schemaVersion 2 usa o board que a branch migrada converteu.
   */
  static async open(dir: string, factory: string, opts: StoreOptions = {}): Promise<BoardStore> {
    const { format: wanted = BOARD_FORMAT, ...rest } = opts;
    const full = { lockWaitMs: 2000, staleLockMs: 30_000, now: Date.now, ...rest };
    await mkdir(join(dir, 'items'), { recursive: true });
    const infoFile = join(dir, 'board.json');
    let info = await readJson<BoardInfo>(infoFile);
    if (!info) {
      info = { format: wanted, factory, createdAt: new Date(full.now()).toISOString() };
      await writeAtomic(infoFile, info);
    }
    const readOnly = info.format > BOARD_FORMAT;
    const store = new BoardStore(dir, readOnly, info.format, full);
    if (readOnly || info.format >= wanted) return store;
    return store.upgrade(infoFile, info, wanted);
  }

  /**
   * Rewrites every item in the factory's format, each under its lock, and only then the format in
   * `board.json`: a stop halfway leaves items in both formats, which reading already accepts, and the
   * next open finishes the job. A file that is not an item (a name outside the id pattern, a copy
   * like `x (1).json`) or that does not parse is left as it is: it breaks only itself, as before.
   */
  private async upgrade(infoFile: string, info: BoardInfo, format: number): Promise<BoardStore> {
    const store = new BoardStore(this.dir, false, format, this.opts);
    for (const name of await this.itemNames()) {
      const id = name.slice(0, -'.json'.length);
      if (ID.test(id)) await store.rewriteItem(id);
    }
    await store.update<BoardInfo>(infoFile, (current) => ({ ...(current ?? info), format }));
    return store;
  }

  /** Regrava um item no formato do board; um que sumiu ou não é JSON fica como está. */
  private async rewriteItem(id: string): Promise<void> {
    try {
      await this.update<unknown>(this.itemFile(id), (current) => {
        if (current === undefined) throw new SkipRewrite();
        return itemToDisk(itemFromDisk(current), this.format);
      });
    } catch (e) {
      if (!(e instanceof SkipRewrite) && !(e instanceof SyntaxError)) throw e;
    }
  }

  private itemFile(id: string): string {
    if (!ID.test(id)) throw new InvalidItemIdError(tBoard('board.store.badId', { id }));
    return join(this.dir, 'items', `${id}.json`);
  }

  private async itemNames(): Promise<string[]> {
    return (await readdir(join(this.dir, 'items'))).filter((n) => n.endsWith('.json')).sort();
  }

  async readItem<T>(id: string): Promise<T | undefined> {
    return itemFromDisk(await readJson<T>(this.itemFile(id)));
  }

  async listItems<T>(): Promise<T[]> {
    const items = await Promise.all((await this.itemNames()).map((n) => readJson<T>(join(this.dir, 'items', n))));
    return items.filter((i): i is Awaited<T> => i !== undefined).map((i) => itemFromDisk(i)) as T[];
  }

  /**
   * Lê, muda e grava um item sob a trava; `change` recebe `undefined` quando o item não existe. It may
   * record something else first, still under the item's lock: only the keys, which never lock an item.
   */
  async updateItem<T>(id: string, change: (current: T | undefined) => T | Promise<T>): Promise<T> {
    const next = await this.update<T>(this.itemFile(id), async (current) => itemToDisk(await change(itemFromDisk(current)), this.format));
    return itemFromDisk(next) as T;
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

  private async update<T>(file: string, change: (current: T | undefined) => T | Promise<T>): Promise<T> {
    if (this.readOnly) throw new BoardReadOnlyError(tBoard('board.store.readOnly', { format: this.format, known: BOARD_FORMAT }));
    const release = await this.lock(file);
    try {
      const next = await change(await readJson<T>(file));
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
      if (this.opts.now() > deadline) throw new BoardBusyError(tBoard('board.store.busy', { lock: lockFile }));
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
