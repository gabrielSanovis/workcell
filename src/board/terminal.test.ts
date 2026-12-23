import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { runBoard } from '../testing/board.js';
import { fakeGit, PROJECT_CONFIG_V3, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { conversation } from '../testing/conversation.js';
import { recordBatch } from './batch.js';
import type { CommandResult } from './commands.js';
import { readBoardConfig } from './config.js';
import { lineHashes, type Item } from './items.js';
import { confirmRequests } from './requests.js';
import { boardDir, BoardStore } from './store.js';

/**
 * The generated board bundle called from the terminal, as a process (issue #133): it refuses to approve,
 * to sync by hand, to use an approval and to record a result. The same lines sent in the conversation go through the hook.
 */

const ID = 'jira-DEMO-1';
const WITHDRAW = `Retiro o aval de ${ID} para jira`;
const REFUSED = {
  'pt-BR': /^o terminal não aprova nem marca como sincronizado à mão: .*envie esta linha como mensagem na conversa do Claude Code/,
  en: /^the terminal does not approve or mark as synced by hand: .*send this line as a message in the Claude Code conversation/,
};
const RESERVE_REFUSED = {
  'pt-BR': /^o terminal não usa aval do board: .*como mensagem na conversa do Claude Code/,
  en: /^the terminal does not use a board approval: .*as a message in the Claude Code conversation/,
};
const RESULT_REFUSED = {
  'pt-BR': /^o terminal não registra o resultado de uma escrita: .*como mensagem na conversa do Claude Code/,
  en: /^the terminal does not record the result of a write: .*as a message in the Claude Code conversation/,
};
type Locale = keyof typeof REFUSED;

/** A project with the generated bundles and one write waiting to be pushed. */
async function project(t: Parameters<typeof tempDir>[0], locale: Locale = 'pt-BR') {
  const root = await tempDir(t);
  const config = PROJECT_CONFIG_V3.replace('locale: pt-BR', `locale: ${locale}`);
  assert.match(config, new RegExp(`^locale: ${locale}$`, 'm'));
  await writeTree(root, { ...projectFixture(config), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  const data = await tempDir(t);
  const chat = await conversation(t, root, { LOCALAPPDATA: data, XDG_DATA_HOME: data });
  const { env } = chat;
  const store = await BoardStore.open(boardDir('exemplo', env), 'exemplo');
  const lote = '<write op="update_issue" issue="DEMO-1"><field name="description"><p>Ação no caixa.</p></field></write>';
  const { calls } = await recordBatch(store, (await readBoardConfig(root)).manifest, { station: 'refinar', issue: 'DEMO-1', lote, at: '2026-11-27T11:00:00.000Z' });
  const raw = () => readFile(join(boardDir('exemplo', env), 'items', `${ID}.json`), 'utf8');
  const write = async () => (JSON.parse(await raw()) as Item).writes[0]!.targets.jira!;
  const hashes = lineHashes(await write()).join(',');
  return {
    raw,
    write,
    approve: `Aprovo subir ${ID} para jira (sha256 ${hashes})`,
    synced: `Sincronizei à mão ${ID} no jira com a chave DEMO-1 (sha256 ${hashes})`,
    /** The input claims to be the hook: no field in it changes the answer. */
    terminal: (...lines: string[]) => {
      const run = runBoard(root, 'command', { prompt: lines.join('\n'), person: 'Ana', hook_event_name: 'UserPromptSubmit', withdrawOnly: false }, env);
      assert.equal(run.status, 0);
      const { ok, results } = run.json as { ok: boolean; results: CommandResult[] };
      assert.equal(ok, true);
      assert.deepEqual(results.map((r) => r.line), lines);
      return results;
    },
    /** A made-up answer of the target, for a write that never went out. */
    result: () => {
      const run = runBoard(root, 'result', { hook_event_name: 'PostToolUse', tool_name: calls[0]!.tool, tool_input: calls[0]!.args, tool_response: 'ok' }, env);
      assert.equal(run.status, 0);
      return run.json as { action: string; why: string };
    },
    reserve: (input: unknown) => runBoard(root, 'reserve', input, env),
    say: (prompt: string) => {
      const { run } = chat.say(prompt);
      assert.equal(run.status, 0, run.stderr);
    },
    /** Confirms what was said without a write, which would spend the approval. */
    confirm: async () => {
      const outcomes = await confirmRequests(store, { session: chat.session }, () => ({ confirmed: true }));
      assert.deepEqual(outcomes.map((o) => o.result), ['confirmed']);
    },
    push: () => {
      const run = chat.use(calls[0]!.tool, calls[0]!.args);
      return (run.json as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput.permissionDecision;
    },
  };
}

for (const locale of ['pt-BR', 'en'] as const) {
  test(`terminal, ${locale}: approving, syncing by hand, reserving and recording a result are refused, and the item file does not change`, async (t) => {
    const p = await project(t, locale);
    const before = await p.raw();
    for (const line of [p.approve, p.synced]) {
      const [result] = p.terminal(line);
      assert.equal(result!.ok, false);
      assert.match(result!.message, REFUSED[locale]);
      assert.equal(await p.raw(), before);
    }
    assert.equal((await p.write()).status, 'to-push');
    const made = p.result();
    assert.equal(made.action, 'ignored');
    assert.match(made.why, RESULT_REFUSED[locale]);
    assert.equal(await p.raw(), before, 'a made-up result does not close the write');

    p.say(p.approve);
    await p.confirm();
    const approved = await p.raw();
    const { approval } = await p.write();
    assert.equal(approval?.used, false);
    const { status, json } = p.reserve({ item: ID, target: 'jira', write: 0, hashes: approval!.hashes });
    assert.equal(status, 0);
    assert.equal((json as { reserved: boolean }).reserved, false);
    assert.match((json as { why: string }).why, RESERVE_REFUSED[locale]);
    p.result();
    assert.equal(await p.raw(), approved, 'neither uses the approval');
  });
}

test('terminal: a withdrawal still removes the approval', async (t) => {
  const p = await project(t);
  p.say(p.approve);
  await p.confirm();
  assert.ok((await p.write()).approval);
  assert.equal(p.terminal(WITHDRAW)[0]!.ok, true);
  assert.equal((await p.write()).approval, undefined);
  assert.equal(p.push(), 'ask');
});

test('terminal: with a withdrawal among other lines, only the withdrawal is recorded, and the results keep the order', async (t) => {
  const p = await project(t);
  p.say(p.approve);
  await p.confirm();
  const results = p.terminal(p.approve, WITHDRAW, p.approve, p.synced);
  assert.deepEqual(results.map((r) => r.ok), [false, true, false, false]);
  assert.match(results[1]!.message, /^aval retirado/);
  const after = await p.write();
  assert.deepEqual([after.approval, after.status], [undefined, 'to-push']);
});

test('conversation: approving, using the approval and syncing by hand work as before', async (t) => {
  const p = await project(t);
  p.say(p.approve);
  assert.equal(p.push(), 'allow');
  assert.equal((await p.write()).approval?.used, true);
  assert.equal(p.push(), 'ask');
  p.say(p.synced);
  assert.equal((await p.write()).status, 'to-push');
  await p.confirm();
  assert.equal((await p.write()).status, 'synced-manually');
});
