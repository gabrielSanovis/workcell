import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { textHash } from '../lote/normalize.js';
import { answerOf, boardProject, ITEM } from '../testing/board-project.js';
import { conversation, type Conversation } from '../testing/conversation.js';
import type { HookRun } from '../testing/hooks.js';
import { nowSeconds, statePaths, writeJsonFile } from './common.js';

/**
 * The requests settled outside a write (issue #137): at the end of the turn and, for an interrupted one,
 * on the submit of the next message, where the ones still not confirmed are discarded. The generated
 * hooks run as processes.
 */

type P = Awaited<ReturnType<typeof boardProject>>;
type Output = { systemMessage?: string; hookSpecificOutput?: { hookEventName: string; additionalContext: string } };

const OTHER_ITEM = 'jira-DEMO-2';

function ended(chat: Conversation): HookRun {
  const run = chat.hook('stop', { hook_event_name: 'Stop', stop_hook_active: false });
  assert.equal(run.status, 0, run.stderr);
  return run;
}

/** The end of a turn with nothing to say. */
function endedQuietly(chat: Conversation): void {
  const run = ended(chat);
  assert.deepEqual([run.stdout, run.stderr], ['', '']);
}

const output = (run: HookRun): Output => run.json as Output;

/** [the messages still to confirm, the message that approved] of an item. */
async function held(p: P, id = ITEM): Promise<[string[], string | undefined]> {
  const item = (await p.store.readItem<Item>(id))!;
  return [(item.requests ?? []).map((r) => r.message), item.writes[0]!.targets.jira!.approval?.message];
}

/** The text of the write changes on the board, so the line sent before no longer holds. */
async function changeText(p: P): Promise<void> {
  await p.store.updateItem<Item>(ITEM, (item) => {
    Object.assign(item!.writes[0]!.targets.jira!, { fields: { description: 'Outro texto.' }, hashes: { description: textHash('Outro texto.') } });
    return item!;
  });
}

/** The active station already asked for its final transition. */
function finishedStation(p: P): string {
  const { state, cost } = statePaths(p.root, p.chat.session);
  writeJsonFile(state, { station: 'refinar', machine: 'entrevista', startedAt: nowSeconds() - 12 * 60, costAtStart: 0.5, transitioned: true });
  writeJsonFile(cost, { usd: 2 });
  return state;
}

const SUMMARY = 'Estação refinar concluída: 12 min, US$ 1.50 estimados.';

test('Stop: only the lines were sent, with no station active, and every item is approved, in silence', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const first = await p.item();
  await p.store.updateItem<Item>(OTHER_ITEM, () => ({ ...first, id: OTHER_ITEM }));
  const { message } = p.chat.say(`${line}\n${line.replace(ITEM, OTHER_ITEM)}`);
  assert.deepEqual(await held(p), [[message], undefined]);
  endedQuietly(p.chat);
  assert.deepEqual(await held(p), [[], message]);
  assert.deepEqual(await held(p, OTHER_ITEM), [[], message]);
  const allowed = p.push();
  assert.equal(allowed.permissionDecision, 'allow', allowed.permissionDecisionReason);
  assert.match(String(JSON.parse(String(allowed.updatedInput!.fields)).description), /aval de Ana \(board\)_$/);
});

test('Stop: a request whose message is not in the transcript yet stays, in silence, and the next end of turn confirms it', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.submit(line);
  endedQuietly(p.chat);
  assert.deepEqual(await held(p), [[message], undefined]);
  p.chat.arrive(line, message);
  endedQuietly(p.chat);
  assert.deepEqual(await held(p), [[], message]);
});

test('interrupted turn: the next submit, with no board line, confirms the request and says nothing', async (t) => {
  const p = await boardProject(t);
  const { message } = p.chat.say(await p.line());
  const { run } = p.chat.say('Continue.');
  assert.deepEqual([run.status, run.stdout, run.stderr], [0, '', '']);
  assert.deepEqual(await held(p), [[], message]);
});

test('interrupted turn: the request is confirmed before the new lines, which then withdraw the approval', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await p.line());
  const answer = p.chat.say(`Retiro o aval de ${ITEM} para jira`);
  assert.match(answerOf(answer), /- gravada \(Retiro o aval de/);
  assert.equal(output(answer.run).systemMessage, undefined);
  assert.deepEqual(await held(p), [[], undefined]);
  endedQuietly(p.chat);
  assert.equal(p.push().permissionDecision, 'ask');
});

const DISCARDED = {
  'pt-BR': {
    notice: /^Fábrica, board: .*não valeram e foram descartadas; nada foi aprovado por elas\. Para aprovar, abra o board e envie a linha do texto atual como mensagem na conversa.*\n- jira-DEMO-1 para jira: a mensagem ainda não está no arquivo da conversa$/,
    tell: /Avise a pessoa disto agora/,
    refused: /- recusada \(Aprovo subir jira-DEMO-9/,
  },
  en: {
    notice: /^Factory, board: .*did not count and were discarded; nothing was approved by them\. To approve, open the board and send the line of the current text as a message in the chat.*\n- jira-DEMO-1 for jira: the message is not in the conversation file yet$/,
    tell: /Tell the person this now/,
    refused: /- refused \(Aprovo subir jira-DEMO-9/,
  },
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`discard, ${locale}: not confirmed by the next message, the request goes with the reason and how to approve, once, and leaves no approval`, async (t) => {
    const p = await boardProject(t, { locale });
    const { notice, tell, refused } = DISCARDED[locale];
    p.chat.say('Olá.');
    const line = await p.line();
    const { message } = p.chat.submit(line);
    const { systemMessage, hookSpecificOutput } = output(p.chat.say('Continue.').run);
    assert.match(systemMessage!, notice);
    assert.equal(hookSpecificOutput!.hookEventName, 'UserPromptSubmit');
    assert.ok(hookSpecificOutput!.additionalContext.startsWith(systemMessage!));
    assert.match(hookSpecificOutput!.additionalContext, tell);
    assert.deepEqual(await held(p), [[], undefined]);
    // The message arriving late does not bring the request back.
    p.chat.arrive(line, message);
    assert.equal(p.chat.say('E agora?').run.stdout, '', 'said once');
    endedQuietly(p.chat);
    assert.equal(p.push().permissionDecision, 'ask');

    p.chat.submit(line);
    const both = p.chat.say(line.replace(ITEM, 'jira-DEMO-9'));
    assert.match(output(both.run).systemMessage!, notice);
    assert.match(answerOf(both), tell);
    assert.match(answerOf(both), refused);
  });
}

test('the same submit repeated does not discard, confirm or duplicate its own request', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.submit(line);
  for (const prompt of [line, 'Olá.']) {
    assert.equal(output(p.chat.submit(prompt, message).run)?.systemMessage, undefined);
    assert.deepEqual(await held(p), [[message], undefined]);
  }
  p.chat.arrive(line, message);
  endedQuietly(p.chat);
  assert.deepEqual(await held(p), [[], message]);
});

test('a request of another session is neither confirmed nor discarded, and its own session confirms it', async (t) => {
  const p = await boardProject(t);
  const other = await conversation(t, p.root, p.chat.env);
  const { message } = other.say(await p.line());
  p.chat.say('Olá.');
  endedQuietly(p.chat);
  assert.equal(p.chat.say('Continue.').run.stdout, '');
  assert.deepEqual(await held(p), [[message], undefined]);
  endedQuietly(other);
  assert.deepEqual(await held(p), [[], message]);
});

test('the summary of a finished station: the same alone and after a confirmation; with a dropped request, both in one output', async (t) => {
  const p = await boardProject(t);
  const state = finishedStation(p);
  assert.equal(ended(p.chat).stdout, JSON.stringify({ systemMessage: SUMMARY }));
  assert.equal(existsSync(state), false);

  const { message } = p.chat.say(await p.line());
  finishedStation(p);
  assert.equal(ended(p.chat).stdout, JSON.stringify({ systemMessage: SUMMARY }));
  assert.deepEqual(await held(p), [[], message]);

  p.chat.say(await p.line());
  await changeText(p);
  finishedStation(p);
  const { systemMessage } = output(ended(p.chat));
  assert.match(systemMessage!, /foram descartadas; .*\n- jira-DEMO-1 para jira: .*hash diferente.*\n\nEstação refinar/s);
  assert.ok(systemMessage!.endsWith(SUMMARY));
  assert.equal(existsSync(state), false);
  assert.deepEqual((await held(p))[0], []);
});

test('the text changed after the line: the end of the turn, or the next submit, tells the person, once', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  for (const settle of [() => ended(p.chat), () => p.chat.say('Continue.').run]) {
    const { message } = p.chat.say(line);
    assert.deepEqual(await held(p), [[message], undefined]);
    const before = (await p.target()).hashes;
    await changeText(p);
    assert.match(output(settle()).systemMessage!, /- jira-DEMO-1 para jira: .*hash diferente/);
    assert.deepEqual(await held(p), [[], undefined]);
    endedQuietly(p.chat);
    await p.store.updateItem<Item>(ITEM, (item) => (Object.assign(item!.writes[0]!.targets.jira!, { hashes: before }), item!));
  }
});

/** Ends a turn and starts a station by its command: neither fails nor says anything because of the board. */
function boardDoesNotMatter(p: P, name: string): void {
  const { state } = statePaths(p.root, p.chat.session);
  finishedStation(p);
  assert.equal(ended(p.chat).stdout, JSON.stringify({ systemMessage: SUMMARY }), name);
  const { run } = p.chat.say('/factory-refinar DEMO-1');
  assert.deepEqual([run.status, run.stdout], [0, ''], name);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).station, 'refinar', name);
  rmSync(state);
}

test('board busy, read-only or damaged: the turn ends, the station starts, and the request is kept and confirmed later', async (t) => {
  const p = await boardProject(t);
  const { message } = p.chat.say(await p.line());
  const [info, lock, broken] = [join(p.store.dir, 'board.json'), join(p.store.dir, 'items', `${ITEM}.json.lock`), join(p.store.dir, 'items', 'jira-DEMO-3.json')];
  const good = readFileSync(info, 'utf8');

  writeFileSync(lock, `1:${randomUUID()}:${Date.now()}`);
  boardDoesNotMatter(p, 'busy');
  rmSync(lock);
  writeFileSync(info, JSON.stringify({ ...JSON.parse(good), format: 99 }));
  boardDoesNotMatter(p, 'read-only');
  writeFileSync(info, '{"format":');
  boardDoesNotMatter(p, 'damaged');
  assert.match(ended(p.chat).stderr, /^fábrica, stop: internal-error/, 'the problem goes to the log');
  writeFileSync(info, good);
  assert.deepEqual(await held(p), [[message], undefined]);

  // A damaged item does not keep the others from being confirmed.
  writeFileSync(broken, `{"requests": ["${p.chat.session}"`);
  assert.equal(ended(p.chat).stdout, '');
  assert.deepEqual(await held(p), [[], message]);
});

test('no board on the computer: nothing fails, and it is not created', async (t) => {
  const p = await boardProject(t);
  rmSync(p.store.dir, { recursive: true });
  boardDoesNotMatter(p, 'missing');
  assert.equal(existsSync(p.store.dir), false);
});
