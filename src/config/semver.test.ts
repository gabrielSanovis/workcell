import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, isValidRange, parseVersion, satisfies } from './semver.js';

test('versão: só MAJOR.MINOR.PATCH, sem zero à esquerda', () => {
  assert.deepEqual(parseVersion('1.20.3'), [1, 20, 3]);
  for (const bad of ['01.0.0', '1.0', '1.0.0-beta', 'v1.0.0', '']) assert.equal(parseVersion(bad), undefined, bad);
  assert.equal(compareVersions([1, 2, 3], [1, 10, 0]), -1);
  assert.equal(compareVersions([2, 0, 0], [1, 99, 99]), 1);
});

test('faixa: comparadores separados por espaço, todos valendo', () => {
  assert.equal(isValidRange('>=0.1.0 <1.0.0'), true);
  assert.equal(isValidRange('>=0.1 <1.0.0'), false);
  assert.equal(isValidRange('^1.0.0'), false);
  assert.equal(satisfies('0.2.0', '>=0.1.0 <1.0.0'), true);
  assert.equal(satisfies('1.0.0', '>=0.1.0 <1.0.0'), false);
  assert.equal(satisfies('0.1.0', '0.1.0'), true);
  assert.equal(satisfies('0.1.0', 'faixa inválida'), false);
  assert.equal(satisfies('01.0.0', '>=0.0.0'), false);
});
