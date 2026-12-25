import { App, applyDocumentTheme, applyHostFonts, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { tBoardBoth } from '../../i18n/board-both.js';
import { tBoardUi, type en as UiMessages } from '../../i18n/board-ui.js';
import { isLocale, setLocale } from '../../i18n/locale.js';
import { parseHtml, type Block, type Inline } from '../../lote/html.js';
import { waitingLabel } from '../approval-state.js';
import { TARGET_STATUSES, type TargetStatus } from '../items.js';
import { emptyText, statusLabel, type BoardData, type Card, type CardWrite } from '../view.js';
import { approvalNotes, approveLabel, approveLine, byColumn, canWithdraw, checksLabel, copyBlock, detailRequest, formatDate, isApproved, isHtml, openTargetNames, openTargets, pullRequestLabel, rereadRequest, revokeLine, safeHref, shortSha, syncedLine, uploadRequest, visibleCards, waitingLines, type ScreenFilter } from './model.js';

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

/**
 * O idioma da tela (issue #52): o servidor manda a página com o `lang` do board, e o resultado de
 * `open_board` traz o `locale`. Os textos fixos da página têm `data-t` com a chave; sem idioma
 * conhecido, o português, como o board de um manifest antigo.
 */
function applyLocale(locale: unknown): void {
  const chosen = isLocale(locale) ? locale : 'pt-BR';
  setLocale(chosen);
  document.documentElement.lang = chosen;
  for (const node of document.querySelectorAll<HTMLElement>('[data-t]')) node.textContent = tBoardUi(node.dataset.t as keyof typeof UiMessages);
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
      void app.openLink({ url }).catch(() => note(tBoardUi('boardUi.linkFailed', { url })));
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
  return el('span', { className: `chip s-${status}`, text: `${target}: ${statusLabel(status)}` });
}

/** The lines still to confirm, beside the status of the target. */
const waitingChips = (card: Card, target: string): HTMLElement[] => waitingLines(card, target).map((w) => el('span', { className: 'chip waiting', text: `${target}: ${waitingLabel(w)}` }));

/** The branch, the pull request and the checks. The names came from the forge: they go as text. */
function codeRow({ code }: Card): HTMLElement | undefined {
  if (!code) return undefined;
  const { pullRequest: pr, checks } = code;
  return el(
    'div',
    { className: 'row' },
    el('span', { className: 'key', text: code.branch }),
    pr ? el('span', { className: `chip pr-${pr.state}`, text: pullRequestLabel(pr) }) : undefined,
    checks ? el('span', { className: `chip c-${checks.state}`, text: checksLabel(checks) }) : undefined,
  );
}

function cardNode(card: Card): HTMLElement {
  const keys = Object.entries(card.keys).map(([t, k]) => el('span', { className: 'key', text: `${t} ${k}` }));
  const statuses = Object.entries(card.targets).flatMap(([t, s]) => [chip(t, s), ...waitingChips(card, t)]);
  const flags = [card.changedAtSource ? tBoardUi('boardUi.changedAtSource') : '', card.missingAtSource ? tBoardUi('boardUi.missingAtSource') : ''].filter(Boolean);
  const node = el(
    'button',
    { className: `card${card.id === selected ? ' selected' : ''}` },
    el('div', { className: 'title', text: card.title }),
    keys.length ? el('div', { className: 'row' }, ...keys) : undefined,
    codeRow(card),
    statuses.length || flags.length ? el('div', { className: 'row' }, ...statuses, ...flags.map((f) => el('span', { className: 'chip flag', text: f }))) : undefined,
    card.station ? el('div', { className: 'station', text: tBoardUi('boardUi.lastStation', { station: card.station }) }) : undefined,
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
    const body = list.length ? list.map(cardNode) : [el('div', { className: 'empty', text: tBoardUi('boardUi.emptyColumn') })];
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
  $<HTMLSelectElement>('target').replaceChildren(option('', tBoardUi('boardUi.allTargets'), filter.target), ...board.targets.map((t) => option(t.name, t.displayName, filter.target)));
  $<HTMLSelectElement>('status').replaceChildren(option('', tBoardUi('boardUi.allStatuses'), filter.status), ...TARGET_STATUSES.map((s) => option(s, statusLabel(s), filter.status)));
}

function renderHeader(board: BoardData): void {
  $('title').textContent = tBoardUi('boardUi.titleOf', { factory: board.factory });
  const parts = {
    total: board.total,
    shown: board.total > board.items.length ? tBoardUi('boardUi.shown', { count: board.items.length }) : '',
    scope: Object.keys(board.filter).length ? tBoardUi('boardUi.filtered') : '',
    readOnly: board.readOnly ? tBoardUi('boardUi.readOnly') : '',
  };
  $('meta').textContent = tBoardUi(board.total === 1 ? 'boardUi.metaOne' : 'boardUi.metaMany', parts);
  const reread = rereadRequest(visibleCards(board, filter));
  const button = $<HTMLButtonElement>('reread');
  button.hidden = !reread;
  button.onclick = reread ? () => void send(reread, tBoardUi('boardUi.rereadSent')) : null;
}

// ---- detalhe ----

function sourceList(card: Card): HTMLElement | undefined {
  const s = card.source;
  if (!s) return undefined;
  const rows: [string, string | undefined][] = [
    [tBoardUi('boardUi.row.source'), `${s.name} ${s.key}`],
    [tBoardUi('boardUi.row.type'), s.type],
    [tBoardUi('boardUi.row.status'), s.status],
    [tBoardUi('boardUi.row.updated'), s.updated ? formatDate(s.updated) : undefined],
    [tBoardUi('boardUi.row.readAt'), formatDate(s.readAt)],
  ];
  return el('dl', {}, ...rows.filter(([, v]) => v).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
}

/** The branch and the pull request in the detail, with the factory's commits. */
function codeNodes({ code }: Card): HTMLElement[] {
  if (!code) return [];
  const { pullRequest: pr, checks, commits = [] } = code;
  const rows: [string, Node | undefined][] = [
    [tBoardUi('boardUi.row.branch'), document.createTextNode(`${code.branch}${code.base === undefined ? '' : ` → ${code.base}`}`)],
    [tBoardUi('boardUi.row.pullRequest'), pr && linkNode(pr.url, [{ kind: 'text', text: `${pullRequestLabel(pr)} ${pr.title ?? ''}` }])],
    [tBoardUi('boardUi.row.checks'), checks && document.createTextNode([checksLabel(checks), ...checks.failing].join(' · '))],
  ];
  const list = rows.flatMap(([label, value]) => (value ? [el('dt', { text: label }), el('dd', {}, value)] : []));
  const lines = commits.map((c) => el('div', {}, el('span', { className: 'key', text: `${shortSha(c.sha)} ` }), el('span', { text: `${c.subject} · ${c.station} · ${formatDate(c.at)}` })));
  return [el('h4', { text: tBoardUi('boardUi.code') }), el('dl', {}, ...list), ...lines];
}

function writeNode(write: CardWrite): HTMLElement {
  const targets = Object.entries(write.targets).map(([t, s]) => el('span', { className: `chip s-${s.status}`, text: `${t}: ${statusLabel(s.status)}${s.key ? ` ${s.key}` : ''}${s.reason ? ` (${s.reason})` : ''}` }));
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
    if (result.isError) note(tBoardUi('boardUi.sendRefused'));
    else note(sent);
  } catch (e) {
    note(tBoardUi('boardUi.sendFailed', { error: (e as Error).message }));
  }
}

const askDetail = (card: Card) => send(detailRequest(card), tBoardUi('boardUi.detailSent'));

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
    line ? action(approveLabel(card, target, name), () => void send(line, tBoardUi('boardUi.approveSent'))) : undefined,
    canWithdraw(card, target) ? action(tBoardUi('boardUi.revoke'), () => void send(revokeLine(card, target), tBoardUi('boardUi.revokeSent'))) : undefined,
    action(tBoardUi('boardUi.uploadTo', { target: name }), () => void send(uploadRequest(card, target), tBoardUi('boardUi.uploadSent'))),
  ];
  const approved = isApproved(card, target) ? ` · ${tBoardBoth('boardUi.approved')}` : '';
  const notes = approvalNotes(card, target).map((text) => el('p', { className: 'waiting', text }));
  const hint = line ? [] : [el('p', { className: 'empty', text: tBoardUi('boardUi.seeTextFirst') })];
  return [el('h4', { text: tBoardUi('boardUi.pendingFor', { target: name, count: open.length, approved }) }), ...notes, ...texts, ...hint, el('div', { className: 'row' }, ...buttons), ...manualNodes(card, target, name)];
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
  const copy = action(tBoardUi('boardUi.copy'), () => {
    // A cópia direta pode ser bloqueada pela tela isolada: aí o texto aparece selecionado para Ctrl+C.
    navigator.clipboard.writeText(block).then(
      () => note(tBoardUi('boardUi.copied', { target: name })),
      () => {
        area.hidden = false;
        area.select();
        note(tBoardUi('boardUi.copyFailed'));
      },
    );
  });
  const key = el('input');
  key.placeholder = tBoardUi('boardUi.keyPlaceholder', { target: name });
  key.size = 16;
  const inform = action(tBoardUi('boardUi.informKey'), () => {
    const syncLine = syncedLine(card, target, key.value);
    if (!syncLine) {
      note(tBoardUi('boardUi.keyMissing', { target: name }));
      return;
    }
    void send(syncLine, tBoardUi('boardUi.syncedSent'));
  });
  return [el('div', { className: 'row' }, copy, key, inform), area];
}

function historyNodes(card: Card): HTMLElement[] {
  if (card.writes.length === 0) return [el('p', { className: 'empty', text: tBoardUi('boardUi.noWrites') })];
  const writes = card.writes.map(writeNode);
  if (card.writes.some((w) => w.html)) return writes;
  const more = el('button', { text: tBoardUi('boardUi.seeWrites') });
  more.type = 'button';
  more.addEventListener('click', () => void askDetail(card));
  return [...writes, el('div', { className: 'row' }, more)];
}

function renderDetail(board: BoardData): void {
  const section = $('detail');
  const card = board.items.find((c) => c.id === selected);
  section.hidden = !card;
  if (!card) return;
  const close = el('button', { text: tBoardUi('boardUi.close') });
  close.type = 'button';
  close.addEventListener('click', () => {
    selected = undefined;
    render();
  });
  const description = card.source?.description ? [el('h4', { text: tBoardUi('boardUi.originText') }), el('div', { className: 'origin-text', text: card.source.description })] : [];
  section.replaceChildren(
    el('div', { className: 'detail-head' }, el('h3', { text: card.title }), close),
    el('div', { className: 'key', text: card.id }),
    sourceList(card) ?? el('p', { className: 'empty', text: tBoardUi('boardUi.noSource') }),
    ...description,
    ...codeNodes(card),
    ...openTargetNames(card).flatMap((t) => targetNodes(card, t, board)),
    el('h4', { text: tBoardUi('boardUi.history') }),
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
    $('meta').textContent = first && first.type === 'text' ? first.text : tBoardUi('boardUi.noData');
    return;
  }
  applyLocale(content.locale);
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

applyLocale(document.documentElement.lang);
await app.connect();
applyContext(app.getHostContext());
