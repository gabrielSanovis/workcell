import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordBatch } from '../board/batch.js';
import { runCommands, type CommandResult } from '../board/commands.js';
import { readBoardConfig } from '../board/config.js';
import type { Item } from '../board/items.js';
import { confirmRequests } from '../board/requests.js';
import type { BoardStore } from '../board/store.js';
import { runBoard } from '../testing/board.js';
import { answerOf, boardProject, ITEM, LOTE } from '../testing/board-project.js';
import { conversation } from '../testing/conversation.js';

/**
 * Each approval line counts once, and withdrawing also cancels what waits (issue #136). The generated
 * hooks and board run as processes; `submit` with an old message is the forged replay.
 */

type P = Awaited<ReturnType<typeof boardProject>>;

const withdrawal = (target = 'jira') => `Retiro o aval de ${ITEM} para ${target}`;
const AGAIN = {
  'pt-BR': /- recusada \(.*esta mensagem já pediu o aval de jira-DEMO-1 para jira, .*usado ou retirado\. Para aprovar de novo, envie a linha em uma mensagem nova/,
  en: /- refused \(.*this message already asked for the approval of jira-DEMO-1 for jira, .*used or withdrawn\. To approve again, send the line in a new message/,
};

/** What the item has of a target: how many requests, and the approval of the first write. */
async function has(p: P, target = 'jira') {
  const item = await p.item();
  return { requests: (item.requests ?? []).filter((r) => r.target === target).length, approved: item.writes[0]!.targets[target]!.approval !== undefined };
}
const NOTHING = { requests: 0, approved: false };

function terminal(p: P, line: string, person: Record<string, string> = { person: 'Ana' }): CommandResult {
  const { json } = runBoard(p.root, 'command', { prompt: line, ...person }, p.chat.env);
  return (json as { results: CommandResult[] }).results[0]!;
}

for (const locale of ['pt-BR', 'en'] as const) {
  test(`replay, ${locale}: the same message is refused with the reason while it waits, after the approval was used and after the withdrawal`, async (t) => {
    const p = await boardProject(t, { locale });
    const line = await p.line();
    const { message } = p.chat.say(line);
    const received = await p.item();
    assert.match(answerOf(p.chat.submit(line, message)), AGAIN[locale], 'waiting');
    assert.deepEqual(await p.item(), received, 'the request stays as it was');

    assert.equal(p.push().permissionDecision, 'allow');
    const used = await p.item();
    assert.match(answerOf(p.chat.submit(line, message)), AGAIN[locale], 'used');
    assert.deepEqual(await p.item(), used);
    assert.equal(p.push().permissionDecision, 'ask');

    p.chat.say(withdrawal());
    assert.match(answerOf(p.chat.submit(line, message)), AGAIN[locale], 'withdrawn');
    assert.equal(p.push().permissionDecision, 'ask');
    assert.deepEqual(await has(p), NOTHING);
  });
}

test('replay: another way of writing the line, or another session, is still the same line', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.say(line);
  assert.equal(p.push().permissionDecision, 'allow');
  const used = await p.item();
  const [, hashes] = /sha256 (.*)\)/.exec(line)!;
  const variants = {
    spaces: `   ${line}  `,
    period: `${line}.`,
    order: line.replace(hashes!, hashes!.split(',').reverse().join(' , ')),
    'one more hash': line.replace(hashes!, `${hashes},${'0'.repeat(64)}`),
  };
  for (const [name, text] of Object.entries(variants)) assert.match(answerOf(p.chat.submit(text, message)), AGAIN['pt-BR'], name);
  const other = await conversation(t, p.root, p.chat.env);
  assert.match(answerOf(other.say(line, message)), AGAIN['pt-BR'], 'another session');
  assert.deepEqual(await p.item(), used);
  assert.equal(p.push().permissionDecision, 'ask');
});

test('replay: a line whose request was dropped is refused too', async (t) => {
  const p = await boardProject(t);
  const { message } = p.chat.say(await p.line());
  await p.record(LOTE.replace('caixa', 'balcão'), '2026-11-27T12:00:00.000Z');
  assert.match(p.push().permissionDecisionReason, /hash diferente/);
  assert.match(answerOf(p.chat.submit(await p.line(), message)), AGAIN['pt-BR']);
  assert.deepEqual(await has(p), NOTHING);
});

test('replay: a line discarded by the next message is refused when its message comes again, even if it is now in the transcript', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.submit(line);
  p.chat.say('Continue.');
  assert.deepEqual((await p.item()).requests ?? [], [], 'discarded');
  p.chat.arrive(line, message);
  assert.match(answerOf(p.chat.submit(line, message)), AGAIN['pt-BR']);
  assert.equal(p.push().permissionDecision, 'ask');
});

test('replay: recording the same batch again keeps the line handled', async (t) => {
  const p = await boardProject(t);
  const { message } = p.chat.say(await p.line());
  p.chat.say(withdrawal());
  await p.record(LOTE, '2026-11-27T12:00:00.000Z');
  assert.match(answerOf(p.chat.submit(await p.line(), message)), AGAIN['pt-BR']);
  assert.deepEqual(await has(p), NOTHING);
});

test('replay: of two submits of the same message at once, only one is received', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const message = randomUUID();
  const { manifest } = await readBoardConfig(p.root);
  const ctx = { store: p.store, manifest, person: 'Ana', at: '2026-11-27T12:00:00.000Z', session: p.chat.session, message };
  const results = await Promise.all([runCommands(ctx, [line]), runCommands(ctx, [`${line}.`])]);
  assert.deepEqual(results.map(([r]) => r!.ok).sort(), [false, true]);
  assert.equal((await has(p)).requests, 1);
});

const WITHDRAW: Record<string, (p: P) => void> = {
  conversation: (p) => assert.match(answerOf(p.chat.say(withdrawal())), /- gravada .*aval retirado/),
  terminal: (p) => assert.equal(terminal(p, withdrawal()).ok, true),
};

for (const [name, withdraw] of Object.entries(WITHDRAW)) {
  test(`withdrawal, ${name}: removes the approval and the requests of every session at once; the old messages do not approve, a new one does`, async (t) => {
    const p = await boardProject(t);
    const line = await p.line();
    const first = p.chat.say(line);
    withdraw(p);
    assert.deepEqual(await has(p), NOTHING, 'only a request');

    const { message } = p.chat.say(line);
    await confirm(p);
    const other = await conversation(t, p.root, p.chat.env);
    const elsewhere = other.say(line);
    assert.deepEqual(await has(p), { requests: 1, approved: true });
    withdraw(p);
    assert.deepEqual(await has(p), NOTHING);

    for (const old of [first.message, message]) assert.match(answerOf(p.chat.submit(line, old)), AGAIN['pt-BR']);
    assert.match(answerOf(other.submit(line, elsewhere.message)), AGAIN['pt-BR']);
    assert.equal(p.push().permissionDecision, 'ask');
    p.chat.say(line);
    assert.equal(p.push().permissionDecision, 'allow');
  });

  test(`withdrawal, ${name}: the approval and the request of another target are untouched`, async (t) => {
    const p = await boardProject(t, { github: true });
    p.chat.say(`${await p.line('jira')}\n${await p.line('github')}`);
    withdraw(p);
    assert.deepEqual([await has(p, 'jira'), await has(p, 'github')], [NOTHING, name === 'terminal' ? { requests: 1, approved: false } : { requests: 0, approved: true }], 'a message first confirms the requests before it');
    if (name === 'terminal') await confirm(p);
    p.chat.say(await p.line('jira'));
    withdraw(p);
    assert.deepEqual([await has(p, 'jira'), await has(p, 'github')], [NOTHING, { requests: 0, approved: true }]);
    assert.equal(p.push('jira').permissionDecision, 'ask');
    assert.equal(p.push('github').permissionDecision, 'allow');
  });
}

/** Confirms what was said without a write, which would use the approval. */
async function confirm(p: P): Promise<void> {
  const outcomes = await confirmRequests(p.store, { session: p.chat.session }, () => ({ confirmed: true }));
  assert.deepEqual(outcomes.map((o) => o.result), ['confirmed']);
}

test('withdrawal without the name of the person: accepted in the conversation and in the terminal; approving still needs it', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  p.chat.say(line);
  rmSync(join(p.root, 'factory/local.yaml'));
  assert.match(answerOf(p.chat.say(`${line}\n${withdrawal()}`)), /- recusada .*falta o seu nome[^\n]*\n- gravada .*aval retirado/);
  assert.deepEqual(await has(p), NOTHING);

  const q = await boardProject(t);
  q.chat.say(await q.line());
  assert.equal(terminal(q, withdrawal(), {}).ok, true);
  assert.deepEqual(await has(q), NOTHING);
  assert.match(terminal(q, withdrawal(), {}).message, /não tem aval do board para jira/);
});

test('one message: the same line twice is one request, and the second answer is not a refusal', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const sent = p.chat.say(`${line}\n${line}.`);
  assert.doesNotMatch(answerOf(sent), /recusada/);
  assert.match(answerOf(sent), /\n- recebida, a confirmar .*esta mensagem já tem o aval de jira-DEMO-1 para jira: ele conta uma vez só/);
  assert.equal((await has(p)).requests, 1);
  assert.equal(p.push().permissionDecision, 'allow');
  assert.equal(p.push().permissionDecision, 'ask');
});

test('one message: lines for two targets do not block each other, and each is refused in a replay', async (t) => {
  const p = await boardProject(t, { github: true });
  const text = `${await p.line('jira')}\n${await p.line('github')}`;
  const { message } = p.chat.say(text);
  assert.deepEqual([p.push('jira').permissionDecision, p.push('github').permissionDecision], ['allow', 'allow']);
  assert.equal(answerOf(p.chat.submit(text, message)).match(/- recusada .*esta mensagem já pediu/g)?.length, 2);
  assert.deepEqual([p.push('jira').permissionDecision, p.push('github').permissionDecision], ['ask', 'ask']);
});

test('one message with approval and withdrawal: the order of the lines counts, also when it is sent again', async (t) => {
  const orders: [string, (line: string) => string[], 'allow' | 'ask'][] = [
    ['approve, withdraw', (line) => [line, withdrawal()], 'ask'],
    ['withdraw, approve', (line) => [withdrawal(), line], 'allow'],
    ['approve, withdraw, approve', (line) => [line, withdrawal(), line], 'allow'],
  ];
  for (const [name, lines, decision] of orders) {
    const p = await boardProject(t);
    const text = lines(await p.line()).join('\n');
    const { message } = p.chat.say(text);
    assert.equal((await has(p)).requests, decision === 'allow' ? 1 : 0, name);
    assert.equal(p.push().permissionDecision, decision, name);
    p.chat.submit(text, message);
    assert.deepEqual(await has(p), NOTHING, `${name}: replay`);
    assert.equal(p.push().permissionDecision, 'ask', `${name}: replay`);
  }
});

test('a withdrawal while the same batch is recorded again: the approval does not come back and the line stays handled', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.say(line);
  await confirm(p);
  const { manifest } = await readBoardConfig(p.root);
  const racing = Object.create(p.store) as BoardStore;
  let raced = false;
  racing.updateItem = async (id, change) => {
    // The batch has read the item, with the approval, and has not saved it yet.
    if (!raced) assert.match(answerOf(p.chat.say(withdrawal())), /aval retirado/);
    raced = true;
    return p.store.updateItem(id, change);
  };
  await recordBatch(racing, manifest, { station: 'refinar', issue: 'DEMO-1', lote: LOTE, at: '2026-11-27T12:00:00.000Z' });
  assert.ok(raced);
  assert.deepEqual(await has(p), NOTHING);
  assert.deepEqual((await p.item()).handledLines, [{ kind: 'approve', target: 'jira', message }]);
});

test('a board from before the single use: withdrawing an approval and a request marks their messages as handled', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const approved = p.chat.say(line);
  await confirm(p);
  const waiting = p.chat.say(line);
  await p.store.updateItem<Item>(ITEM, (item) => {
    delete item!.handledLines;
    return item!;
  });
  WITHDRAW.terminal!(p);
  for (const { message } of [approved, waiting]) assert.match(answerOf(p.chat.submit(line, message)), AGAIN['pt-BR']);
  assert.deepEqual(await has(p), NOTHING);
});
