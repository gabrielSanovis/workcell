import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { tempDir } from '../testing/fixtures.js';
import type { PersonMessageAnswer, PersonMessageQuery, PersonMessageReason } from './adapter.js';
import { getProvider } from './registry.js';

/**
 * The entries keep the field layout of real transcripts (Claude Code 2.1.355, Windows), with invented
 * values. The desktop ones follow the app's files, the terminal one a message typed in the interactive
 * `claude`, and the headless one a real `claude -p`.
 */
const SESSION = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '33333333-3333-4333-8333-333333333333';
const TOOL_USE = 'toolu_example';
const LINE = 'Aprovo subir WC-1 para github (sha256 0123456789ab)';

type Entry = Record<string, unknown>;

const COMMON = {
  parentUuid: null,
  isSidechain: false,
  userType: 'external',
  cwd: 'C:\\work\\example',
  sessionId: SESSION,
  version: '2.1.355',
  gitBranch: 'main',
  uuid: '44444444-4444-4444-8444-444444444444',
  timestamp: '2026-01-02T03:04:05.678Z',
};
const user = (content: unknown, fields: Entry = {}): Entry => ({ ...COMMON, type: 'user', promptId: MESSAGE, message: { role: 'user', content }, ...fields });
const inApp = (content: unknown, fields: Entry = {}): Entry => user(content, { entrypoint: 'claude-desktop', ...fields });

const desktop = (content: unknown = LINE, fields: Entry = {}): Entry =>
  inApp(content, {
    origin: { kind: 'human' },
    promptSource: 'sdk',
    permissionMode: 'default',
    clientPlatform: 'desktop',
    sentAtMs: 1767323045678,
    turnOrigin: 'human',
    turnPromptId: MESSAGE,
    turnPosition: { promptIndex: 1, turnIndex: 1 },
    ...fields,
  });
const terminal = (content: unknown = LINE, fields: Entry = {}): Entry =>
  user(content, {
    entrypoint: 'cli',
    origin: { kind: 'human' },
    promptSource: 'typed',
    permissionMode: 'auto',
    turnOrigin: 'human',
    turnPromptId: MESSAGE,
    turnPosition: { promptIndex: 1, turnIndex: 1 },
    ...fields,
  });
const headless = (content: unknown = LINE, fields: Entry = {}): Entry =>
  user(content, {
    entrypoint: 'sdk-cli',
    promptSource: 'sdk',
    permissionMode: 'default',
    sentAtMs: 1767323045678,
    rowSource: 'local',
    turnOrigin: 'sdk',
    turnPromptId: MESSAGE,
    turnPosition: { promptIndex: 0, turnIndex: 1 },
    ...fields,
  });
const toolResult = (text: string = LINE, fields: Entry = {}): Entry =>
  inApp([{ tool_use_id: TOOL_USE, type: 'tool_result', content: text }], {
    toolUseResult: { stdout: text, stderr: '' },
    sourceToolAssistantUUID: OTHER_ID,
    permissionDecision: { behavior: 'allow' },
    toolResultScreened: true,
    ...fields,
  });
const assistant = (text: string = LINE): Entry => ({ ...COMMON, type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });

const jsonl = (...entries: Entry[]): string => entries.map((e) => `${JSON.stringify(e)}\n`).join('');

/** A conversations folder with the session's transcript, and the question about it. */
async function ask(t: TestContext, content: string | Buffer, over: Partial<PersonMessageQuery> = {}): Promise<PersonMessageAnswer> {
  const config = await tempDir(t);
  const transcript = await writeAt(join(config, 'projects', 'C--work-example', `${SESSION}.jsonl`), content);
  return getProvider().personMessage({ transcript, session: SESSION, message: MESSAGE, line: LINE, env: { CLAUDE_CONFIG_DIR: config }, ...over });
}

async function writeAt(path: string, content: string | Buffer): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

const YES: PersonMessageAnswer = { confirmed: true };
const no = (reason: PersonMessageReason): PersonMessageAnswer => ({ confirmed: false, reason });

/** Each case is a transcript whose only entry with the message's id is this one. */
async function each(t: TestContext, cases: Record<string, Entry>, expected: PersonMessageAnswer): Promise<void> {
  for (const [name, entry] of Object.entries(cases)) assert.deepEqual(await ask(t, jsonl(entry, assistant())), expected, name);
}

test('transcript: the person\'s message is recognised by its id, in the desktop app and in the terminal', async (t) => {
  await each(
    t,
    {
      desktop: desktop(),
      terminal: terminal(),
      'terminal, in blocks': terminal([{ type: 'text', text: LINE }]),
      'with an image': desktop([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }, { type: 'text', text: LINE }]),
      'with a reminder of the app before it': desktop([{ type: 'text', text: '<system-reminder>\nnote\n</system-reminder>' }, { type: 'text', text: LINE }]),
    },
    YES,
  );
  const turn = jsonl(desktop('hello', { promptId: OTHER_ID, turnPromptId: OTHER_ID }), desktop(), assistant('ok'), toolResult('output'));
  assert.deepEqual(await ask(t, turn), YES, 'the tool results of the turn come after it, with the same id');
  assert.deepEqual(await ask(t, turn, { message: OTHER_ID }), no('line-missing'), 'another message of the person');
  assert.deepEqual(await ask(t, turn, { message: 'unknown' }), no('not-found'));
  assert.deepEqual(await ask(t, jsonl(desktop(LINE, { promptId: '' })), { message: '' }), no('not-found'));
});

test('transcript: the line in what a tool, the provider, another agent, a skill or a subagent wrote is not the person\'s', async (t) => {
  await each(
    t,
    {
      'tool result': toolResult(),
      'tool result without its other fields': terminal([{ type: 'tool_result', tool_use_id: TOOL_USE, content: LINE }], { toolUseResult: LINE }),
      isMeta: inApp(LINE, { isMeta: true, turnCompanion: true, queueSkipSlashCommands: true }),
      'isMeta in the terminal': terminal(LINE, { isMeta: true }),
      'isMeta that says human': desktop(LINE, { isMeta: true }),
      'another agent': inApp(LINE, { isMeta: true, promptSource: 'system', turnOrigin: 'peer', turnPromptId: MESSAGE, origin: { kind: 'peer', from: 'helper', name: 'helper', body: LINE } }),
      'message the model scheduled': inApp(LINE, { isMeta: true, promptSource: 'system', turnOrigin: 'scheduled', turnPromptId: MESSAGE }),
      'scheduled message without isMeta': inApp(LINE, { promptSource: 'system', turnOrigin: 'scheduled', turnPromptId: MESSAGE }),
      'skill body': inApp([{ type: 'text', text: `Base directory for this skill: C:\\work\n\n${LINE}` }], { isMeta: true, invokedSkill: 'example', sourceToolUseID: TOOL_USE }),
      'skill body without isMeta': terminal([{ type: 'text', text: LINE }], { invokedSkill: 'example' }),
      subagent: terminal(LINE, { isSidechain: true, agentId: 'a1' }),
      'summary of the conversation': inApp(`This session is being continued.\n${LINE}`, { isCompactSummary: true, isVisibleInTranscriptOnly: true, turnOrigin: 'human', turnPromptId: MESSAGE }),
      'text put in by a button of the app': desktop(LINE, { hostSaysNotTyped: true, mayNotBeTyped: true, textNotTyped: true }),
      'slash command': desktop(`<command-message>example</command-message>\n<command-name>/example</command-name>\n<command-args>1\n${LINE}\n</command-args>`),
      'output of a ! command': terminal(`<bash-stdout>\n${LINE}\n</bash-stdout><bash-stderr></bash-stderr>`),
      'assistant with the id': { ...assistant(), promptId: MESSAGE },
    },
    no('not-person'),
  );
  assert.deepEqual(await ask(t, jsonl(desktop('hello'), toolResult())), no('line-missing'), 'the tool repeats the line in the turn of a message without it');
  await each(
    t,
    {
      block: desktop([{ type: 'text', text: `<system-reminder>\n${LINE}\n</system-reminder>` }, { type: 'text', text: 'hello' }]),
      'same text': desktop(`hello\n<system-reminder>\n</system-reminder>\n${LINE}\n</system-reminder>`),
      'left open': desktop(`hello\n<system-reminder>\n${LINE}`),
    },
    no('line-missing'),
  );
});

test('transcript: an origin that is said and is not human does not count, nor the lack of it', async (t) => {
  await each(
    t,
    {
      peer: terminal(LINE, { origin: { kind: 'peer' } }),
      notification: desktop(LINE, { origin: { kind: 'task-notification' } }),
      'unknown kind': desktop(LINE, { origin: { kind: 'Human' } }),
      'not an object': desktop(LINE, { origin: 'human' }),
      null: terminal(LINE, { origin: null }),
      'turn of another origin': terminal(LINE, { turnOrigin: 'peer' }),
      'missing in the app': inApp(LINE),
      'missing in the terminal': terminal(LINE, { origin: undefined }),
      'missing in an unknown entry point': terminal(LINE, { origin: undefined, entrypoint: 'novelty' }),
      'missing, with no entry point': terminal(LINE, { origin: undefined, entrypoint: undefined }),
      'missing, and the turn too': terminal(LINE, { origin: undefined, turnOrigin: undefined, turnPromptId: undefined }),
    },
    no('not-person'),
  );
});

test('transcript: the line must appear whole in the message', async (t) => {
  await each(
    t,
    { alone: desktop(LINE), among: desktop(`hello\r\n  ${LINE}  \r\nbye`), last: desktop(`Olá, ação\n${LINE}`) },
    YES,
  );
  await each(
    t,
    { prefix: desktop(`Não ${LINE}`), suffix: desktop(`${LINE} e mais`), quoted: desktop(`> ${LINE}`), broken: desktop(LINE.replace(' para', '\npara')), split: desktop([{ type: 'text', text: LINE.slice(0, 9) }, { type: 'text', text: LINE.slice(9) }]) },
    no('line-missing'),
  );
  for (const line of ['', '  ', `hello\n${LINE}`]) assert.deepEqual(await ask(t, jsonl(desktop(`hello\n${LINE}\n\n`)), { line }), no('line-missing'), JSON.stringify(line));
});

test('transcript: the line inside a text the person pasted does not count, wherever the paste is', async (t) => {
  const pasted = (text: string) => `<pasted_content id="0a1b2c">\n${text}\n</pasted_content id="0a1b2c">`;
  await each(
    t,
    {
      first: desktop(pasted(LINE)),
      'after a typed text': desktop(`look at this log\n${pasted(LINE)}`),
      'with a closing tag inside': desktop(`log\n${pasted(`</pasted_content>\n${LINE}`)}`),
      'between two pastes': desktop(`${pasted('a')}\n${LINE}\n${pasted('b')}`),
      'left open': desktop(`log\n<pasted_content id="0a1b2c">\n${LINE}`),
    },
    no('line-missing'),
  );
  await each(t, { after: desktop(`${pasted(LINE)}\n${LINE}`), before: desktop(`${LINE}\n${pasted('log')}`) }, YES);
});

test('transcript: a session without an interface (claude -p) never counts, because the model can start one', async (t) => {
  await each(
    t,
    {
      measured: headless(),
      'in blocks': headless([{ type: 'text', text: LINE }]),
      'only the entry point': terminal(LINE, { entrypoint: 'sdk-cli' }),
      'another entry point': headless(LINE, { entrypoint: 'cli', rowSource: undefined }),
      'that says human': headless(LINE, { rowSource: undefined, turnOrigin: 'human', origin: { kind: 'human' } }),
    },
    no('not-person'),
  );
});

test('transcript: a message copied from an earlier conversation, with the id of the new one, is not the new one', async (t) => {
  const copied = desktop(LINE, { turnPromptId: OTHER_ID });
  assert.deepEqual(await ask(t, jsonl(copied)), no('not-found'));
  assert.deepEqual(await ask(t, jsonl(desktop(LINE, { turnPromptId: undefined }))), no('not-found'), 'the app always says the turn');
  assert.deepEqual(await ask(t, jsonl(terminal(LINE, { turnPromptId: undefined }))), no('not-found'), 'so does the terminal');
  assert.deepEqual(await ask(t, jsonl(copied, desktop('hello'))), no('line-missing'));
});

test('transcript: missing, damaged, of an unknown format or of another session recognises nothing and says why', async (t) => {
  const good = jsonl(desktop());
  assert.deepEqual(await ask(t, ''), no('not-found'), 'empty');
  assert.deepEqual(await ask(t, `${good}{"type":"user","promp`), no('unreadable'), 'half-written last line');
  assert.deepEqual(await ask(t, `${good}{broken}\n${jsonl(assistant())}`), no('unreadable'), 'damaged line in the middle');
  assert.deepEqual(await ask(t, `${good}42\n`), no('unreadable'), 'a line that is not an entry');
  assert.deepEqual(await ask(t, Buffer.concat([Buffer.from(good), Buffer.from([0x22, 0xff, 0x22, 0x0a])])), no('unreadable'), 'not UTF-8');
  assert.deepEqual(await ask(t, good.trimEnd()), YES, 'a whole last line without the newline is not damaged');
  assert.deepEqual(await ask(t, good.replaceAll('\n', '\r\n')), YES);

  await each(
    t,
    {
      'no message': { ...terminal(), message: undefined },
      'content of another type': terminal({ text: LINE }),
      'unknown block': terminal([{ type: 'text', text: LINE }, { type: 'novelty', text: LINE }]),
      'block that is not an object': terminal([LINE]),
      'another role': terminal(LINE, { message: { role: 'system', content: LINE } }),
      'no isSidechain': terminal(LINE, { isSidechain: undefined }),
      'another user type': terminal(LINE, { userType: 'internal' }),
    },
    no('unknown-format'),
  );
  await each(t, { 'other session': desktop(LINE, { sessionId: OTHER_ID }), 'no session': desktop(LINE, { sessionId: undefined }) }, no('other-session'));
});

test('transcript: a path outside the conversations folder, or not of the session, is refused; a missing one says so', async (t) => {
  const config = await tempDir(t);
  const outside = await tempDir(t);
  const content = jsonl(desktop());
  const project = join(config, 'projects', 'C--work-example');
  const file = `${SESSION}.jsonl`;
  const reply = (transcript: string, over: Partial<PersonMessageQuery> = {}) =>
    getProvider().personMessage({ transcript, session: SESSION, message: MESSAGE, line: LINE, env: { CLAUDE_CONFIG_DIR: config }, ...over });

  assert.deepEqual(reply(join(project, file)), no('missing'), 'before the first message, not even the folder exists');
  const good = await writeAt(join(project, file), content);
  assert.deepEqual(reply(good), YES);
  assert.deepEqual(reply(join(config, 'projects', 'other', file)), no('missing'));

  const refused = {
    'another folder': await writeAt(join(outside, 'C--work-example', file), content),
    'a folder with the same start': await writeAt(join(config, 'projects-2', 'p', file), content),
    'out by ..': `${project}/../../../${file}`,
    'another session': await writeAt(join(project, `${OTHER_ID}.jsonl`), content),
    'straight in the conversations folder': await writeAt(join(config, 'projects', file), content),
    'a subagent': await writeAt(join(project, SESSION, 'subagents', file), content),
    'the folder itself': project,
    empty: '',
    'null byte': `${good}\0`,
  };
  for (const [name, path] of Object.entries(refused)) assert.deepEqual(reply(path), no('path-refused'), name);
  for (const session of ['', '../x', OTHER_ID]) assert.deepEqual(reply(good, { session }), no('path-refused'), session);
  assert.deepEqual(reply(good, { env: { CLAUDE_CONFIG_DIR: outside } }), no('path-refused'));

  // A junction on Windows, which needs no privilege.
  await symlink(join(outside, 'C--work-example'), join(config, 'projects', 'linked'), 'junction');
  assert.deepEqual(reply(join(config, 'projects', 'linked', file)), no('path-refused'), 'a link that leads out');
  await symlink(config, join(outside, 'config'), 'junction');
  assert.deepEqual(reply(good, { env: { CLAUDE_CONFIG_DIR: join(outside, 'config') } }), YES, 'the conversations folder itself behind a link');
  if (process.platform === 'win32') assert.deepEqual(reply(good.toUpperCase()), YES, 'Windows ignores the case');
});

test('transcript: without CLAUDE_CONFIG_DIR, the conversations are in the .claude of the user\'s home', async (t) => {
  const home = await tempDir(t);
  const transcript = await writeAt(join(home, '.claude', 'projects', 'p', `${SESSION}.jsonl`), jsonl(desktop()));
  const env = { HOME: home, USERPROFILE: home };
  assert.deepEqual(getProvider().personMessage({ transcript, session: SESSION, message: MESSAGE, line: LINE, env }), YES);
});

test('transcript: a big file is read from the end, only up to the message', async (t) => {
  // The damaged start would be answered as unreadable if the reader got there.
  const start = `{broken}\n${jsonl(assistant('x'.repeat(1000))).repeat(16_000)}`;
  assert.ok(start.length > 16 * 1024 * 1024);
  let bytes = 0;
  const original = fs.readSync;
  t.mock.method(fs, 'readSync', (...args: Parameters<typeof fs.readSync>) => {
    const read = original(...args);
    bytes += read;
    return read;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  assert.deepEqual(await ask(t, start + jsonl(desktop(), assistant('ok'))), YES);
  assert.ok(bytes > 0 && bytes <= 64 * 1024, `${bytes} bytes read`);
  assert.deepEqual(await ask(t, start + jsonl(desktop()), { message: 'unknown' }), no('unreadable'), 'without the message, it does get to the start');
});

test('transcript: lines and characters split between two reads are put back together', async (t) => {
  // An odd and an even start of the two-byte characters: one of the two is cut in the middle.
  for (const pad of ['', 'x']) {
    const content = jsonl(desktop(`${pad}${'ç'.repeat(100_000)}\n${LINE}`), assistant('ã'.repeat(100_000)));
    assert.deepEqual(await ask(t, content), YES, pad);
  }
});

/**
 * Measured on 2.1.355, in the terminal, with a message of the person: the hook gets the identifier of the turn in
 * progress, and the entry comes later, with one of its own (issue #152).
 */
test('transcript: a message queued in the terminal while Claude works has another id, and the line is missing in the one that started the turn', async (t) => {
  const queued = terminal(LINE, { promptSource: 'queued', promptId: OTHER_ID, turnPromptId: OTHER_ID });
  const content = jsonl(terminal('hello'), assistant('ok'), queued);
  assert.deepEqual(await ask(t, content), no('line-missing'));
  assert.deepEqual(await ask(t, content, { message: OTHER_ID }), YES, 'the line is whole in its own message');
});

/**
 * Measured on 2.1.355, in the desktop app: what arrives while Claude works and is delivered in the same
 * turn is a `queue-operation` and an `attachment` of type `queued_command`, and neither has the
 * `promptId`. The ones seen were of other agents and of tasks; of a person none was, so the human
 * `origin` here is a supposition. Without the id, it cannot be tied to what the hook received.
 */
test('transcript: a message delivered while Claude works does not have the id, and is not recognised', async (t) => {
  const queue = { type: 'queue-operation', timestamp: COMMON.timestamp, sessionId: SESSION };
  const delivered = {
    ...COMMON,
    type: 'attachment',
    entrypoint: 'claude-desktop',
    rendered: true,
    renderedRole: 'user',
    attachment: { type: 'queued_command', prompt: LINE, source_uuid: OTHER_ID, delivery_id: OTHER_ID, commandMode: 'prompt', origin: { kind: 'human' }, timestamp: COMMON.timestamp },
  };
  const content = jsonl(
    desktop('hello', { promptId: OTHER_ID, turnPromptId: OTHER_ID }),
    { ...queue, operation: 'enqueue', content: LINE },
    toolResult('output', { promptId: OTHER_ID }),
    { ...queue, operation: 'remove', content: LINE, reason: 'absorbed_mid_turn', commandUuid: OTHER_ID, deliveryId: OTHER_ID },
    delivered,
    assistant('ok'),
  );
  assert.deepEqual(await ask(t, content), no('not-found'));
  assert.deepEqual(await ask(t, content, { message: OTHER_ID }), no('line-missing'), 'nor as part of the message that started the turn');
  assert.deepEqual(await ask(t, jsonl({ ...delivered, promptId: MESSAGE })), no('not-person'), 'nor if it had the id, in a shape not measured');
});
