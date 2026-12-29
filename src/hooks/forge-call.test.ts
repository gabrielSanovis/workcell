import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineHashes } from '../board/items.js';
import { denied, forgeSession, forgeTool, gitTool, ITEM, KEY, openLote } from '../testing/forge-session.js';
import { stop } from './stop.js';

/** The writes of a pull request and the other tools of the forge (docs/specs/009-repository-forge/contracts/guards.md#tools). */

const start = { issue: KEY };
const OPEN = forgeTool('create_pull_request');
const body = (v: { input?: Record<string, unknown> }): string => String(v.input?.body);

test('a pull request: the call of the board and no other, with the commit on the remote; it asks with what it has', async (t) => {
  const p = await forgeSession(t);
  denied(await p.ask(OPEN, {}), /No open write/);
  await p.say('/factory-implement');
  denied(await p.ask(OPEN, {}), /without the key/);
  await p.say(`/factory-implement ${KEY}`);
  const commit = await p.committed();
  denied(await p.ask(OPEN, {}), /has not been through inspection/);
  const { calls } = await p.batch('implement', openLote(commit));
  const { tool, args } = calls[0]!;
  denied(await p.ask(tool, args), new RegExp(`of commit ${commit.slice(0, 12)}, and the item's branch is at - on the remote`));
  await p.call(gitTool('push_branch'), { ...start, commit });
  const changes = { draft: false, base: 'other', head: 'other', title: 'Other', owner: 'x', body: `${String(args.body)} more`, extra: 1 };
  for (const [name, value] of Object.entries(changes)) denied(await p.ask(tool, { ...args, [name]: value }), /No open write/);
  denied(await p.ask(tool, Object.fromEntries(Object.entries(args).filter(([name]) => name !== 'draft'))), /No open write/);

  const asked = await p.ask(tool, { ...args, body: `${String(args.body)}\r\n` });
  assert.equal(asked.decision, 'ask', asked.reason);
  assert.match(asked.reason, /open_pull_request of jira-SHOP-12 in example-org\/app/);
  assert.match(asked.reason, new RegExp(`Branch factory/shop-12, commit ${commit.slice(0, 12)}: 1 commit\\(s\\), 1 file\\(s\\)\\. Checks: none read`));
  assert.match(body(asked), /estação implement .* aval de Ana \(conversa\)_\n<!-- workcell:implement:end -->$/, 'the stamp is inside the block');
  assert.equal(body(asked).includes('\r'), false, 'what goes out is what the board stored');

  await p.run(tool, asked.input!);
  assert.equal((await p.item()).writes[0]!.targets.code!.status, 'pushed');
  denied(await p.ask(tool, args), /No open write/);
});

test('the delivery ends a station whose product lives only in the pull request', async (t) => {
  const p = await forgeSession(t);
  await p.delivered();
  assert.equal(p.state().transitioned, true);
  let said = '';
  await stop({ stdin: JSON.stringify({ session_id: p.chat.session, cwd: p.root }), env: p.env, cwd: p.root, out: (text) => (said += text), err: () => {} });
  assert.match(said, /implement finished/);
});

test('a write of the board goes up outside a station, and with the approval of the board it does not ask', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  const commit = await p.committed();
  await p.call(gitTool('push_branch'), { ...start, commit });
  const { calls } = await p.batch('implement', openLote(commit));
  p.newSession(p.chat.session);
  const hashes = lineHashes((await p.item()).writes[0]!.targets.code!);
  await p.say(`Aprovo subir ${ITEM} para code (sha256 ${hashes.join(',')})`);
  const allowed = await p.ask(calls[0]!.tool, calls[0]!.args);
  assert.equal(allowed.decision, 'allow', allowed.reason);
  assert.match(body(allowed), /aval de Ana \(board\)/);
  assert.equal((await p.ask(calls[0]!.tool, calls[0]!.args)).decision, 'ask', 'one approval, one call');
});

test('a write of another item, a closed pull request and one that changed are refused', async (t) => {
  const p = await forgeSession(t);
  const commit = await p.delivered();
  await p.say(`/factory-implement ${KEY}`);
  const lote = (text: string) => `<write op="update_pull_request" issue="${KEY}" commit="${commit}"><field name="description"><p>${text}</p></field></write>`;
  const { calls } = await p.batch('implement', lote('Now.'));
  const { tool, args } = calls[0]!;
  await p.say('/factory-implement SHOP-13');
  denied(await p.ask(tool, args), /works on SHOP-13/);
  await p.say(`/factory-implement ${KEY}`);
  assert.equal((await p.ask(tool, args)).decision, 'ask');
  p.forge.pull.body += '\nA person wrote here.';
  await p.read('get');
  denied(await p.ask(tool, args), /changed after this call was built/);
  p.forge.pull.state = 'closed';
  await p.read('get');
  denied(await p.ask(tool, args), /Pull request #57 is closed/);
});

test('no merge that is not of the board, nor another tool of the server of the forge; the reads pass', async (t) => {
  const p = await forgeSession(t);
  await p.delivered();
  for (const [prompt, why] of [['hello', /No open write/], [`/factory-implement ${KEY}`, /cannot use/]] as const) {
    p.newSession(prompt.slice(1, 5));
    await p.say(prompt);
    denied(await p.ask(forgeTool('merge_pull_request'), { pullNumber: 57 }), why);
    denied(await p.ask(forgeTool('update_pull_request_state'), {}), /neither a known read/);
    assert.equal((await p.ask(forgeTool('pull_request_read'), { method: 'get_reviews', page: 2 })).decision, '');
  }
});

test('a class a plant cannot have for a tool is refused: git is local, and the forge is not', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  p.editManifest((m) => {
    m.targets.code.writeTools[OPEN]!.class = 'local';
    delete m.targets.code.writeTools[gitTool('push_branch')]!.class;
  });
  denied(await p.ask(OPEN, {}), /does not know the class local/);
  denied(await p.ask(gitTool('push_branch'), {}), /does not know the class external/);
});

test('without a name in local.yaml nothing goes to the forge', async (t) => {
  const p = await forgeSession(t, { files: { 'factory/local.yaml': '# nobody\n' } });
  denied(await p.ask(OPEN, {}), /name is missing/);
});
