import { translator } from './locale.js';

/**
 * What the parser of the restricted HTML says. Apart from `lote.ts`, because the board's screen uses this
 * parser in the browser and never reads the envelope.
 */
export const en = {
  'lote.html.accepted': 'accepted: {tags}; attributes only href on a (http or https) and class="language-<name>" on the code inside pre; entities {entities}',
  'lote.html.entity': 'entity not accepted: {entity}; {accepted}',
  'lote.html.attrMalformed': 'malformed attribute in {raw}; {accepted}',
  'lote.html.comment': 'HTML comments are not accepted; {accepted}',
  'lote.html.looseLt': '"<" outside a tag: write &lt;; {accepted}',
  'lote.html.tag': 'markup not accepted: <{tag}>; {accepted}',
  'lote.html.closeAttrs': 'closing tag with attributes: {raw}',
  'lote.html.unclosed': 'the HTML ended before a tag was closed',
  'lote.html.attrOn': 'attribute not accepted on <{tag}>: {names}; {accepted}',
  'lote.html.expectedClose': 'expected </{tag}> to close the tag from line {line}, found {found}',
  'lote.html.textWord': 'text',
  'lote.html.looseText': 'loose text outside a block: use <p>; "{text}"',
  'lote.html.closeWithoutOpen': 'closing tag without an opening one: {raw}',
  'lote.html.notDirect': '<{tag}> cannot sit directly in the field: use it inside a block (p, h1-h3, ul, ol, pre, table)',
  'lote.html.notInside': '<{tag}> cannot sit inside <{parent}>',
  'lote.html.href': '<a> needs an href with http:// or https://',
  'lote.html.nestedLink': 'a link inside a link is not accepted',
  'lote.html.onlyText': '<{tag}> accepts only text; found {raw}',
  'lote.html.onlyLi': '<{tag}> accepts only <li>; found {found}',
  'lote.html.afterSublist': 'after a list inside <li>, only another list or </li> fits',
  'lote.html.preCode': '<pre> accepts a single <code> inside',
  'lote.html.codeAttr': 'attribute not accepted on <code>: {names}',
  'lote.html.codeClass': 'the class of <code> must be language-<name>: {cls}',
  'lote.html.tableChildren': '<table> accepts only thead, tbody and tr; found {found}',
  'lote.html.onlyTr': '<{tag}> accepts only <tr>',
  'lote.html.trCells': '<tr> accepts only <th> and <td>',
  'lote.html.headOnlyTh': 'the table header accepts only <th>',
  'lote.html.thInBody': '<th> only fits in the header row (in <thead> or in a first row with only <th>); in the body, use <td>',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'lote.html.accepted': 'aceitas: {tags}; atributos só href em a (http ou https) e class="language-<nome>" no code dentro de pre; entidades {entities}',
  'lote.html.entity': 'entidade não aceita: {entity}; {accepted}',
  'lote.html.attrMalformed': 'atributo malformado em {raw}; {accepted}',
  'lote.html.comment': 'comentário HTML não é aceito; {accepted}',
  'lote.html.looseLt': '"<" fora de uma tag: escreva &lt;; {accepted}',
  'lote.html.tag': 'marcação não aceita: <{tag}>; {accepted}',
  'lote.html.closeAttrs': 'tag de fechamento com atributos: {raw}',
  'lote.html.unclosed': 'o HTML terminou antes de fechar uma tag',
  'lote.html.attrOn': 'atributo não aceito em <{tag}>: {names}; {accepted}',
  'lote.html.expectedClose': 'esperava </{tag}> para fechar a tag da linha {line}, encontrou {found}',
  'lote.html.textWord': 'texto',
  'lote.html.looseText': 'texto solto fora de bloco: use <p>; "{text}"',
  'lote.html.closeWithoutOpen': 'fechamento sem abertura: {raw}',
  'lote.html.notDirect': '<{tag}> não pode ficar direto no campo: use dentro de um bloco (p, h1-h3, ul, ol, pre, table)',
  'lote.html.notInside': '<{tag}> não pode ficar dentro de <{parent}>',
  'lote.html.href': '<a> precisa de href com http:// ou https://',
  'lote.html.nestedLink': 'link dentro de link não é aceito',
  'lote.html.onlyText': '<{tag}> aceita só texto; encontrou {raw}',
  'lote.html.onlyLi': '<{tag}> aceita só <li>; encontrou {found}',
  'lote.html.afterSublist': 'depois de uma lista dentro de <li>, só cabe outra lista ou </li>',
  'lote.html.preCode': '<pre> aceita só um <code> dentro',
  'lote.html.codeAttr': 'atributo não aceito em <code>: {names}',
  'lote.html.codeClass': 'class do <code> precisa ser language-<nome>: {cls}',
  'lote.html.tableChildren': '<table> aceita só thead, tbody e tr; encontrou {found}',
  'lote.html.onlyTr': '<{tag}> aceita só <tr>',
  'lote.html.trCells': '<tr> aceita só <th> e <td>',
  'lote.html.headOnlyTh': 'o cabeçalho da tabela aceita só <th>',
  'lote.html.thInBody': '<th> só cabe na linha de cabeçalho (no <thead> ou numa primeira linha só com <th>); no corpo, use <td>',
};

/** The `t` of this area only. */
export const tLoteHtml = /* @__PURE__ */ translator(en, ptBR);
