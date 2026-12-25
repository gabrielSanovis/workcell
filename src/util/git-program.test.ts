import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { tempDir } from '../testing/fixtures.js';
import { plantGit } from '../testing/planted-git.js';
import { gitProgram } from './git-program.js';

const windows = { skip: process.platform !== 'win32' && 'only Windows looks in the current folder' };

test('git: the installed one, never one of the project, whatever PATH has first', windows, async (t) => {
  const base = await tempDir(t);
  const [project, installed] = [join(base, 'work'), join(base, 'work-tools')];
  for (const folder of [project, join(project, 'bin'), installed]) {
    mkdirSync(folder, { recursive: true });
    plantGit(folder);
  }
  const path = ['', '.', 'bin', project, project.toUpperCase(), join(project, 'bin'), join(base, 'missing'), `"${installed}"`];
  assert.equal(gitProgram(project, { Path: path.join(delimiter) }), join(installed, 'git.exe'));
  assert.equal(gitProgram(project, { Path: path.slice(0, -1).join(delimiter) }), undefined);
  assert.equal(gitProgram(project, {}), undefined);
  assert.notEqual(dirname(gitProgram(project, process.env)!), project);
});

test('git: outside Windows, the name as before', { skip: process.platform === 'win32' }, () => {
  assert.equal(gitProgram('/work', { PATH: '/work' }), 'git');
});
