import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { boardProject, ITEM, LOTE } from '../testing/board-project.js';
import { conversation, type Conversation } from '../testing/conversation.js';

/**
 * An unused approval of this session is looked for again in the conversation before it lets a write
 * through (issue #136): a hook called by hand can confirm one against an invented conversations folder.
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
  'pt-BR': /A linha "Aprovo subir" enviada na conversa não valeu: a mensagem ainda não está no arquivo da conversa\. Para seguir, confirme esta escrita agora/,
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
  assert.match(asked.permissionDecisionReason, /não valeu: a mensagem que está na conversa não foi escrita pela pessoa/);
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

test('another session: its approval lets the write through, without its conversation being read', async (t) => {
  const p = await boardProject(t, { github: true });
  const other = await conversation(t, p.root, p.chat.env);
  other.say(`${await p.line('jira')}\n${await p.line('github')}`);
  assert.equal(push(other, await p.item(), 0, 'jira').permissionDecision, 'allow');
  p.chat.say('Olá.');
  assert.equal(p.push('github').permissionDecision, 'allow');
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
