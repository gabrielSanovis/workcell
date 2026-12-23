import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { tempDir } from '../testing/fixtures.js';
import type { PersonMessageAnswer, PersonMessageReason } from './adapter.js';
import { getProvider } from './registry.js';

/** The person's message of a session whose file is not known: it is looked for in every project (issue #136). */

const SESSION = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';
const LINE = 'Aprovo subir WC-1 para github (sha256 0123456789ab)';
const YES: PersonMessageAnswer = { confirmed: true };
const no = (reason: PersonMessageReason): PersonMessageAnswer => ({ confirmed: false, reason });

const entry = (text: string, fields: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ type: 'user', isSidechain: false, userType: 'external', sessionId: SESSION, entrypoint: 'cli', origin: { kind: 'human' }, turnOrigin: 'human', promptId: MESSAGE, turnPromptId: MESSAGE, message: { role: 'user', content: text }, ...fields })}\n`;

async function folder(t: TestContext) {
  const config = await tempDir(t);
  return {
    projects: join(config, 'projects'),
    write: async (path: string, content: string) => {
      const file = join(config, 'projects', path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    },
    ask: (session = SESSION) => getProvider().personMessage({ session, message: MESSAGE, line: LINE, env: { CLAUDE_CONFIG_DIR: config } }),
  };
}

test('other session: found in whatever project has it, and missing when none does', async (t) => {
  const f = await folder(t);
  assert.deepEqual(f.ask(), no('missing'), 'no conversations folder');
  await f.write('a/33333333-3333-4333-8333-333333333333.jsonl', entry(LINE));
  await f.write('stray.jsonl', entry(LINE));
  await f.write(`b/${SESSION}/subagents/${SESSION}.jsonl`, entry(LINE));
  assert.deepEqual(f.ask(), no('missing'), 'another session, a file out of a project, and a subagent do not count');
  await f.write(`c/${SESSION}.jsonl`, entry(LINE));
  assert.deepEqual(f.ask(), YES);
});

test('other session: an identifier that is not a plain name is refused', async (t) => {
  const f = await folder(t);
  await f.write(`a/${SESSION}.jsonl`, entry(LINE));
  for (const session of ['', `../a/${SESSION}`, `..\\a\\${SESSION}`, `${SESSION}.jsonl`, '*']) assert.deepEqual(f.ask(session), no('path-refused'), session);
});

test('other session: in two projects, one with the person\'s message is enough; without any, the reason of a file found is given', async (t) => {
  const f = await folder(t);
  await f.write(`a/${SESSION}.jsonl`, '{"broken');
  await f.write(`b/${SESSION}.jsonl`, entry(LINE, { isMeta: true }));
  await mkdir(join(f.projects, 'z'));
  assert.deepEqual(f.ask(), no('not-person'));
  await f.write(`c/${SESSION}.jsonl`, entry(LINE));
  assert.deepEqual(f.ask(), YES);
});

test('other session: a project linked from outside the conversations folder is refused', async (t) => {
  const f = await folder(t);
  const outside = await tempDir(t);
  await writeFile(join(outside, `${SESSION}.jsonl`), entry(LINE));
  await mkdir(f.projects, { recursive: true });
  await symlink(outside, join(f.projects, 'linked'), 'junction');
  assert.deepEqual(f.ask(), no('path-refused'));
});
