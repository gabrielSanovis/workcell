import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { answerOf, boardProject, ITEM } from '../testing/board-project.js';
import { conversation, type Conversation } from '../testing/conversation.js';
import { BOARD_BUNDLE } from './config.js';
import type { Item } from './items.js';
import type { BoardData, CardTarget, PendingWrite } from './view.js';

/** What the board's server says about a line still to confirm (issue #139): the generated hooks and server run as processes. */

type P = Awaited<ReturnType<typeof boardProject>>;

/** The project's own server, as the provider starts it, over the board of the test. */
async function serverOf(t: { after: (fn: () => Promise<void>) => void }, p: P) {
  const env = { ...process.env, ...p.chat.env, CLAUDE_PROJECT_DIR: p.root } as Record<string, string>;
  const client = new Client({ name: 'test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(p.root, BOARD_BUNDLE), 'serve'], env, stderr: 'ignore' }));
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as CallToolResult;
  const textOf = (r: CallToolResult) => (r.content[0] as { text: string }).text;

  const pending = async (target = 'jira'): Promise<{ text: string; write: PendingWrite }> => {
    const text = textOf(await call('pending', { item: ITEM, target }));
    return { text, write: (JSON.parse(text.slice(text.indexOf('['))) as PendingWrite[])[0]! };
  };
  const open = async (): Promise<{ text: string; write: CardTarget }> => {
    const result = await call('open_board', { filter: { item: ITEM } });
    return { text: textOf(result), write: (result.structuredContent as unknown as BoardData).items[0]!.writes[0]!.targets.jira! };
  };
  return { pending, open };
}

const endTurn = (chat: Conversation) => chat.hook('stop', { hook_event_name: 'Stop', stop_hook_active: false });

const TEXT = {
  'pt-BR': { note: /^Linha de aval enviada em 20.*ainda não vale/, label: /jira a subir \(aval a confirmar\)/, approved: /jira a subir \(com aval do board\)/ },
  en: { note: /^Approval line sent on 20.*does not count yet/, label: /jira to push \(approval to be confirmed\)/, approved: /jira to push \(with board approval\)/ },
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`${locale}: pending and the detail show the line as waiting, not approved, until it is confirmed`, async (t) => {
    const p = await boardProject(t, { locale });
    const { pending, open } = await serverOf(t, p);
    const text = TEXT[locale];
    assert.deepEqual([(await pending()).write.approved, (await open()).write.approved], [undefined, undefined]);

    const { message } = p.chat.say(await p.line());
    const [listed, detail] = [await pending(), await open()];
    assert.equal(listed.write.approved, false);
    assert.deepEqual(listed.write.waiting!.map((w) => w.kind), ['approve']);
    assert.match(listed.write.waiting![0]!.note, text.note);
    assert.deepEqual([detail.write.approved, detail.write.waiting!.length, detail.write.withdrawable], [false, 1, true]);
    assert.match(detail.text, text.label);
    for (const out of [listed.text, detail.text, JSON.stringify(detail.write)]) for (const id of [message, p.chat.session]) assert.ok(!out.includes(id));

    endTurn(p.chat);
    const [after, shown] = [await pending(), await open()];
    assert.deepEqual([after.write.approved, after.write.waiting], [true, undefined]);
    assert.deepEqual([shown.write.approved, shown.write.waiting], [true, undefined]);
    assert.match(shown.text, text.approved);
  });
}

test('withdrawing removes the waiting state at once, and the other target keeps its own', async (t) => {
  const p = await boardProject(t, { github: true });
  const { pending } = await serverOf(t, p);
  p.chat.say(`${await p.line('jira')}\n${await p.line('github')}\nRetiro o aval de ${ITEM} para jira`);
  const [jira, github] = [(await pending('jira')).write, (await pending('github')).write];
  assert.deepEqual([jira.waiting, jira.approved, github.waiting?.length, github.approved], [undefined, undefined, 1, false]);
});

test('an approval without its message is not approved, and says why; it can still be withdrawn', async (t) => {
  const p = await boardProject(t);
  const { pending, open } = await serverOf(t, p);
  await p.store.updateItem<Item>(ITEM, (item) => {
    const tw = item!.writes[0]!.targets.jira!;
    tw.approval = { by: 'Ana', at: '2026-11-27T11:30:00.000Z', hashes: Object.values(tw.hashes), used: false };
    return item!;
  });
  const [listed, detail] = [await pending(), await open()];
  assert.deepEqual([listed.write.approved, detail.write.approved, detail.write.withdrawable], [false, false, true]);
  assert.match(listed.write.approvalNote!, /não diz que mensagem o deu .*não vale\. Para aprovar, envie a linha de novo/);
  assert.match(detail.text, /aval sem a mensagem que o deu, não vale/);
  assert.match(answerOf(p.chat.say(`Retiro o aval de ${ITEM} para jira`)), /- gravada/);
  assert.deepEqual([(await pending()).write.approved, (await open()).write.withdrawable], [undefined, undefined]);
});

test('a line left by another conversation waits with its date and the way out; an approval given here hides it', async (t) => {
  const p = await boardProject(t);
  const { pending, open } = await serverOf(t, p);
  const other = await conversation(t, p.root, p.chat.env);
  other.say(await p.line());
  const sentAt = (await p.item()).requests![0]!.at;
  p.chat.say('Olá.');
  const left = (await pending()).write;
  assert.deepEqual([left.approved, left.waiting!.map((w) => w.at)], [false, [sentAt]]);
  assert.ok(left.waiting![0]!.note.includes(sentAt));
  assert.match(left.waiting![0]!.note, /Para seguir em outra conversa, envie a linha de novo lá, ou retire o aval\.$/);

  p.chat.say(await p.line());
  endTurn(p.chat);
  assert.deepEqual((await p.item()).requests!.map((r) => r.session), [other.session], 'the old request is still there');
  const [listed, detail] = [await pending(), await open()];
  assert.deepEqual([listed.write.approved, listed.write.waiting, detail.write.approved, detail.write.waiting], [true, undefined, true, undefined]);

  // Withdrawing takes both, so nothing comes back as waiting.
  p.chat.say(`Retiro o aval de ${ITEM} para jira`);
  const { write } = await pending();
  assert.deepEqual([write.approved, write.waiting], [undefined, undefined]);
});
