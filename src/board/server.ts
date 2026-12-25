import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { tBoard } from '../i18n/board.js';
import { setLocale, type Locale } from '../i18n/locale.js';
import { LoteError } from '../lote/html.js';
import { VERSION } from '../version.js';
import { BatchError, batchText, recordBatch } from './batch.js';
import { markSyncedByTool } from './commands.js';
import { BOARD_SERVER, BoardConfigError, projectRoot, readBoardConfig, readBoardLocale, readPerson, type BoardConfig } from './config.js';
import { gitContains, gitDiff } from './diff.js';
import { createLocalItem, TARGET_STATUSES, type Item } from './items.js';
import { boardDir, BoardStore } from './store.js';
import { VERDICT_CODES, VERDICT_TOOL, VerdictError, verdictText } from './verdict.js';
import { forgeTarget } from './manifest.js';
import { boardData, itemDetailText, pendingText, pendingWrites, summaryText, toCard, type BoardFilter, type CopyContext } from './view.js';

/**
 * Servidor MCP do board, por stdio, sem porta de rede (FR-007) e sem cliente de destino nem de origem
 * (FR-030): ele só lê e grava o armazenamento local (docs/specs/005-board-local/contracts/board.md).
 */

export const BOARD_UI_URI = 'ui://factory-board/board.html';

/**
 * How an MCP App says that a tool has a screen, and the type of the screen: the same as the `server` part of
 * `@modelcontextprotocol/ext-apps` writes. A test compares them; importing it brings 17 KB of schemas the
 * board does not use to the bundle that goes in each project.
 */
export const UI_META = { ui: { resourceUri: BOARD_UI_URI }, 'ui/resourceUri': BOARD_UI_URI };
export const UI_MIME_TYPE = 'text/html;profile=mcp-app';

/** No bundle, o esbuild troca isto pela tela pronta (scripts/bundle.mjs). */
declare const FACTORY_BOARD_UI: string | undefined;

const fallbackUi = (): string => `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Board</title><p>${tBoard('board.ui.unavailable')}</p></html>`;

/** A tela sai com o idioma do board no `lang`: ela traduz o que mostra antes de chegar o resultado. */
export function localizeUi(html: string, locale: Locale): string {
  return html.replace(/<html lang="[^"]*"/, `<html lang="${locale}"`);
}

export interface BoardServerDeps {
  root: string;
  env?: NodeJS.ProcessEnv;
  html?: string;
  /** O idioma das mensagens; sem ele, o do projeto (`readBoardLocale`). */
  locale?: Locale;
  /** Takes a plant with a forge: only the tests pass it (`BoardConfigOptions`). */
  forge?: boolean;
}

interface Context {
  config: BoardConfig;
  store: BoardStore;
  /** Para o texto pronto para colar à mão: o carimbo de cada destino e quem copia. */
  copy: CopyContext;
}

async function context(deps: BoardServerDeps): Promise<Context> {
  const config = await readBoardConfig(deps.root, { forge: deps.forge ?? false });
  const store = await BoardStore.open(boardDir(config.factory, deps.env ?? process.env), config.factory, { format: config.manifest.board.format });
  const stampFormats = Object.fromEntries(Object.entries(config.manifest.targets).map(([name, t]) => [name, t.stampFormat]));
  const tools = forgeTarget(config.manifest)?.target.writeTools ?? {};
  const textFields = Object.fromEntries(Object.entries(tools).flatMap(([tool, { textField }]) => (textField === undefined ? [] : [[tool, textField]])));
  return { config, store, copy: { stampFormats, textFields, person: await readPerson(deps.root) } };
}

const text = (value: string): CallToolResult['content'] => [{ type: 'text', text: value }];

/**
 * Erro conhecido vira resposta da ferramenta (o modelo lê e explica); o resto sobe. O idioma volta ao
 * do servidor a cada chamada: os erros do armazenamento e do lote saem no idioma do processo.
 */
async function guarded(locale: Locale, run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  setLocale(locale);
  try {
    return await run();
  } catch (e) {
    if (e instanceof BoardConfigError) return { content: text(tBoard('board.notOpened', { reason: e.message })), isError: true };
    throw e;
  }
}

/** Função, e não constante: as descrições saem no idioma do servidor, que só se sabe ao criá-lo. */
const filterSchema = () => ({
  filter: z
    .object({
      state: z.string().optional().describe(tBoard('board.filter.state')),
      target: z.string().optional().describe(tBoard('board.filter.target')),
      status: z.enum(TARGET_STATUSES).optional().describe(tBoard('board.filter.status')),
      item: z.string().optional().describe(tBoard('board.filter.item')),
    })
    .optional(),
});

const pendingSchema = () => ({
  target: z.string().optional().describe(tBoard('board.pending.target')),
  item: z.string().optional().describe(tBoard('board.pending.item')),
  status: z.enum(['to-push', 'pending']).optional().describe(tBoard('board.pending.status')),
});

/** Acha o item pelo id ou pela chave em qualquer destino (mapa de chaves). */
async function findItem(store: BoardStore, ref: string): Promise<Item | undefined> {
  const direct = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ref) ? await store.readItem<Item>(ref) : undefined;
  if (direct) return direct;
  const entry = Object.entries(await store.readKeys()).find(([k]) => k.slice(k.indexOf(':') + 1) === ref);
  return entry ? store.readItem<Item>(entry[1]) : undefined;
}

function cleanFilter(filter: BoardFilter | undefined): BoardFilter {
  return Object.fromEntries(Object.entries(filter ?? {}).filter(([, v]) => v !== undefined)) as BoardFilter;
}

export function createBoardServer(deps: BoardServerDeps): McpServer {
  const locale = deps.locale ?? readBoardLocale(deps.root);
  setLocale(locale);
  const server = new McpServer({ name: BOARD_SERVER, version: VERSION });
  const html = localizeUi(deps.html ?? (typeof FACTORY_BOARD_UI === 'string' ? FACTORY_BOARD_UI : fallbackUi()), locale);

  server.registerTool(
    'open_board',
    {
      title: tBoard('board.openBoard.title'),
      description: tBoard('board.openBoard.description'),
      inputSchema: filterSchema(),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ...UI_META, 'anthropic/alwaysLoad': true },
    },
    async ({ filter }) =>
      guarded(locale, async () => {
        const { config, store, copy } = await context(deps);
        const data = boardData(config, await store.listItems<Item>(), cleanFilter(filter), store.readOnly, copy);
        return { content: text(summaryText(data)), structuredContent: data as unknown as Record<string, unknown> };
      }),
  );

  server.registerTool(
    'pending',
    {
      title: tBoard('board.pending.title'),
      description: tBoard('board.pending.description'),
      inputSchema: pendingSchema(),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ target, item, status }) =>
      guarded(locale, async () => {
        const { store, copy } = await context(deps);
        const list = pendingWrites(await store.listItems<Item>(), cleanFilter({ target, item, status }), copy);
        return { content: text(pendingText(list)) };
      }),
  );

  server.registerTool(
    'mark_synced',
    {
      title: tBoard('board.markSynced.title'),
      description: tBoard('board.markSynced.description'),
      inputSchema: {
        item: z.string().min(1).describe(tBoard('board.markSynced.item')),
        target: z.string().min(1).describe(tBoard('board.markSynced.target')),
        key: z.string().min(1).describe(tBoard('board.markSynced.key')),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ item, target, key }) =>
      guarded(locale, async () => {
        const { config, store, copy } = await context(deps);
        const result = await markSyncedByTool({ store, manifest: config.manifest, person: copy.person, at: new Date().toISOString() }, item, target, key);
        return { content: text(tBoard(result.ok ? 'board.markSynced.done' : 'board.markSynced.refused', { message: result.message })), ...(result.ok ? {} : { isError: true }) };
      }),
  );

  server.registerTool(
    'record_batch',
    {
      title: tBoard('board.recordBatch.title'),
      description: tBoard('board.recordBatch.description'),
      inputSchema: {
        station: z.string().min(1).describe(tBoard('board.recordBatch.station')),
        issue: z.string().min(1).describe(tBoard('board.recordBatch.issue')),
        lote: z.string().min(1).describe(tBoard('board.recordBatch.lote')),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ station, issue, lote }) =>
      guarded(locale, async () => {
        const { config, store } = await context(deps);
        try {
          const result = await recordBatch(store, config.manifest, { station, issue, lote, at: new Date().toISOString() }, { diff: gitDiff(deps.root, deps.env), contains: gitContains(deps.root, deps.env) });
          return { content: text(batchText(result)) };
        } catch (e) {
          if (e instanceof BatchError || e instanceof LoteError) return { content: text(e instanceof LoteError ? tBoard('board.recordBatch.refusedAt', { reason: e.message, line: e.line }) : tBoard('board.recordBatch.refused', { reason: e.message })), isError: true };
          throw e;
        }
      }),
  );

  server.registerTool(
    'create_item',
    {
      title: tBoard('board.createItem.title'),
      description: tBoard('board.createItem.description'),
      inputSchema: {
        title: z.string().min(1).max(200).describe(tBoard('board.createItem.titleArg')),
        type: z.string().min(1).describe(tBoard('board.createItem.type')),
        text: z.string().min(1).describe(tBoard('board.createItem.text')),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, type, text: body }) =>
      guarded(locale, async () => {
        const { store } = await context(deps);
        const item = await createLocalItem(store, { title, type, text: body, at: new Date().toISOString() });
        return { content: text(tBoard('board.createItem.done', { id: item.id, type, title })) };
      }),
  );

  server.registerTool(
    'get_item',
    {
      title: tBoard('board.getItem.title'),
      description: tBoard('board.getItem.description'),
      inputSchema: { item: z.string().min(1).describe(tBoard('board.getItem.item')) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ item }) =>
      guarded(locale, async () => {
        const { store } = await context(deps);
        const found = await findItem(store, item);
        if (!found) return { content: text(tBoard('board.getItem.missing', { item })), isError: true };
        return { content: text(itemDetailText(toCard(found, true))) };
      }),
  );

  server.registerTool(
    VERDICT_TOOL,
    {
      title: tBoard('board.verdict.title'),
      description: tBoard('board.verdict.description'),
      inputSchema: {
        code: z.enum(VERDICT_CODES).describe(tBoard('board.verdict.code')),
        reasons: z.array(z.string()).default([]).describe(tBoard('board.verdict.reasons')),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ code, reasons }) => {
      setLocale(locale);
      try {
        return { content: text(verdictText(code, reasons)) };
      } catch (e) {
        if (e instanceof VerdictError) return { content: text(tBoard('board.verdict.refused', { reason: e.message })), isError: true };
        throw e;
      }
    },
  );

  server.registerResource(tBoard('board.resource'), BOARD_UI_URI, { mimeType: UI_MIME_TYPE }, async () => ({
    contents: [{ uri: BOARD_UI_URI, mimeType: UI_MIME_TYPE, text: html }],
  }));

  return server;
}

/** `board.mjs serve`: o Claude Code inicia o servidor na raiz do projeto (R6). */
export async function serve(): Promise<void> {
  const server = createBoardServer({ root: projectRoot() });
  await server.connect(new StdioServerTransport());
}
