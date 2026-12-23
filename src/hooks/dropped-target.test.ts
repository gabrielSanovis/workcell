import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item, TargetWrite } from '../board/items.js';
import { textHash } from '../lote/normalize.js';
import { boardProject, ITEM } from '../testing/board-project.js';
import type { Conversation } from '../testing/conversation.js';

/** A write that drops a request of the same item for another target tells the person (issue #139). */

type Output = { systemMessage?: string; hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };

const push = (chat: Conversation, tw: TargetWrite): Output => chat.use(tw.call!.tool, tw.call!.args).json as Output;

const NOTICE = {
  'pt-BR': /^Fábrica, board: .*foram descartadas; .*\n- jira-DEMO-1 para github: .*hash diferente[^\n]*$/,
  en: /^Factory, board: .*were discarded; .*\n- jira-DEMO-1 for github: .*different hash[^\n]*$/,
};

for (const locale of ['pt-BR', 'en'] as const) {
  test(`${locale}: the write is decided as usual, and the dropped request for the other target is told once, apart from the reason`, async (t) => {
    const p = await boardProject(t, { locale, github: true });
    p.chat.say(`${await p.line('jira')}\n${await p.line('github')}`);
    await p.store.updateItem<Item>(ITEM, (item) => {
      Object.assign(item!.writes[0]!.targets.github!, { fields: { body: 'Outro texto.' }, hashes: { body: textHash('Outro texto.') } });
      return item!;
    });

    const allowed = push(p.chat, await p.target('jira'));
    assert.equal(allowed.hookSpecificOutput.permissionDecision, 'allow');
    assert.match(allowed.systemMessage!, NOTICE[locale]);
    assert.doesNotMatch(allowed.hookSpecificOutput.permissionDecisionReason, /github/);
    assert.deepEqual([(await p.item()).requests, (await p.target('github')).approval], [undefined, undefined]);

    const again = push(p.chat, await p.target('jira'));
    assert.deepEqual([again.hookSpecificOutput.permissionDecision, again.systemMessage], ['ask', undefined]);
  });
}

test('a request dropped for the target of the write stays in the reason of the question only', async (t) => {
  const p = await boardProject(t, { github: true });
  p.chat.say(await p.line('jira'));
  // Another write for the same target: the line sent does not cite it.
  await p.record('<write op="update_issue" issue="DEMO-1"><field name="description"><p>Outra.</p></field></write>', '2026-11-27T12:00:00.000Z');
  const asked = push(p.chat, await p.target('jira'));
  assert.equal(asked.hookSpecificOutput.permissionDecision, 'ask');
  assert.match(asked.hookSpecificOutput.permissionDecisionReason, /não valeu: .*hash diferente/);
  assert.equal(asked.systemMessage, undefined);
});
