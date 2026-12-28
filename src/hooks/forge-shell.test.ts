import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { FORGE_CONFIG } from '../testing/forge-project.js';
import { type ForgeSession, forgeSession, KEY, type Verdict } from '../testing/forge-session.js';

/** The shell, the guard files and the key variables, in a plant with a forge (docs/specs/009-repository-forge/contracts/guards.md). */

const bash = (p: ForgeSession, command: string): Promise<Verdict> => p.ask('Bash', { command, description: 'x' });
const edit = (p: ForgeSession, path: string): Promise<Verdict> => p.ask('Edit', { file_path: join(p.root, path), old_string: 'a', new_string: 'b' });
const KEY_LINE = /^unset [A-Z_ ]+$/;

test('outside a station: a push and a write to the forge ask; the person\'s own git goes on', async (t) => {
  const p = await forgeSession(t);
  for (const command of ['git push', 'cd src && git push origin HEAD', 'gh pr comment 1 --body x', 'gh api repos/x', 'find . -exec git push \\;', 'eval "git push"']) {
    const { decision, reason } = await bash(p, command);
    assert.equal(decision, 'ask', command);
    assert.match(reason, /remote or to the forge of example-org\/app/);
  }
  for (const command of ['git commit -m "then git push"', 'git status', 'npm test', 'gh pr view 1', 'eval "$X"']) assert.equal((await bash(p, command)).decision, '', command);
});

test('in a station: git and the forge only by the tools of the factory, and what cannot be read is refused', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  for (const command of ['git push', 'git commit -m x', 'git checkout main', 'gh pr merge 1']) {
    const { decision, reason } = await bash(p, command);
    assert.equal(decision, 'deny', command);
    assert.match(reason, /mcp__factory-repo__push_branch/, 'it names what to use');
  }
  for (const command of ['find . -exec git push \\;', 'bash -c "$X git"']) {
    const { decision, reason } = await bash(p, command);
    assert.equal(decision, 'deny', command);
    assert.match(reason, /cannot tell what this command does/);
  }
  for (const command of ['git diff', 'npm test', 'gh pr view 1', 'grep -rn "git push" src']) assert.equal((await bash(p, command)).decision, '', command);
  assert.equal((await p.ask('PowerShell', { command: 'git push' })).decision, 'deny');
});

test('the commands that write to the tracker by another path are refused in and out of a station', async (t) => {
  const p = await forgeSession(t);
  p.editManifest((m) => (m.targets.code.shellDenied = ['gh issue', 'gh api']));
  for (const prompt of ['hello', `/factory-implement ${KEY}`]) {
    await p.say(prompt);
    for (const command of ['gh issue create', 'cd x && gh api repos', 'git commit -m "$(gh issue create)"', 'gh --repo a/b issue close 1']) {
      const { decision, reason } = await bash(p, command);
      assert.equal(decision, 'deny', command);
      assert.match(reason, /without station, inspection or stamp/, command);
    }
    assert.equal((await bash(p, 'grep -rn "gh issue" src')).decision, '');
  }
});

test('the key variables leave every command, with no opinion on it, and once', async (t) => {
  const p = await forgeSession(t);
  const plain = await bash(p, 'npm test\nnpm run lint');
  assert.equal(plain.decision, '');
  const [line, ...rest] = String(plain.input?.command).split('\n');
  assert.match(line!, KEY_LINE);
  assert.deepEqual(rest, ['npm test', 'npm run lint']);
  assert.equal(plain.input?.description, 'x', 'the other arguments go as they were');
  assert.equal((await bash(p, String(plain.input?.command))).input, undefined);
  const asked = await bash(p, 'git push');
  assert.equal(asked.decision, 'ask');
  assert.match(String(asked.input?.command), /^unset [^\n]+\ngit push$/);
  assert.match(String((await p.ask('PowerShell', { command: 'npm test' })).input?.command), /^Remove-Item Env:[^\n]+\nnpm test$/);
});

test('with hideKeys off, a command goes as it was written, and the guard still reads it', async (t) => {
  const p = await forgeSession(t, { config: FORGE_CONFIG.replace('    base: main\n', '    base: main\n    hideKeys: false\n') });
  assert.deepEqual(await bash(p, 'npm test'), { decision: '', reason: '', err: '' });
  const asked = await bash(p, 'git push');
  assert.deepEqual([asked.decision, asked.input], ['ask', undefined]);
});

test('a station does not edit the guards; the person, outside one, does', async (t) => {
  const p = await forgeSession(t);
  const guarded = ['.claude/settings.json', '.claude/factory/manifest.json', 'factory/factory.yaml', '.git/config', '.git/hooks/pre-push', 'src/../.claude/settings.json'];
  for (const path of guarded) assert.equal((await edit(p, path)).decision, '', path);
  await p.say(`/factory-implement ${KEY}`);
  for (const path of guarded) {
    const { decision, reason } = await edit(p, path);
    assert.equal(decision, 'deny', path);
    assert.match(reason, /holds the factory's guards/);
  }
  assert.equal((await edit(p, 'src/login.ts')).decision, '');
  assert.equal((await p.ask('NotebookEdit', { notebook_path: join(p.root, '.claude/settings.json'), new_source: '' })).decision, 'deny');
});

test('a hook that fails does not let a station through, and leaves the person to decide outside one', async (t) => {
  const p = await forgeSession(t);
  const breakIt = () => writeFileSync(join(p.root, '.claude/factory/manifest.json'), '{ not json');
  await p.say(`/factory-implement ${KEY}`);
  breakIt();
  assert.equal((await bash(p, 'npm test')).decision, 'deny');
  assert.equal((await edit(p, 'src/login.ts')).decision, 'deny');
  p.newSession('another-session');
  assert.equal((await bash(p, 'npm test')).decision, 'ask');
  assert.equal((await edit(p, 'src/login.ts')).decision, '');
});

test('a plant without a forge has no opinion on commands and edits, in a station or not', async (t) => {
  const p = await forgeSession(t);
  p.editManifest((m) => delete (m.targets as Record<string, unknown>).code);
  for (const prompt of ['hello', `/factory-implement ${KEY}`]) {
    await p.say(prompt);
    const verdict = await bash(p, 'git push');
    assert.deepEqual([verdict.decision, verdict.input], ['', undefined]);
    assert.equal((await edit(p, '.claude/settings.json')).decision, '');
  }
  assert.equal('item' in p.state(), false);
});
