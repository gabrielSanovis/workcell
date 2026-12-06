import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Diagnostics, FORMAT_VERSION } from './diagnostics.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

test('um erro carrega arquivo, campo, código e mensagem; avisos ficam à parte', () => {
  const d = new Diagnostics();
  d.error('factory/factory.yaml', 'stations.revisao-ux', 'estacao-desconhecida', 'a estação não existe');
  d.warn('factory/factory.yaml', 'stations.tickets', 'estacao-depreciada', 'será removida na 2.0.0');
  assert.equal(d.ok, false);
  assert.deepEqual(d.errors, [
    { file: 'factory/factory.yaml', field: 'stations.revisao-ux', code: 'estacao-desconhecida', message: 'a estação não existe' },
  ]);
  assert.equal(d.warnings.length, 1);
  assert.equal(d.has('estacao-desconhecida'), true);
  assert.equal(d.has('outro'), false);
});

test('só avisos não reprovam', () => {
  const d = new Diagnostics();
  d.warn('a', 'b', 'c', 'd');
  assert.equal(d.ok, true);
});

test('texto aponta arquivo e campo e recua as linhas seguintes da mensagem', () => {
  const d = new Diagnostics();
  d.error('factory/factory.yaml', 'stations.revisao-ux', 'x', 'a estação não existe no preset\nPara mudar as estações: peça a quem mantém o preset.');
  d.error('factory/factory.yaml', '', 'y', 'arquivo ausente');
  d.warn('factory/factory.yaml', 'stations.tickets', 'z', 'depreciada');
  assert.equal(
    d.toText(),
    'factory/factory.yaml: stations.revisao-ux: a estação não existe no preset\n' +
      '  Para mudar as estações: peça a quem mantém o preset.\n' +
      'factory/factory.yaml: arquivo ausente\n' +
      'aviso: factory/factory.yaml: stations.tickets: depreciada\n',
  );
});

test('texto sem arquivo nem campo não deixa ": " sobrando', () => {
  const d = new Diagnostics();
  d.error('', '', 'x', 'sem lugar');
  d.warn('', '', 'y', 'aviso geral');
  assert.equal(d.toText(), 'sem lugar\naviso: aviso geral\n');
});

test('JSON tem formatVersion 1, ok, errors e warnings e aceita campos a mais', () => {
  const d = new Diagnostics();
  d.error('f', 'c', 'k', 'm');
  assert.equal(FORMAT_VERSION, 1);
  assert.deepEqual(d.toJson({ changes: [] }), {
    formatVersion: 1,
    ok: false,
    errors: [{ file: 'f', field: 'c', code: 'k', message: 'm' }],
    warnings: [],
    changes: [],
  });
});
