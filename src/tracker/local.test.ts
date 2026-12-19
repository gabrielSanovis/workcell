import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLote } from '../lote/envelope.js';
import { parseHtml } from '../lote/html.js';
import { local } from './local.js';
import { formatTypes, getAdapter, getFormat, renderField } from './registry.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

test('o board local guarda o HTML normalizado, sem conversão', () => {
  assert.deepEqual(local.renderHtml(parseHtml('<p>\n  a   <em>b</em>\n</p>')), { text: '<p>a <em>b</em></p>' });
  assert.equal(local.formatStamp('carimbo'), '');
});

test('chave de item do board: origem-chave ou new-uuid', () => {
  const key = new RegExp(local.keyPattern);
  assert.match('jira-DEMO-123', key);
  assert.match('new-0f8fad5b-d9cb-469f-a165-70867728950e', key);
  assert.doesNotMatch('DEMO-123', key);
});

test('todo tipo de destino tem padrão de texto; só os externos têm adaptador', () => {
  assert.deepEqual(formatTypes(), ['local', 'jira', 'github']);
  assert.equal(getFormat('local'), local);
  assert.equal(getAdapter('local'), undefined);
  assert.equal(getFormat('trello'), undefined);
});

test('campo do lote no destino: texto, lista ou HTML convertido', () => {
  const [write] = parseLote('<<<LOTE\n<write op="create_issue" type="Decision"><field name="summary">T</field><field name="labels">a, b</field><field name="description"><p>x &amp; <strong>y</strong></p></field></write>\nLOTE>>>').writes;
  const jiraFormat = getFormat('jira')!;
  assert.deepEqual(
    write!.fields.map((f) => renderField(jiraFormat, f)),
    [{ text: 'T' }, { items: ['a', 'b'] }, { text: 'x & **y**' }],
  );
});
