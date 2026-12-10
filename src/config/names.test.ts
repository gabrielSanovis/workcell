import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOARD_FORMAT } from '../board/store.js';
import { generatedNames, inspectorName, installerFile, legacyPath } from './names.js';

test('schemaVersion 3 generates the English names; 1 and 2 keep the Portuguese ones', () => {
  assert.equal(inspectorName(3, 'refinar'), 'factory-inspector-refinar');
  assert.equal(installerFile(3, 'fab', 'pt-BR'), 'install-fab.ps1');
  assert.equal(installerFile(3, 'fab', 'en'), 'install-fab.ps1');
  assert.equal(generatedNames(3).boardFormat, BOARD_FORMAT);
  for (const v of [1, 2]) {
    assert.equal(inspectorName(v, 'refinar'), 'factory-inspetor-refinar');
    assert.equal(installerFile(v, 'fab', 'pt-BR'), 'instalar-fab.ps1');
    // Before 3, a factory in English already had the English installer name (issue #52).
    assert.equal(installerFile(v, 'fab', 'en'), 'install-fab.ps1');
    assert.equal(generatedNames(v).boardFormat, 1);
  }
});

test('legacyPath: an inspector maps back to its Portuguese name; other files did not change', () => {
  assert.equal(legacyPath('.claude/agents/factory-inspector-refinar.md'), '.claude/agents/factory-inspetor-refinar.md');
  assert.equal(legacyPath('.claude/agents/factory-inspetor-refinar.md'), undefined);
  assert.equal(legacyPath('.claude/skills/factory-refinar/SKILL.md'), undefined);
});
