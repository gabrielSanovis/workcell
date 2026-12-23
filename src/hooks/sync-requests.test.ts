import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { confirmRequests } from '../board/requests.js';
import type { BoardStore } from '../board/store.js';
import { runBoard } from '../testing/board.js';
import { answerOf, boardProject, ITEM, LOTE } from '../testing/board-project.js';
import { conversation, notByThePerson, type Conversation } from '../testing/conversation.js';

/**
 * "Sincronizei à mão" in two stages (issue #138): the submit hook leaves a request, and the write is only
 * closed once the person's message is in the transcript. The generated hooks run as processes.
 */

type P = Awaited<ReturnType<typeof boardProject>>;

const KEY = 'DEMO-130';
const WITHDRAW = `Retiro o aval de ${ITEM} para jira`;

/** The line the board screen writes, with the hashes of the approval line. */
const syncLine = async (p: P, key = KEY, target = 'jira') => `Sincronizei à mão ${ITEM} no ${target} com a chave ${key} ${/\(sha256 .*\)/.exec(await p.line(target))![0]}`;

/** What the board has of the write: its status and key, the item's key, the map's entry, and the kinds that wait. */
async function has(p: P, key = KEY) {
  const item = await p.item();
  const { status, key: written } = item.writes[0]!.targets.jira!;
  return { status, key: written, itemKey: item.keys.jira, mapped: (await p.store.readKeys())[`jira:${key}`], waiting: (item.requests ?? []).map((r) => r.kind) };
}
const OPEN = { status: 'to-push', key: undefined, itemKey: 'DEMO-1', mapped: undefined, waiting: [] as string[] };
const WAITING = { ...OPEN, waiting: ['synced'] };
const SYNCED = { status: 'synced-manually', key: KEY, itemKey: KEY, mapped: ITEM, waiting: [] as string[] };

/** The end of the turn: what it tells the person, '' for nothing. */
function ended(chat: Conversation): string {
  const run = chat.hook('stop', { hook_event_name: 'Stop', stop_hook_active: false });
  assert.equal(run.status, 0, run.stderr);
  return (run.json as { systemMessage?: string } | undefined)?.systemMessage ?? '';
}

/** The target answered the write's call. */
async function pushed(p: P): Promise<void> {
  const { call } = await p.target();
  const run = p.chat.hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: call!.tool, tool_input: call!.args, tool_response: 'ok' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal((await p.target()).status, 'pushed');
}

const TEXTS = {
  'pt-BR': {
    received: /- recebida, a confirmar \(Sincronizei à mão .*\): linha recebida; falta confirmar: antes da próxima escrita ou no fim do turno, .*só então marca jira-DEMO-1 como sincronizado à mão no jira, com a chave DEMO-130/,
    recorded: /gravada|- .*marcado como|aval/,
    again: /- recusada \(.*esta mensagem já disse que jira-DEMO-1 foi sincronizado à mão no jira, .*vale uma vez só/,
    dropped: /^Fábrica, board: estas linhas "Sincronizei à mão" .*não fecharam escrita nem gravaram chave.*\n- jira-DEMO-1 para jira: a mensagem ainda não está no arquivo da conversa$/,
    closed: /\n- jira-DEMO-1 para jira: o item jira-DEMO-1 não tem mais nada a subir para jira: .*a escrita chegou ao destino/,
    approved: /antes da próxima escrita ou no fim do turno, .*o aval de jira-DEMO-1 para jira/,
    asked: /uma linha "Sincronizei à mão" .*não valeu: a mensagem ainda não está no arquivo da conversa\. Se já está lá, recuse esta escrita/,
    denied: /não sobe: a linha "Sincronizei à mão" .*fechou a escrita no jira com a chave DEMO-130/,
  },
  en: {
    received: /- received, to be confirmed \(Sincronizei à mão .*\): line received; it is still to be confirmed: before the next write or at the end of the turn, .*only then marks jira-DEMO-1 as synced by hand in jira, with the key DEMO-130/,
    recorded: /- recorded|- .*marked as|approval/,
    again: /- refused \(.*this message already said that jira-DEMO-1 was synced by hand in jira, .*counts only once/,
    dropped: /^Factory, board: these "Sincronizei à mão" lines .*closed no write and stored no key.*\n- jira-DEMO-1 for jira: the message is not in the conversation file yet$/,
    closed: /\n- jira-DEMO-1 for jira: the item jira-DEMO-1 has nothing left to push to jira: .*the write reached the target/,
    approved: /before the next write or at the end of the turn, .*the approval of jira-DEMO-1 for jira/,
    asked: /a "Sincronizei à mão" line .*did not count: the message is not in the conversation file yet\. If it is there, refuse this write/,
    denied: /does not go up: the "Sincronizei à mão" line .*closed the write in jira with the key DEMO-130/,
  },
};

for (const locale of ['pt-BR', 'en'] as const) {
  const texts = TEXTS[locale];

  test(`submit, ${locale}: a valid line waits and the write stays open; the end of the turn closes it, with the key, in silence`, async (t) => {
    const p = await boardProject(t, { locale });
    const line = await syncLine(p);
    const sent = p.chat.say(`Olá.\n  ${line}`);
    assert.match(answerOf(sent), texts.received);
    assert.doesNotMatch(answerOf(sent), texts.recorded);
    assert.deepEqual(await has(p), WAITING);
    const [request] = (await p.item()).requests!;
    assert.deepEqual(request, { kind: 'synced', target: 'jira', line, session: p.chat.session, message: sent.message, by: 'Ana', at: request!.at });
    assert.equal(ended(p.chat), '');
    assert.deepEqual(await has(p), SYNCED);
    assert.equal((await p.target()).sentAt, request!.at, 'the time the person sent it');
  });

  test(`forged submit, ${locale}: without the message in the transcript, no hook closes the write nor stores the key, and the next message discards the request with the reason`, async (t) => {
    const p = await boardProject(t, { locale });
    p.chat.say('Olá.');
    const { message } = p.chat.submit(await syncLine(p));
    assert.equal(ended(p.chat), '');
    const asked = p.push();
    assert.equal(asked.permissionDecision, 'ask');
    assert.match(asked.permissionDecisionReason, texts.asked);
    assert.doesNotMatch(asked.permissionDecisionReason, /Aprovo subir/);
    assert.deepEqual(await has(p), WAITING);
    const { systemMessage } = p.chat.say('Continue.').run.json as { systemMessage: string };
    assert.match(systemMessage, texts.dropped);
    assert.doesNotMatch(systemMessage, /Aprovo subir/);
    assert.deepEqual(await has(p), OPEN);
    // The message arriving late does not bring the request back.
    p.chat.arrive(await syncLine(p), message);
    assert.match(answerOf(p.chat.submit(await syncLine(p), message)), texts.again);
    assert.equal(ended(p.chat), '');
    assert.deepEqual(await has(p), OPEN);
  });

  test(`replay, ${locale}: the same message is refused while it waits and after it closed the write`, async (t) => {
    const p = await boardProject(t, { locale });
    const line = await syncLine(p);
    const { message } = p.chat.say(line);
    assert.match(answerOf(p.chat.submit(line, message)), texts.again);
    assert.match(answerOf(p.chat.submit(line.replace(KEY, 'DEMO-131'), message)), texts.again, 'with another key');
    assert.deepEqual(await has(p), WAITING);
    ended(p.chat);
    const other = await conversation(t, p.root, p.chat.env);
    for (const chat of [p.chat, other]) assert.match(answerOf(chat.submit(line, message)), texts.again);
    assert.deepEqual(await has(p), SYNCED);
  });

  test(`the write reaches the target before the confirmation, ${locale}: the request is dropped with the reason, and the status and the key stay`, async (t) => {
    const p = await boardProject(t, { locale });
    p.chat.say(await syncLine(p));
    await pushed(p);
    const before = await p.item();
    assert.match(ended(p.chat), texts.closed);
    const { requests, ...after } = await p.item();
    assert.equal(requests, undefined);
    assert.deepEqual(after, { ...after, writes: before.writes, keys: before.keys });
    assert.equal((await has(p)).mapped, undefined);
    assert.equal(ended(p.chat), '', 'said once');
  });

  test(`right before the write, ${locale}: the request is confirmed, and the call is refused, even with an approval`, async (t) => {
    const p = await boardProject(t, { locale });
    assert.match(answerOf(p.chat.say(`${await p.line()}\n${await syncLine(p)}`)), texts.approved);
    const denied = p.push();
    assert.equal(denied.permissionDecision, 'deny');
    assert.match(denied.permissionDecisionReason, texts.denied);
    assert.deepEqual(await has(p), SYNCED);
    assert.equal(p.push().permissionDecision, 'deny', 'nor later');
  });
}

test('interrupted turn: the next message confirms the request, with no output', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await syncLine(p));
  assert.equal(p.chat.say('Continue.').run.stdout, '');
  assert.deepEqual(await has(p), SYNCED);
});

test('submit: a key in the wrong format, an old hash, an unknown item or target, nothing open and no message identity are refused, with no request', async (t) => {
  const p = await boardProject(t);
  const line = await syncLine(p);
  const refused: [string, RegExp][] = [
    [line.replace(KEY, 'demo-130'), /a chave demo-130 não tem o formato do Jira/],
    [line.replace(/sha256 [0-9a-f]{64}/, `sha256 ${'0'.repeat(64)}`), /não é o que a linha informou \(hash diferente\)/],
    [line.replace(ITEM, 'jira-DEMO-9'), /o board não tem o item jira-DEMO-9/],
    [line.replace('no jira', 'no trello'), /o destino trello não existe/],
    [`Sincronizei à mão ${ITEM} no jira com a chave ${KEY}`, /não está no formato do board/],
  ];
  for (const [text, reason] of refused) {
    const answer = answerOf(p.chat.say(text));
    assert.match(answer, /- recusada/);
    assert.match(answer, reason);
  }
  const run = p.chat.hook('pre-tool-use', { hook_event_name: 'UserPromptSubmit', prompt: line });
  assert.match(answerOf({ run }), /- recusada .*o Claude Code não disse de que mensagem é a linha.*peça na conversa para marcar/);
  assert.equal(ended(p.chat), '');
  assert.deepEqual(await has(p), OPEN);
  await pushed(p);
  assert.match(answerOf(p.chat.say(line)), /- recusada .*não tem nada a subir para jira/);
});

test('the line only in a text of the model, of a tool, of a subagent or of a skill does not close the write', async (t) => {
  const p = await boardProject(t);
  const line = await syncLine(p);
  const { message } = p.chat.submit(line);
  p.chat.write(...Object.values(notByThePerson(p.chat, line, message)));
  assert.equal(ended(p.chat), '');
  assert.deepEqual(await has(p), WAITING);
});

test('the text changes between the submit and the confirmation: the request is dropped with the reason', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await syncLine(p));
  await p.record(LOTE.replace('caixa', 'balcão'), '2026-11-27T12:00:00.000Z');
  const asked = p.push();
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /"Sincronizei à mão" .*não valeu: .*não é o que a linha informou/);
  assert.deepEqual(await has(p), OPEN);
});

test('one message: the same line twice is one request; two keys for the same write leave none, and the message is handled', async (t) => {
  const p = await boardProject(t);
  const [line, other] = [await syncLine(p), await syncLine(p, 'DEMO-131')];
  const twoKeys = p.chat.say(`${line}\n${other}\n${line}`);
  assert.equal(answerOf(twoKeys).match(/- recusada .*duas chaves diferentes para jira-DEMO-1 no jira, e nenhuma vale/g)?.length, 3);
  assert.doesNotMatch(answerOf(twoKeys), /- recebida/);
  for (const text of [line, other]) assert.match(answerOf(p.chat.submit(text, twoKeys.message)), TEXTS['pt-BR'].again);
  assert.equal(ended(p.chat), '');
  assert.deepEqual(await has(p), OPEN);

  const twice = answerOf(p.chat.say(`${line}\n${line}.`));
  assert.doesNotMatch(twice, /recusada/);
  assert.match(twice, /\n- recebida, a confirmar .*ela conta uma vez só/);
  assert.deepEqual(await has(p), WAITING);
  ended(p.chat);
  assert.deepEqual(await has(p), SYNCED);
});

test('withdrawing the approval does not cancel the sync line, and says so', async (t) => {
  const stays = /A linha "Sincronizei à mão" enviada para jira-DEMO-1 no jira não é um aval: ela não foi cancelada/;
  const p = await boardProject(t);
  const both = answerOf(p.chat.say(`${await p.line()}\n${await syncLine(p)}\n${WITHDRAW}`));
  assert.match(both, /- gravada \(Retiro .*aval retirado/);
  assert.match(both, stays);
  assert.deepEqual(await has(p), WAITING);
  const terminal = () => (runBoard(p.root, 'command', { prompt: WITHDRAW }, p.chat.env).json as { results: { ok: boolean; message: string }[] }).results[0]!;
  assert.equal(terminal().ok, false);
  assert.match(terminal().message, /não tem aval do board para jira\. A linha/);
  assert.match(terminal().message, stays);
  ended(p.chat);
  assert.deepEqual(await has(p), SYNCED);
  assert.doesNotMatch(terminal().message, stays, 'nothing waits any more');
});

test('approve and sync in one message: the write is closed in either order, and an approval after it is dropped with the reason', async (t) => {
  for (const order of ['approve first', 'sync first']) {
    const p = await boardProject(t);
    const lines = [await p.line(), await syncLine(p)];
    p.chat.say((order === 'sync first' ? lines.reverse() : lines).join('\n'));
    assert.deepEqual((await has(p)).waiting.sort(), ['approve', 'synced'], order);
    const said = ended(p.chat);
    if (order === 'sync first') assert.match(said, /^Fábrica, board: estas linhas "Aprovo subir" .*\n- jira-DEMO-1 para jira: .*foi marcada como sincronizada à mão/);
    else assert.equal(said, '');
    assert.deepEqual(await has(p), SYNCED, order);
    assert.equal(p.push().permissionDecision, 'deny', order);
  }
});

test('an approval does not let the write through while a sync line of it waits, of this session or of another', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await p.line());
  ended(p.chat);
  assert.ok((await p.target()).approval);
  const other = await conversation(t, p.root, p.chat.env);
  other.submit(await syncLine(p));
  const asked = p.push();
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /não valeu: falta confirmar\./);
  assert.equal((await p.target()).approval!.used, false);
  other.say('Continue.');
  assert.equal(p.push().permissionDecision, 'allow', 'the line was discarded');

  const q = await boardProject(t);
  q.chat.say(await q.line());
  q.chat.submit(await syncLine(q));
  assert.equal(q.push().permissionDecision, 'ask');
});

test('a sync line left by a conversation that ended says nothing about a later write of the item', async (t) => {
  const p = await boardProject(t);
  const other = await conversation(t, p.root, p.chat.env);
  other.submit(await syncLine(p));
  assert.equal(p.push().permissionDecision, 'ask', 'the line is about this write');
  await pushed(p);
  const [call] = await p.record(LOTE.replace('Ação no caixa.', 'Outro texto.'), '2026-11-28T11:00:00.000Z');
  assert.deepEqual((await p.item()).requests?.map((r) => r.kind), ['synced'], 'the old request is still there');
  p.chat.say(await p.line());
  const run = p.chat.use(call!.tool, call!.args);
  const { permissionDecision, permissionDecisionReason } = (run.json as { hookSpecificOutput: Record<string, string> }).hookSpecificOutput;
  assert.equal(permissionDecision, 'allow', permissionDecisionReason);
  assert.doesNotMatch(answerOf(p.chat.submit(WITHDRAW)), /Sincronizei à mão/);
});

test('the map of keys busy: nothing is closed and the request waits; the next end of turn records both', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await syncLine(p));
  const lock = join(p.store.dir, 'keys.json.lock');
  writeFileSync(lock, `1:${randomUUID()}:${Date.now()}`);
  assert.equal(ended(p.chat), '');
  assert.deepEqual(await has(p), WAITING);
  rmSync(lock);
  ended(p.chat);
  assert.deepEqual(await has(p), SYNCED);
});

test('the process dies between the map of keys and the item: the request is still there, and the next hook finishes', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await syncLine(p));
  const dying = Object.create(p.store) as BoardStore;
  dying.addKeys = async (keys) => {
    await p.store.addKeys(keys);
    throw new Error('died');
  };
  await assert.rejects(confirmRequests(dying, { session: p.chat.session }, () => ({ confirmed: true })), /died/);
  assert.deepEqual(await has(p), { ...WAITING, mapped: ITEM });
  ended(p.chat);
  assert.deepEqual(await has(p), SYNCED);
});

test('only the target of the line is closed', async (t) => {
  const p = await boardProject(t, { github: true });
  p.chat.say(await syncLine(p));
  ended(p.chat);
  const { jira, github } = (await p.store.readItem<Item>(ITEM))!.writes[0]!.targets;
  assert.deepEqual([jira!.status, github!.status], ['synced-manually', 'to-push']);
});
