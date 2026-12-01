import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAKE_GITHUB_TOKEN } from '../testing/fixtures.js';
import { Diagnostics } from './diagnostics.js';
import { parseLocalConfig } from './local-config.js';

test('arquivo ausente ou vazio vale como configuração vazia', () => {
  const d = new Diagnostics();
  assert.deepEqual(parseLocalConfig(undefined, d), {});
  assert.deepEqual(parseLocalConfig('', d), {});
  assert.deepEqual(d.errors, []);
});

test('lê person, role e limits.enforce', () => {
  const d = new Diagnostics();
  assert.deepEqual(parseLocalConfig('person: "Ana Souza"\nrole: reader\nlimits:\n  enforce: false\n', d), {
    person: 'Ana Souza',
    role: 'reader',
    limits: { enforce: false },
  });
  assert.deepEqual(d.errors, []);
  assert.deepEqual(parseLocalConfig('limits: {}\n', d), { limits: {} });
});

test('recusa papel desconhecido, enforce que não é booleano, campo a mais e segredo', () => {
  const d = new Diagnostics();
  parseLocalConfig(`role: admin\nlimits: { enforce: "no" }\ntoken: ${FAKE_GITHUB_TOKEN}\n`, d);
  assert.deepEqual(d.errors.map((e) => `${e.field}:${e.code}`).sort(), [
    'limits.enforce:tipo-invalido',
    'role:valor-invalido',
    'token:campo-desconhecido',
    'token:segredo',
  ]);
});

test('sintaxe inválida e raiz que não é mapa', () => {
  const d = new Diagnostics();
  assert.deepEqual(parseLocalConfig('a: [x\n', d), {});
  assert.deepEqual(parseLocalConfig('- x\n', d), {});
  assert.deepEqual(d.errors.map((e) => e.code), ['sintaxe', 'tipo-invalido']);
});
