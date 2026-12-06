import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { LoteError } from '../lote/html.js';
import { VERSION } from '../version.js';
import { BatchError, batchText, recordBatch } from './batch.js';
import { markSyncedByTool } from './commands.js';
import { BOARD_SERVER, BoardConfigError, projectRoot, readBoardConfig, readPerson, type BoardConfig } from './config.js';
import { createLocalItem, currentStatus, FORMAT_1_STATUSES, TARGET_STATUSES, type Item, type TargetStatus } from './items.js';
import { boardDir, BoardStore } from './store.js';
import { VERDICT_CODES, VERDICT_TOOL, VerdictError, verdictText } from './verdict.js';
import { boardData, itemDetailText, pendingText, pendingWrites, summaryText, toCard, type BoardFilter, type CopyContext } from './view.js';

/**
 * Servidor MCP do board, por stdio, sem porta de rede (FR-007) e sem cliente de destino nem de origem
 * (FR-030): ele só lê e grava o armazenamento local (docs/specs/005-board-local/contracts/board.md).
 */

export const BOARD_UI_URI = 'ui://factory-board/board.html';

/** No bundle, o esbuild troca isto pela tela pronta (scripts/bundle.mjs). */
declare const FACTORY_BOARD_UI: string | undefined;

const FALLBACK_UI = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Board</title><p>Tela do board indisponível fora do bundle.</p></html>';

export interface BoardServerDeps {
  root: string;
  env?: NodeJS.ProcessEnv;
  html?: string;
}

interface Context {
  config: BoardConfig;
  store: BoardStore;
  /** Para o texto pronto para colar à mão: o carimbo de cada destino e quem copia. */
  copy: CopyContext;
}

async function context(deps: BoardServerDeps): Promise<Context> {
  const config = await readBoardConfig(deps.root);
  const store = await BoardStore.open(boardDir(config.factory, deps.env ?? process.env), config.factory, { format: config.manifest.board.format });
  const stampFormats = Object.fromEntries(Object.entries(config.manifest.targets).map(([name, t]) => [name, t.stampFormat]));
  return { config, store, copy: { stampFormats, person: await readPerson(deps.root) } };
}

const text = (value: string): CallToolResult['content'] => [{ type: 'text', text: value }];

/** Erro conhecido vira resposta da ferramenta (o modelo lê e explica); o resto sobe. */
async function guarded(run: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof BoardConfigError) return { content: text(`O board não abriu: ${e.message}.`), isError: true };
    throw e;
  }
}

/** O nome do formato 1 que a fábrica antes da schemaVersion 3 manda, lido como o atual (issue #53). */
const toCurrent = (status: string): TargetStatus => currentStatus(status)!;

const filterSchema = {
  filter: z
    .object({
      state: z.string().optional().describe('Estado da fábrica (refined, specified...); "" para os itens só lidos na origem'),
      target: z.string().optional().describe('Nome do destino, como no factory.yaml (ex.: jira)'),
      status: z.enum([...TARGET_STATUSES, ...FORMAT_1_STATUSES]).transform(toCurrent).optional().describe('Situação num destino (os nomes em português do formato 1 valem até a 0.6.0)'),
      item: z.string().optional().describe('Id do item no board ou a chave dele num destino; mostra o detalhe com o texto de cada escrita'),
    })
    .optional(),
};

const pendingSchema = {
  target: z.string().optional().describe('Só as escritas deste destino'),
  item: z.string().optional().describe('Só as escritas deste item (id no board ou chave num destino)'),
  status: z.enum(['to-push', 'pending', 'a-subir', 'pendente']).transform(toCurrent).optional().describe('Só as escritas nesta situação (a-subir e pendente, do formato 1, valem até a 0.6.0)'),
};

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
  const server = new McpServer({ name: BOARD_SERVER, version: VERSION });
  const html = deps.html ?? (typeof FACTORY_BOARD_UI === 'string' ? FACTORY_BOARD_UI : FALLBACK_UI);

  registerAppTool(
    server,
    'open_board',
    {
      title: 'Abrir o board da fábrica',
      description:
        'Abre o board local da fábrica na conversa: os itens por estado, a chave e a situação em cada destino e o histórico das escritas. Chame sempre que a pessoa pedir para ver o board, em qualquer palavra (ex.: "me mostre como está o board"), com ou sem /factory. Lê só o armazenamento local; não consulta o Jira. Use filter para um estado, destino, situação ou item.',
      inputSchema: filterSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: BOARD_UI_URI }, 'anthropic/alwaysLoad': true },
    },
    async ({ filter }) =>
      guarded(async () => {
        const { config, store, copy } = await context(deps);
        const data = boardData(config, await store.listItems<Item>(), cleanFilter(filter), store.readOnly, copy);
        return { content: text(summaryText(data)), structuredContent: data as unknown as Record<string, unknown> };
      }),
  );

  server.registerTool(
    'pending',
    {
      title: 'Escritas a subir ou pendentes',
      description: 'Lista as escritas do board que ainda não chegaram a um destino externo (a subir ou pendentes): a chamada pronta para subir, se há aval do board e o texto convertido com o carimbo, pronto para colar à mão no destino.',
      inputSchema: pendingSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ target, item, status }) =>
      guarded(async () => {
        const { store, copy } = await context(deps);
        const list = pendingWrites(await store.listItems<Item>(), cleanFilter({ target, item, status }), copy);
        return { content: text(pendingText(list)) };
      }),
  );

  server.registerTool(
    'mark_synced',
    {
      title: 'Marcar como sincronizado à mão',
      description:
        'A pessoa gravou à mão no destino o que estava pendente: guarda a chave que ela informou, conferindo o formato do destino, e marca as escritas abertas do item naquele destino como sincronizadas à mão. Use só quando a pessoa pedir na conversa; o Claude Code pergunta a ela antes.',
      inputSchema: {
        item: z.string().min(1).describe('Id do item no board'),
        target: z.string().min(1).describe('Destino (ex.: jira)'),
        key: z.string().min(1).describe('A chave que a pessoa informou (ex.: DEMO-130)'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ item, target, key }) =>
      guarded(async () => {
        const { config, store, copy } = await context(deps);
        const result = await markSyncedByTool({ store, manifest: config.manifest, person: copy.person, at: new Date().toISOString() }, item, target, key);
        return { content: text(result.ok ? `Feito: ${result.message}.` : `Não marquei: ${result.message}.`), ...(result.ok ? {} : { isError: true }) };
      }),
  );

  server.registerTool(
    'record_batch',
    {
      title: 'Gravar o lote aprovado no board',
      description:
        'Grava no board local o lote que o inspetor aprovou (o envelope inteiro, entre <<<LOTE e LOTE>>>) e devolve, por escrita e por destino externo, a chamada pronta, com o texto já convertido. A estação chama logo depois da inspeção aprovada; a fábrica só deixa passar o lote igual ao aprovado.',
      inputSchema: {
        station: z.string().min(1).describe('Id da estação ativa (ex.: refinar)'),
        issue: z.string().min(1).describe('Chave da issue de origem ou do item do board (local-<n>)'),
        lote: z.string().min(1).describe('O lote exatamente como o inspetor aprovou, com as linhas <<<LOTE e LOTE>>>'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ station, issue, lote }) =>
      guarded(async () => {
        const { config, store } = await context(deps);
        try {
          const result = await recordBatch(store, config.manifest, { station, issue, lote, at: new Date().toISOString() });
          return { content: text(batchText(result)) };
        } catch (e) {
          if (e instanceof BatchError || e instanceof LoteError) return { content: text(`O lote não foi gravado: ${e.message}${e instanceof LoteError ? ` (linha ${e.line})` : ''}.`), isError: true };
          throw e;
        }
      }),
  );

  server.registerTool(
    'create_item',
    {
      title: 'Criar um item no board a partir de um texto colado',
      description:
        'Cria no board local o item de uma tarefa que a pessoa colou ou descreveu sem chave de issue, e devolve a chave local (local-<n>) para a estação trabalhar. Use só pelo /factory, depois de inferir o tipo pelo roteiro. Grava só no board local; não cria nada no Jira.',
      inputSchema: {
        title: z.string().min(1).max(200).describe('Título curto da tarefa'),
        type: z.string().min(1).describe('Tipo de issue inferido, com o nome do tracker (ex.: História, Épico, Bug)'),
        text: z.string().min(1).describe('O texto da pessoa, exatamente como veio'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ title, type, text: body }) =>
      guarded(async () => {
        const { store } = await context(deps);
        const item = await createLocalItem(store, { title, type, text: body, at: new Date().toISOString() });
        return { content: text(`Item criado no board com a chave ${item.id} (${type}): ${title}. Use esta chave na estação.`) };
      }),
  );

  server.registerTool(
    'get_item',
    {
      title: 'Ler um item do board',
      description: 'Lê um item do board local pela chave (local-<n>, ou a chave dele num destino): título, tipo, texto, estado e escritas da fábrica. É a leitura que a estação usa para itens criados no board.',
      inputSchema: { item: z.string().min(1).describe('Chave local (local-<n>), id do item ou chave num destino') },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ item }) =>
      guarded(async () => {
        const { store } = await context(deps);
        const found = await findItem(store, item);
        if (!found) return { content: text(`O board não tem o item ${item}.`), isError: true };
        return { content: text(itemDetailText(toCard(found, true))) };
      }),
  );

  server.registerTool(
    VERDICT_TOOL,
    {
      title: 'Dar o veredito da inspeção',
      description:
        'Só para o subagente inspetor da estação: registra o veredito da inspeção, uma vez por inspeção. code é APPROVED (o lote passou em todas as checagens) ou REJECTED (alguma falhou); reasons traz o relatório, um item por checagem (em REJECTED, ao menos o motivo de cada checagem que falhou). Devolve o texto do veredito, com a primeira linha montada pela fábrica a partir do código. Não grava nada.',
      inputSchema: {
        code: z.enum(VERDICT_CODES).describe('APPROVED ou REJECTED'),
        reasons: z.array(z.string()).default([]).describe('O relatório: um item por checagem; em REJECTED, o motivo de cada uma que falhou'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ code, reasons }) => {
      try {
        return { content: text(verdictText(code, reasons)) };
      } catch (e) {
        if (e instanceof VerdictError) return { content: text(`O veredito não foi aceito: ${e.message}.`), isError: true };
        throw e;
      }
    },
  );

  registerAppResource(server, 'Board da fábrica', BOARD_UI_URI, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: BOARD_UI_URI, mimeType: RESOURCE_MIME_TYPE, text: html }],
  }));

  return server;
}

/** `board.mjs serve`: o Claude Code inicia o servidor na raiz do projeto (R6). */
export async function serve(): Promise<void> {
  const server = createBoardServer({ root: projectRoot() });
  await server.connect(new StdioServerTransport());
}
