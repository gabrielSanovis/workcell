import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { textHash } from '../lote/normalize.js';
import { pendingWrites, toCard } from '../board/view.js';
import type { PersonMessageReason } from '../provider/adapter.js';
import { answerOf, boardProject, ITEM, LOTE } from '../testing/board-project.js';
import { conversation, notByThePerson } from '../testing/conversation.js';

/**
 * "Aprovo subir" in two stages (issue #135): the submit hook leaves a request, and the write only goes
 * without a question once the person's message is in the transcript. The generated hooks run as processes.
 */

type P = Awaited<ReturnType<typeof boardProject>>;

/** No approval was recorded, the request waits, and the write is asked about. */
async function assertWaiting(p: P, reason: RegExp, name: string): Promise<void> {
  const asked = p.push();
  assert.equal(asked.permissionDecision, 'ask', name);
  assert.match(asked.permissionDecisionReason, reason, name);
  assert.match(String(JSON.parse(String(asked.updatedInput!.fields)).description), /aval de Ana \(conversa\)_$/, name);
  assert.equal((await p.target()).approval, undefined, name);
  assert.equal((await p.item()).requests?.length, 1, name);
}

const RECEIVED = {
  'pt-BR': /- recebida, a confirmar \(Aprovo subir .*\): linha recebida; falta confirmar: antes da próxima escrita/,
  en: /- received, to be confirmed \(Aprovo subir .*\): line received; it is still to be confirmed: before the next write/,
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`submit, ${locale}: a valid line leaves a request and the answer says it waits, not that the approval was recorded`, async (t) => {
    const p = await boardProject(t, { locale });
    const line = await p.line();
    const before = Date.now();
    const sent = p.chat.submit(`Olá.\n  ${line}  \nTchau.`);
    assert.match(answerOf(sent), RECEIVED[locale]);
    assert.doesNotMatch(answerOf(sent), /gravad|recorded/);
    const item = await p.item();
    const [request] = item.requests!;
    assert.deepEqual(item.requests, [{ kind: 'approve', target: 'jira', line, session: p.chat.session, message: sent.message, by: 'Ana', at: request!.at }]);
    assert.ok(Date.parse(request!.at) >= before);
    assert.equal(item.writes[0]!.targets.jira!.approval, undefined);
    assert.deepEqual(pendingWrites([item]).map((w) => w.approved), [false]);
    assert.equal(toCard(item, true).writes[0]!.targets.jira!.approved, false);
    p.chat.submit(`${line}\n${line}`, sent.message);
    assert.equal((await p.item()).requests!.length, 1, 'the same line of the same message is one request');
  });
}

test('submit: an old hash, an unknown item or target, a line out of the format and a message without identity are refused, with no request', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const refused: [string, RegExp][] = [
    [`Aprovo subir ${ITEM} para jira (sha256 ${'0'.repeat(64)})`, /hash diferente/],
    [line.replace(ITEM, 'jira-DEMO-9'), /o board não tem o item jira-DEMO-9/],
    [line.replace('Aprovo', 'aprovo'), /não está no formato do board/],
    [line.replace('para jira', 'para trello'), /o destino trello não existe/],
    [`Aprovo subir ${ITEM} pra jira`, /não está no formato do board/],
  ];
  for (const [text, reason] of refused) {
    const answer = answerOf(p.chat.say(text));
    assert.match(answer, /- recusada/);
    assert.match(answer, reason);
  }
  for (const input of [{}, { prompt_id: 'x', session_id: undefined }]) {
    const run = p.chat.hook('pre-tool-use', { hook_event_name: 'UserPromptSubmit', prompt: line, ...input });
    assert.match(answerOf({ run }), /- recusada .*o Claude Code não disse de que mensagem é a linha/);
  }
  assert.equal((await p.item()).requests, undefined);
  assert.equal(p.push().permissionDecision, 'ask');
});

test('with the message in the transcript, the next write goes without a question, with the board stamp, once', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.say(`Pode subir.\n${line}`);
  const { at } = (await p.item()).requests![0]!;
  const allowed = p.push();
  assert.equal(allowed.permissionDecision, 'allow', allowed.permissionDecisionReason);
  assert.match(String(JSON.parse(String(allowed.updatedInput!.fields)).description), /aval de Ana \(board\)_$/);
  const { approval, hashes } = await p.target();
  assert.deepEqual(approval, { by: 'Ana', at, hashes: Object.values(hashes), used: true, usedAt: approval!.usedAt, session: p.chat.session, message, line });
  assert.equal((await p.item()).requests, undefined);
  assert.equal(p.push().permissionDecision, 'ask');
});

test('a submit hook called by hand, without the message in the transcript, does not approve; the message arriving late does', async (t) => {
  const p = await boardProject(t);
  p.chat.say('Olá.');
  const line = await p.line();
  const { message } = p.chat.submit(line);
  await assertWaiting(p, /A frase "Aprovo subir" enviada na conversa não valeu: a mensagem ainda não está no arquivo da conversa\. Para seguir, confirme esta escrita agora; .* envie a frase de novo/, 'forged');
  p.chat.arrive(line, message);
  assert.equal(p.push().permissionDecision, 'allow', 'the request was kept');
});

test('the line only in a text of the model, of a tool, of a subagent or of a skill does not approve', async (t) => {
  const p = await boardProject(t);
  const line = await p.line();
  const { message } = p.chat.submit(line);
  for (const [name, entry] of Object.entries(notByThePerson(p.chat, line, message))) {
    rmSync(p.chat.transcript, { force: true });
    p.chat.write(entry);
    await assertWaiting(p, /não foi escrita pela pessoa/, name);
  }
  // Nor when the message exists, is the person's, and does not have the line.
  rmSync(p.chat.transcript);
  p.chat.arrive('Olá.', message);
  p.chat.write(...Object.values(notByThePerson(p.chat, line, message)));
  await assertWaiting(p, /não tem a frase inteira/, 'all, after a message without the line');
});

const REASONS: Record<PersonMessageReason, { 'pt-BR': RegExp; en: RegExp }> = {
  missing: { 'pt-BR': /o arquivo da conversa ainda não existe/, en: /the conversation file does not exist yet/ },
  unreadable: { 'pt-BR': /não deu para ler o arquivo da conversa/, en: /the conversation file could not be read/ },
  'path-refused': { 'pt-BR': /não é o desta sessão/, en: /is not the one of this session/ },
  'not-found': { 'pt-BR': /ainda não está no arquivo da conversa/, en: /is not in the conversation file yet/ },
  'not-person': {
    'pt-BR': /a mensagem conferida é um comando de barra ou não foi escrita pela pessoa; se você enviou a frase com o Claude trabalhando, espere o fim do turno e envie de novo\./,
    en: /the message that was checked is a slash command or was not written by the person; if you sent the line while Claude was working, wait for the end of the turn and send it again\./,
  },
  'other-session': { 'pt-BR': /é de outra sessão/, en: /is of another session/ },
  'unknown-format': { 'pt-BR': /não conhece o formato da mensagem/, en: /does not know the format of the message/ },
  'line-missing': {
    'pt-BR': /a mensagem conferida não tem a frase inteira; se você enviou a frase com o Claude trabalhando, espere o fim do turno e envie de novo\./,
    en: /the message that was checked does not have the whole line; if you sent the line while Claude was working, wait for the end of the turn and send it again\./,
  },
};
const HOW_TO = { 'pt-BR': /Para seguir, confirme esta escrita agora; .* envie a frase de novo como mensagem na conversa/, en: /To go on, confirm this write now; .* send the line again as a message in the chat/ };

for (const locale of ['pt-BR', 'en'] as const) {
  test(`not confirmed, ${locale}: a missing or unreadable transcript, and every other reason, asks and says why and how to go on`, async (t) => {
    const p = await boardProject(t, { locale });
    const line = await p.line();
    const { chat } = p;
    const { message } = chat.submit(line);
    const arrange: Record<PersonMessageReason, () => void> = {
      missing: () => {},
      unreadable: () => chat.write(chat.entry(line, message), '{"type":"user","promp'),
      'path-refused': () => {},
      'not-found': () => chat.arrive(line, randomUUID()),
      'not-person': () => chat.write(chat.entry(line, message, { isMeta: true })),
      'other-session': () => chat.write(chat.entry(line, message, { sessionId: randomUUID() })),
      'unknown-format': () => chat.write(chat.entry({ text: line }, message)),
      'line-missing': () => chat.arrive('Olá.', message),
    };
    for (const [reason, prepare] of Object.entries(arrange) as [PersonMessageReason, () => void][]) {
      rmSync(chat.transcript, { force: true });
      prepare();
      const path = chat.transcript;
      if (reason === 'path-refused') chat.env.CLAUDE_CONFIG_DIR = join(p.root, 'elsewhere');
      await assertWaiting(p, REASONS[reason][locale], reason);
      await assertWaiting(p, HOW_TO[locale], reason);
      if (reason === 'path-refused') chat.env.CLAUDE_CONFIG_DIR = join(path, '../../..');
    }
    rmSync(chat.transcript);
    chat.arrive(line, message);
    assert.equal(p.push().permissionDecision, 'allow');
  });
}

/**
 * Measured on 2.1.355, in the terminal (issue #152): the submit hook of a message sent while Claude works gets
 * the identifier of the turn in progress, and the message goes into the transcript later, with another one.
 * The message checked is the one that started the turn, whatever it is.
 */
const TURNS: { by: string; text: string; over?: Record<string, unknown>; reason: PersonMessageReason }[] = [
  { by: 'a message', text: 'Olá.', reason: 'line-missing' },
  { by: 'a slash command', text: '<command-message>factory-refine</command-message>\n<command-name>/factory-refine</command-name>\n<command-args>12</command-args>', reason: 'not-person' },
  { by: 'a task notice', text: '<task-notification>ok</task-notification>', over: { origin: { kind: 'task-notification' }, promptSource: 'system' }, reason: 'not-person' },
];

for (const locale of ['pt-BR', 'en'] as const) for (const { by, text, over, reason: why } of TURNS) {
  test(`sent while Claude works in a turn started by ${by}, ${locale}: the write asks, nothing is approved, and the reason says to wait and send it again`, async (t) => {
    const p = await boardProject(t, { locale });
    const { chat } = p;
    const line = await p.line();
    const turn = randomUUID();
    chat.write(chat.entry(text, turn, over));
    chat.submit(line, turn);
    const reason = REASONS[why][locale];
    await assertWaiting(p, reason, 'the message is not in the transcript yet');
    chat.write(chat.entry(line, randomUUID(), { entrypoint: 'cli', promptSource: 'queued' }));
    await assertWaiting(p, reason, 'the message is there, with another identifier');
    const notice = (chat.say('Olá.').run.json as { systemMessage: string }).systemMessage;
    assert.match(`${notice}.`, reason);
    if (locale === 'pt-BR') assert.doesNotMatch(notice, /linha/);
    assert.equal((await p.item()).requests, undefined);
    assert.equal((await p.target()).approval, undefined);
    chat.say(line);
    assert.equal(p.push().permissionDecision, 'allow', 'sent again after the turn, it counts');
  });
}

test('the text changes between the submit and the confirmation: the request is dropped, with the reason, and approves nothing', async (t) => {
  const p = await boardProject(t);
  const { call } = await p.target();
  p.chat.say(await p.line());
  const other = 'Outro texto.';
  const args = { issue_key: 'DEMO-1', fields: JSON.stringify({ description: other }) };
  await p.store.updateItem<Item>(ITEM, (item) => {
    const tw = item!.writes[0]!.targets.jira!;
    Object.assign(tw, { fields: { description: other }, hashes: { description: textHash(other) }, call: { ...tw.call, args } });
    return item!;
  });
  const push = () => (p.chat.use(call!.tool, args).json as { hookSpecificOutput: ReturnType<P['push']> }).hookSpecificOutput;
  const asked = push();
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /não valeu: o texto de jira-DEMO-1 para jira não é o que a frase aprovou \(hash diferente\)/);
  assert.deepEqual([(await p.item()).requests, (await p.target()).approval], [undefined, undefined]);
  assert.doesNotMatch(push().permissionDecisionReason, /não valeu/, 'said once');
});

test('another write recorded between the submit and the confirmation: the request stays through it, and is then dropped', async (t) => {
  const p = await boardProject(t);
  p.chat.say(await p.line());
  await p.record(LOTE.replace('caixa', 'balcão'), '2026-11-27T12:00:00.000Z');
  assert.equal((await p.item()).requests?.length, 1, 'recording a batch keeps the request');
  assert.match(p.push().permissionDecisionReason, /não valeu: .*hash diferente/);
  const item = await p.item();
  assert.deepEqual([item.requests, ...item.writes.map((w) => w.targets.jira!.approval)], [undefined, undefined, undefined]);
});

const NO_RECORD = { 'pt-BR': /O aval do board desta escrita não diz que mensagem o deu .*envie a linha "Aprovo subir" de novo/, en: /The board approval of this write does not say which message gave it .*send the "Aprovo subir" line again/ };

for (const locale of ['pt-BR', 'en'] as const) {
  test(`a board from before the update, ${locale}: it opens, its approval asks, and the line sent again approves`, async (t) => {
    const p = await boardProject(t, { locale });
    const line = await p.line();
    await p.store.updateItem<Item>(ITEM, (item) => {
      const tw = item!.writes[0]!.targets.jira!;
      tw.approval = { by: 'Ana', at: '2026-11-27T11:30:00.000Z', hashes: Object.values(tw.hashes), used: false };
      return item!;
    });
    const asked = p.push();
    assert.equal(asked.permissionDecision, 'ask');
    assert.match(asked.permissionDecisionReason, NO_RECORD[locale]);
    assert.equal((await p.target()).approval!.used, false);
    p.chat.say(line);
    assert.equal(p.push().permissionDecision, 'allow');
  });
}

test('one message approves the item in two targets; with one line wrong, the other still counts', async (t) => {
  const p = await boardProject(t, { github: true });
  const [jira, github] = [await p.line('jira'), await p.line('github')];
  const wrong = answerOf(p.chat.say(`${jira.replace(/sha256 ./, 'sha256 ')}\n${github}`));
  assert.match(wrong, /- recusada \(Aprovo subir jira-DEMO-1 para jira .*\n- recebida, a confirmar \(Aprovo subir jira-DEMO-1 para github /);
  assert.equal(p.push('jira').permissionDecision, 'ask');
  assert.equal(p.push('github').permissionDecision, 'allow');

  const { message } = p.chat.say(`${jira}\n${github}`);
  assert.deepEqual((await p.item()).requests!.map((r) => [r.target, r.message]), [['jira', message], ['github', message]]);
  assert.equal(p.push('jira').permissionDecision, 'allow');
  assert.equal(p.push('github').permissionDecision, 'allow');
});

test('a request of another session is not confirmed here', async (t) => {
  const p = await boardProject(t);
  const other = await conversation(t, p.root, p.chat.env);
  p.chat.say('Olá.');
  other.say(await p.line());
  assert.equal(p.push().permissionDecision, 'ask');
  const item = await p.item();
  assert.deepEqual([item.requests?.map((r) => r.session), item.writes[0]!.targets.jira!.approval], [[other.session], undefined]);
});
