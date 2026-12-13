import assert from 'node:assert/strict';
import { test } from 'node:test';
import { candidates, powershell } from './powershell.js';

test('on Windows, the installer\'s Windows PowerShell 5.1 comes before pwsh', () => {
  assert.deepEqual(candidates('win32'), ['powershell.exe', 'pwsh']);
  assert.deepEqual(candidates('linux'), ['pwsh']);
  if (process.platform === 'win32') assert.equal(powershell(), 'powershell.exe', 'it is the engine that runs the installer');
});
