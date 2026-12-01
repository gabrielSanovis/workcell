import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillParams, lineDiff, stableJson } from './text.js';

test('parâmetros preenchidos; chave que não é parâmetro fica', () => {
  assert.equal(fillParams('até {n} perguntas, {x} e {{codigo}}', { n: 3 }), 'até 3 perguntas, {x} e {{codigo}}');
});

test('JSON estável: chaves em ordem em todos os níveis', () => {
  assert.equal(stableJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } }), '{\n  "a": {\n    "c": null,\n    "d": [\n      {\n        "y": 2,\n        "z": 1\n      }\n    ]\n  },\n  "b": 1\n}\n');
});

test('diferença por linha com contexto', () => {
  const before = 'a\nb\nc\nd\ne\nf\ng\n';
  const after = 'a\nb\nC\nd\ne\nf\ng\nh\n';
  assert.equal(lineDiff(before, after), '    b\n  - c\n  + C\n    d\n  …\n    g\n  + h\n    \n');
  assert.equal(lineDiff('x\n', 'x\n'), '');
  assert.equal(lineDiff('', 'novo\n'), '  + novo\n    \n');
  assert.match(lineDiff('a\nb', 'b\na', 1), /omitida/);
});
