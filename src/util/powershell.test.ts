import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidates, powershell } from './powershell.js';

test('no Windows, o Windows PowerShell 5.1 do instalador vem antes do pwsh', () => {
  assert.deepEqual(candidates('win32'), ['powershell.exe', 'pwsh']);
  assert.deepEqual(candidates('linux'), ['pwsh']);
  if (process.platform === 'win32') assert.equal(powershell(), 'powershell.exe', 'é o motor que roda o instalador');
});
