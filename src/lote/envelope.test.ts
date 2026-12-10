import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseLote } from './envelope.js';
import { LoteError } from './html.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

const LOTE = `Texto da estação antes do lote.
<<<LOTE
<write op="update_issue" issue="DEMO-123">
  <field name="summary">  Título   em texto puro </field>
  <field name="description">
    <h2>Problema</h2>
    <p>Texto.</p>
  </field>
</write>
<write op="create_subtask" parent="DEMO-123" ref="t1">
  <field name="summary">Fatia 1</field>
  <field name="labels">factory, mvp ,</field>
</write>
<write op="create_subtask" parent="DEMO-123" ref="t2">
  <field name="summary">Fatia 2</field>
</write>
<write op="link_issues" type="Blocks" from="t1" to="t2" />
<write op="transition_issue" issue="DEMO-123" state="specified" />
LOTE>>>
Depois do lote.`;

function rejects(text: string, message: RegExp, line?: number) {
  assert.throws(
    () => parseLote(text),
    (e: unknown) => {
      assert.ok(e instanceof LoteError, String(e));
      assert.match(e.message, message);
      if (line !== undefined) assert.equal(e.line, line, e.message);
      return true;
    },
  );
}

const wrap = (body: string) => `<<<LOTE\n${body}\nLOTE>>>`;

test('lê as escritas em ordem, com atributos e campos', () => {
  const { writes } = parseLote(LOTE);
  assert.deepEqual(
    writes.map((w) => [w.op, w.attrs, w.line]),
    [
      ['update_issue', { issue: 'DEMO-123' }, 3],
      ['create_subtask', { parent: 'DEMO-123', ref: 't1' }, 10],
      ['create_subtask', { parent: 'DEMO-123', ref: 't2' }, 14],
      ['link_issues', { type: 'Blocks', from: 't1', to: 't2' }, 17],
      ['transition_issue', { issue: 'DEMO-123', state: 'specified' }, 18],
    ],
  );
  assert.deepEqual(writes[0]!.fields[0], { name: 'summary', kind: 'text', text: 'Título em texto puro' });
  assert.equal(writes[0]!.fields[1]!.kind, 'html');
  assert.deepEqual(writes[1]!.fields[1], { name: 'labels', kind: 'list', items: ['factory', 'mvp'] });
});

test('o erro de HTML dentro de um campo aponta a linha do lote', () => {
  rejects(wrap('<write op="add_comment" issue="DEMO-1">\n<field name="comment">\n<p>ok</p>\n<div>x</div>\n</field>\n</write>'), /<div>/, 5);
});

test('recusa op desconhecida e campo ou atributo fora da escrita', () => {
  rejects(wrap('<write op="delete_issue" issue="DEMO-1" />'), /op="delete_issue" não existe/);
  rejects(wrap('<write op="update_issue" issue="DEMO-1" assignee="x" />'), /atributo assignee não é aceito/);
  rejects(wrap('<write op="update_issue" issue="DEMO-1"><field name="priority">x</field></write>'), /campo priority não é aceito/);
  rejects(wrap('<write op="add_comment" issue="DEMO-1" />'), /precisa do campo comment/);
  rejects(wrap('<write op="transition_issue" issue="DEMO-1" />'), /precisa do atributo state/);
});

test('ref usada antes de ser criada é recusada', () => {
  rejects(wrap('<write op="link_issues" type="Blocks" from="t1" to="DEMO-2" />'), /ref t1 é usada antes de ser criada/);
  rejects(wrap('<write op="create_subtask" parent="DEMO-1" ref="t1"><field name="summary">a</field></write>\n<write op="create_subtask" parent="DEMO-1" ref="t1"><field name="summary">b</field></write>'), /já foi criada/);
});

test('texto puro não aceita marcação; texto fora de write é recusado', () => {
  rejects(wrap('<write op="update_issue" issue="DEMO-1"><field name="summary"><b>x</b></field></write>'), /texto puro/);
  rejects(wrap('solto\n<write op="add_comment" issue="DEMO-1"><field name="comment"><p>a</p></field></write>'), /fora de <write>/);
  rejects(wrap(''), /nenhuma escrita/);
  rejects('<<<LOTE\n<write op="add_comment" issue="A-1"><field name="comment"><p>a</p></field></write>', /LOTE>>>/);
});

test('recusa um segundo <<<LOTE no mesmo texto, com a linha dele', () => {
  const second = `${LOTE}\n<<<LOTE\n<write op="add_comment" issue="DEMO-1"><field name="comment"><p>x</p></field></write>\nLOTE>>>`;
  rejects(second, /mais de um <<<LOTE/, 21);
});
