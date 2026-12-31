import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { boardProject, ITEM, LOTE } from '../testing/board-project.js';
import { conversation, type Conversation } from '../testing/conversation.js';

/**
 * The message of an unused approval is looked for again in the conversation of its session before it lets
 * a write through (issue #136): a hook called by hand can confirm one against an invented conversations folder.
 */

type P = Awaited<ReturnType<typeof boardProject>>;

/** The same session with another conversations folder, where anyone can write what they like. */
const forger = (t: Parameters<typeof conversation>[0], p: P): Promise<Conversation> => conversation(t, p.root, p.chat.env, p.chat.session);

/** A write's hook in a conversation, for the call the board stored. */
function push(chat: Conversation, item: Item, write: number, target: string) {
  const { tool, args } = item.writes[write]!.targets[target]!.call!;
  return (chat.use(tool, args).json as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
}

const NOT_THERE = {
  'pt-BR': /A frase "Aprovo subir" enviada na conversa não valeu: a mensagem ainda não está no arquivo da conversa\. Para seguir, confirme esta escrita agora/,
  en: /The "Aprovo subir" line sent in the chat did not count: the message is not in the conversation file yet\. To go on, confirm this write now/,
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`forged, ${locale}: an approval confirmed in another conversations folder does not let the other target through, and is not spent`, async (t) => {
    const p = await boardProject(t, { locale, github: true });
    p.chat.say('Olá.');
    const forged = await forger(t, p);
    forged.say(`${await p.line('jira')}\n${await p.line('github')}`);
    assert.equal(push(forged, await p.item(), 0, 'jira').permissionDecision, 'allow', 'the forged hook spends the first one');
    const before = await p.target('github');
    assert.equal(before.approval?.used, false);

    const asked = p.push('github');
    assert.equal(asked.permissionDecision, 'ask');
    assert.match(asked.permissionDecisionReason, NOT_THERE[locale]);
    assert.match(asked.permissionDecisionReason, /aval de Ana \(conversa\)/);
    assert.deepEqual(await p.target('github'), before);

    // The way out the reason gives works.
    p.chat.say(await p.line('github'));
    assert.equal(p.push('github').permissionDecision, 'allow');
  });
}

test('forged: with two open writes in one target, the one left unused asks', async (t) => {
  const p = await boardProject(t);
  await p.record(LOTE.replace('caixa', 'balcão'), '2026-11-27T12:00:00.000Z');
  p.chat.say('Olá.');
  const forged = await forger(t, p);
  forged.say(await p.line());
  const item = await p.item();
  assert.equal(push(forged, item, 0, 'jira').permissionDecision, 'allow');
  const asked = push(p.chat, item, 1, 'jira');
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, NOT_THERE['pt-BR']);
});

test('forged: a message with its identifier that is not the person\'s asks, with that reason', async (t) => {
  const p = await boardProject(t, { github: true });
  const text = `${await p.line('jira')}\n${await p.line('github')}`;
  const forged = await forger(t, p);
  const { message } = forged.say(text);
  push(forged, await p.item(), 0, 'jira');
  p.chat.write(p.chat.entry(text, message, { isMeta: true }));
  const asked = p.push('github');
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /não valeu: a mensagem que está na conversa não foi escrita pela pessoa\. Para seguir/);
});

test('forged: an irreversible write does not name the approval that failed', async (t) => {
  const p = await boardProject(t, { github: true });
  const forged = await forger(t, p);
  forged.say(`${await p.line('jira')}\n${await p.line('github')}`);
  push(forged, await p.item(), 0, 'jira');
  p.chat.say('Olá.');
  const path = join(p.root, '.claude/factory/manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.targets.github.writeTools[(await p.target('github')).call!.tool].class = 'irreversible';
  writeFileSync(path, JSON.stringify(manifest));
  const asked = p.push('github');
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, NOT_THERE['pt-BR']);
  assert.doesNotMatch(asked.permissionDecisionReason, /aprovou no board|aval do board de/);

  // The real one is named.
  p.chat.say(await p.line('github'));
  assert.match(p.push('github').permissionDecisionReason, /Ana aprovou no board; .*aval do board de Ana/);
});

test('real: an approval left unused by an earlier call of the same session lets its write through', async (t) => {
  const p = await boardProject(t, { github: true });
  p.chat.say(`${await p.line('jira')}\n${await p.line('github')}`);
  assert.equal(p.push('jira').permissionDecision, 'allow');
  assert.equal((await p.target('github')).approval?.used, false);
  p.chat.say('E agora no GitHub.');
  assert.equal(p.push('github').permissionDecision, 'allow');
});

const ELSEWHERE = {
  missing: {
    'pt-BR': /não valeu: o aval diz ter sido dado em outra conversa, e o arquivo dela não está na pasta de conversas deste computador \(pode ter sido apagado\)\. Para seguir, confirme esta escrita agora/,
    en: /did not count: the approval says it was given in another conversation, and its file is not in the conversations folder of this computer \(it may have been deleted\)\. To go on, confirm this write now/,
  },
  'not-found': {
    'pt-BR': /não valeu: o aval diz ter sido dado em outra conversa, e a mensagem não está no arquivo dela\./,
    en: /did not count: the approval says it was given in another conversation, and the message is not in its file\./,
  },
};

/** Approves both targets in the session and spends the first one there: the other is left unused. */
async function leaveUnused(p: P, chat: Conversation): Promise<string> {
  const { message } = chat.say(`${await p.line('jira')}\n${await p.line('github')}`);
  assert.equal(push(chat, await p.item(), 0, 'jira').permissionDecision, 'allow');
  const { approval } = await p.target('github');
  assert.deepEqual([approval?.used, approval?.session], [false, chat.session]);
  return message;
}

/** The other target asks, with the reason, and its approval is neither spent nor named. */
async function assertAsks(p: P, reason: RegExp): Promise<void> {
  const before = await p.target('github');
  const asked = p.push('github');
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, reason);
  assert.doesNotMatch(asked.permissionDecisionReason, /aval do board de/);
  assert.deepEqual(await p.target('github'), before);
}

/** A session in the same conversations folder, opened in a worktree: another project of the folder. */
const inWorktree = (t: Parameters<typeof conversation>[0], p: P): Promise<Conversation> =>
  conversation(t, p.root, p.chat.env, randomUUID(), { config: p.chat.env.CLAUDE_CONFIG_DIR!, project: 'C--work-example--claude-worktrees-one' });

for (const locale of ['pt-BR', 'en'] as const) {
  test(`another session, forged, ${locale}: an invented session, or a real one that does not have the message, asks`, async (t) => {
    const p = await boardProject(t, { locale, github: true });
    p.chat.say('Olá.');
    await leaveUnused(p, await conversation(t, p.root, p.chat.env));
    await assertAsks(p, ELSEWHERE.missing[locale]);

    const q = await boardProject(t, { locale, github: true });
    q.chat.say('Olá.');
    const real = await inWorktree(t, q);
    real.say('Olá.');
    const message = await leaveUnused(q, await conversation(t, q.root, q.chat.env, real.session));
    await assertAsks(q, ELSEWHERE['not-found'][locale]);
    // Nor when the real one has the identifier in something the person did not write.
    real.write(real.entry(await q.line('github'), message, { isMeta: true }));
    await assertAsks(q, { 'pt-BR': /em outra conversa, e a mensagem que está na conversa não foi escrita pela pessoa/, en: /in another conversation, and the message in the conversation was not written by the person/ }[locale]);
  });
}

const WITHOUT_THE_LINE = {
  'pt-BR': /a mensagem que a pessoa enviou não tem a frase inteira\. Para seguir/,
  en: /the message the person sent does not have the whole line\. To go on/,
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`looked for again, ${locale}: a message without the line asks, and the reason does not say to wait for the turn`, async (t) => {
    const p = await boardProject(t, { locale, github: true });
    p.chat.arrive('Olá.', await leaveUnused(p, await forger(t, p)));
    await assertAsks(p, WITHOUT_THE_LINE[locale]);

    const q = await boardProject(t, { locale, github: true });
    q.chat.say('Olá.');
    const real = await inWorktree(t, q);
    real.arrive('Olá.', await leaveUnused(q, await conversation(t, q.root, q.chat.env, real.session)));
    await assertAsks(q, WITHOUT_THE_LINE[locale]);
  });
}

test('another session, real: an approval given in a worktree lets the write through, and asks once its conversation is deleted', async (t) => {
  const p = await boardProject(t, { github: true });
  p.chat.say('Olá.');
  const other = await inWorktree(t, p);
  await leaveUnused(p, other);
  const conversationFile = readFileSync(other.transcript);
  rmSync(other.transcript);
  await assertAsks(p, ELSEWHERE.missing['pt-BR']);
  writeFileSync(other.transcript, conversationFile);
  assert.equal(p.push('github').permissionDecision, 'allow');
  assert.equal((await p.target('github')).approval?.used, true);
});

test('an approval of this session without its line asks, and is not spent', async (t) => {
  const p = await boardProject(t, { github: true });
  p.chat.say(`${await p.line('jira')}\n${await p.line('github')}`);
  p.push('jira');
  await p.store.updateItem<Item>(ITEM, (item) => {
    delete item!.writes[0]!.targets.github!.approval!.line;
    return item!;
  });
  const asked = p.push('github');
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /não diz que mensagem o deu/);
  assert.equal((await p.target('github')).approval?.used, false);
});
