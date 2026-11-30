import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { parseHtml, type Block, type Inline } from '../../lote/html.js';
import { TARGET_STATUSES, type TargetStatus } from '../items.js';
import { emptyText, STATUS_LABEL, type BoardData, type Card, type CardWrite } from '../view.js';
import { approveLine, byColumn, copyBlock, detailRequest, formatDate, isHtml, openTargetNames, openTargets, rereadRequest, revokeLine, safeHref, syncedLine, uploadRequest, visibleCards, type ScreenFilter } from './model.js';

type McpUiHostContext = ReturnType<App['getHostContext']>;

/**
 * Tela do board (MCP App). Ela só mostra o que chega no resultado de `open_board` e não chama
 * ferramenta nenhuma: na aba Code a chamada da tela ao servidor não chega (R1, R10). Os botões
 * escrevem um pedido na caixa de entrada da pessoa, que decide enviar. Todo texto vai por
 * `textContent`: nada do board vira HTML sem passar pelo parser do lote.
 */

const app = new App({ name: 'factory-board', version: '1' });
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let data: BoardData | undefined;
let selected: string | undefined;
const filter: ScreenFilter = { target: '', status: '' };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: { className?: string; text?: string } = {}, ...children: (Node | undefined)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  for (const child of children) if (child) node.append(child);
  return node;
}

function note(text: string): void {
  $('note').textContent = text;
}

// ---- texto do lote: Block[] → DOM, sem innerHTML ----

function inlineNode(node: Inline): Node {
  switch (node.kind) {
    case 'text':
      return document.createTextNode(node.text);
    case 'br':
      return el('br');
    case 'code':
      return el('code', { text: node.text });
    case 'a':
      return linkNode(node.href, node.children);
    default:
      return el(node.kind, {}, ...node.children.map(inlineNode));
  }
}

function linkNode(href: string, children: Inline[]): Node {
  const url = safeHref(href);
  const a = el('a', {}, ...children.map(inlineNode));
  if (url) {
    a.href = url;
    a.addEventListener('click', (e) => {
      e.preventDefault();
      void app.openLink({ url }).catch(() => note(`O Claude não abriu o link ${url}.`));
    });
  }
  return a;
}

function listNode(list: Extract<Block, { kind: 'list' }>): HTMLElement {
  const items = list.items.map((item) => el('li', {}, ...item.inline.map(inlineNode), ...item.lists.map(listNode)));
  return el(list.ordered ? 'ol' : 'ul', {}, ...items);
}

function tableNode(block: Extract<Block, { kind: 'table' }>): HTMLElement {
  const row = (cells: Inline[][], tag: 'th' | 'td') => el('tr', {}, ...cells.map((c) => el(tag, {}, ...c.map(inlineNode))));
  const head = block.head.length ? el('thead', {}, ...block.head.map((r) => row(r, 'th'))) : undefined;
  return el('table', {}, head, el('tbody', {}, ...block.body.map((r) => row(r, 'td'))));
}

function blockNode(block: Block): HTMLElement {
  switch (block.kind) {
    case 'p':
      return el('p', {}, ...block.children.map(inlineNode));
    case 'h':
      return el(`h${block.level}`, {}, ...block.children.map(inlineNode));
    case 'list':
      return listNode(block);
    case 'pre':
      return el('pre', { text: block.text });
    default:
      return tableNode(block);
  }
}

function fieldValue(value: string | string[]): HTMLElement {
  if (Array.isArray(value)) return el('div', { className: 'text', text: value.join(', ') });
  if (!isHtml(value)) return el('div', { className: 'text', text: value });
  try {
    return el('div', { className: 'text' }, ...parseHtml(value).map(blockNode));
  } catch {
    return el('div', { className: 'text origin-text', text: value });
  }
}

// ---- board ----

function chip(target: string, status: TargetStatus): HTMLElement {
  return el('span', { className: `chip s-${status}`, text: `${target}: ${STATUS_LABEL[status]}` });
}

function cardNode(card: Card): HTMLElement {
  const keys = Object.entries(card.keys).map(([t, k]) => el('span', { className: 'key', text: `${t} ${k}` }));
  const statuses = Object.entries(card.targets).map(([t, s]) => chip(t, s));
  const flags = [card.changedAtSource ? 'mudou na origem' : '', card.missingAtSource ? 'não achado na origem' : ''].filter(Boolean);
  const node = el(
    'button',
    { className: `card${card.id === selected ? ' selected' : ''}` },
    el('div', { className: 'title', text: card.title }),
    keys.length ? el('div', { className: 'row' }, ...keys) : undefined,
    statuses.length || flags.length ? el('div', { className: 'row' }, ...statuses, ...flags.map((f) => el('span', { className: 'chip flag', text: f }))) : undefined,
    card.station ? el('div', { className: 'station', text: `última estação: ${card.station}` }) : undefined,
  );
  node.type = 'button';
  node.addEventListener('click', () => {
    selected = card.id;
    render();
  });
  return node;
}

function renderBoard(board: BoardData): void {
  const cards = visibleCards(board, filter);
  const groups = byColumn(board, cards);
  const columns = board.columns.map((c) => {
    const list = groups.get(c.state) ?? [];
    const body = list.length ? list.map(cardNode) : [el('div', { className: 'empty', text: 'nada aqui' })];
    return el('section', { className: 'column' }, el('h2', {}, el('span', { text: c.name }), el('span', { text: String(list.length) })), el('div', { className: 'cards' }, ...body));
  });
  $('board').replaceChildren(...(board.total === 0 && Object.keys(board.filter).length === 0 ? [el('p', { className: 'intro', text: emptyText(board.factory) })] : columns));
}

function option(value: string, label: string, current: string): HTMLOptionElement {
  const o = el('option', { text: label });
  o.value = value;
  o.selected = value === current;
  return o;
}

function renderFilters(board: BoardData): void {
  $('filters').hidden = board.total === 0;
  $<HTMLSelectElement>('target').replaceChildren(option('', 'todos', filter.target), ...board.targets.map((t) => option(t.name, t.displayName, filter.target)));
  $<HTMLSelectElement>('status').replaceChildren(option('', 'todas', filter.status), ...TARGET_STATUSES.map((s) => option(s, STATUS_LABEL[s], filter.status)));
}

function renderHeader(board: BoardData): void {
  $('title').textContent = `Board da fábrica ${board.factory}`;
  const shown = board.total > board.items.length ? ` (mostrando ${board.items.length})` : '';
  const scope = Object.keys(board.filter).length ? ', com filtro' : '';
  $('meta').textContent = `${board.total} ${board.total === 1 ? 'item' : 'itens'}${shown}${scope}${board.readOnly ? ' · só leitura' : ''}`;
  const reread = rereadRequest(visibleCards(board, filter));
  const button = $<HTMLButtonElement>('reread');
  button.hidden = !reread;
  button.onclick = reread ? () => void send(reread, 'O pedido está na sua caixa de entrada: envie para o Claude reler na origem.') : null;
}

// ---- detalhe ----

function sourceList(card: Card): HTMLElement | undefined {
  const s = card.source;
  if (!s) return undefined;
  const rows: [string, string | undefined][] = [
    ['origem', `${s.name} ${s.key}`],
    ['tipo', s.type],
    ['status', s.status],
    ['atualizada', s.updated ? formatDate(s.updated) : undefined],
    ['lida em', formatDate(s.readAt)],
  ];
  return el('dl', {}, ...rows.filter(([, v]) => v).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
}

function writeNode(write: CardWrite): HTMLElement {
  const targets = Object.entries(write.targets).map(([t, s]) => el('span', { className: `chip s-${s.status}`, text: `${t}: ${STATUS_LABEL[s.status]}${s.key ? ` ${s.key}` : ''}${s.reason ? ` (${s.reason})` : ''}` }));
  const fields = Object.entries(write.html ?? {}).map(([name, value]) => el('div', { className: 'field' }, el('div', { className: 'label', text: name }), fieldValue(value)));
  return el(
    'div',
    { className: 'write' },
    el('div', { text: `${formatDate(write.at)} · ${write.station} · ${write.op}` }),
    el('div', { className: 'stamp', text: write.stamp }),
    el('div', { className: 'row' }, ...targets),
    ...fields,
  );
}

/**
 * Põe a mensagem na caixa de entrada da pessoa, que decide enviar (R1, R10). O host recusa se o clique
 * não for recente ou se outro pedido já usou o mesmo clique: a tela diz e pede outro clique.
 */
async function send(text: string, sent: string): Promise<void> {
  try {
    const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
    if (result.isError) note('O Claude não aceitou a mensagem agora. Clique de novo daqui a alguns segundos.');
    else note(sent);
  } catch (e) {
    note(`O Claude não aceitou a mensagem (${(e as Error).message}). Clique de novo daqui a alguns segundos.`);
  }
}

const askDetail = (card: Card) => send(detailRequest(card), 'O pedido está na sua caixa de entrada: envie para abrir o detalhe.');

function action(text: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { text });
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** O que falta subir para um destino: o texto convertido (no detalhe) e as ações da pessoa. */
function targetNodes(card: Card, target: string, board: BoardData): HTMLElement[] {
  const name = board.targets.find((t) => t.name === target)?.displayName ?? target;
  const open = openTargets(card, target);
  const texts = open.flatMap((tw) => Object.entries(tw.fields ?? {}).map(([field, value]) => el('div', { className: 'field' }, el('div', { className: 'label', text: field }), el('div', { className: 'origin-text', text: Array.isArray(value) ? value.join(', ') : value }))));
  const line = approveLine(card, target);
  const buttons = [
    line ? action(`Aprovar para ${name}`, () => void send(line, 'O aval está na sua caixa de entrada: envie para gravar. Ele vale enquanto o texto não mudar.')) : undefined,
    open.some((tw) => tw.approved) ? action('Retirar aval', () => void send(revokeLine(card, target), 'O pedido está na sua caixa de entrada: envie para retirar o aval.')) : undefined,
    action(`Subir para ${name}`, () => void send(uploadRequest(card, target), 'O pedido está na sua caixa de entrada: envie para o Claude subir.')),
  ];
  const approved = open.some((tw) => tw.approved) ? ' · com aval do board' : '';
  const hint = line ? [] : [el('p', { className: 'empty', text: 'Para aprovar, copiar ou informar a chave aqui, veja antes o texto das escritas.' })];
  return [el('h4', { text: `A subir para ${name} (${open.length})${approved}` }), ...texts, ...hint, el('div', { className: 'row' }, ...buttons), ...manualNodes(card, target, name)];
}

/** Sincronização à mão (FR-032, FR-033): copiar o texto com o carimbo e informar a chave criada lá. */
function manualNodes(card: Card, target: string, name: string): HTMLElement[] {
  const block = copyBlock(card, target);
  if (!block) return [];
  const area = el('textarea', { className: 'origin-text' });
  area.value = block;
  area.readOnly = true;
  area.rows = 6;
  area.style.width = '100%';
  area.hidden = true;
  const copy = action('Copiar texto', () => {
    // A cópia direta pode ser bloqueada pela tela isolada: aí o texto aparece selecionado para Ctrl+C.
    navigator.clipboard.writeText(block).then(
      () => note(`Texto copiado. Cole no ${name}, depois informe a chave aqui.`),
      () => {
        area.hidden = false;
        area.select();
        note('A tela não pôde copiar sozinha: o texto está selecionado abaixo, use Ctrl+C.');
      },
    );
  });
  const key = el('input');
  key.placeholder = `chave no ${name}`;
  key.size = 16;
  const inform = action('Informar chave', () => {
    const syncLine = syncedLine(card, target, key.value);
    if (!syncLine) {
      note(`Escreva a chave do ${name} (sem espaço) antes de informar.`);
      return;
    }
    void send(syncLine, 'A linha está na sua caixa de entrada: envie para o board marcar como sincronizado à mão.');
  });
  return [el('div', { className: 'row' }, copy, key, inform), area];
}

function historyNodes(card: Card): HTMLElement[] {
  if (card.writes.length === 0) return [el('p', { className: 'empty', text: 'Nenhuma escrita da fábrica neste item.' })];
  const writes = card.writes.map(writeNode);
  if (card.writes.some((w) => w.html)) return writes;
  const more = el('button', { text: 'Ver o texto das escritas' });
  more.type = 'button';
  more.addEventListener('click', () => void askDetail(card));
  return [...writes, el('div', { className: 'row' }, more)];
}

function renderDetail(board: BoardData): void {
  const section = $('detail');
  const card = board.items.find((c) => c.id === selected);
  section.hidden = !card;
  if (!card) return;
  const close = el('button', { text: 'Fechar' });
  close.type = 'button';
  close.addEventListener('click', () => {
    selected = undefined;
    render();
  });
  const description = card.source?.description ? [el('h4', { text: 'Texto na origem' }), el('div', { className: 'origin-text', text: card.source.description })] : [];
  section.replaceChildren(
    el('div', { className: 'detail-head' }, el('h3', { text: card.title }), close),
    el('div', { className: 'key', text: card.id }),
    sourceList(card) ?? el('p', { className: 'empty', text: 'Item criado pela fábrica, sem origem.' }),
    ...description,
    ...openTargetNames(card).flatMap((t) => targetNodes(card, t, board)),
    el('h4', { text: 'Histórico' }),
    ...historyNodes(card),
  );
}

function render(): void {
  if (!data) return;
  renderHeader(data);
  renderFilters(data);
  renderBoard(data);
  renderDetail(data);
}

function applyContext(ctx: McpUiHostContext | undefined): void {
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx?.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

app.ontoolresult = (result) => {
  const content = result.structuredContent as BoardData | undefined;
  if (!content || !Array.isArray(content.items)) {
    const first = result.content?.[0];
    $('meta').textContent = first && first.type === 'text' ? first.text : 'O board não mandou dados.';
    return;
  }
  data = content;
  selected = content.filter.item !== undefined ? content.items[0]?.id : undefined;
  render();
};
app.onhostcontextchanged = applyContext;

$<HTMLSelectElement>('target').addEventListener('change', (e) => {
  filter.target = (e.target as HTMLSelectElement).value;
  render();
});
$<HTMLSelectElement>('status').addEventListener('change', (e) => {
  filter.status = (e.target as HTMLSelectElement).value as ScreenFilter['status'];
  render();
});

await app.connect();
applyContext(app.getHostContext());
