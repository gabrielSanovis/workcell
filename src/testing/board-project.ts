import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recordBatch } from '../board/batch.js';
import { readBoardConfig } from '../board/config.js';
import { lineHashes, type Item } from '../board/items.js';
import { boardDir, BoardStore } from '../board/store.js';
import { runApply } from '../commands/run.js';
import { generateManifest } from '../generate/manifest.js';
import type { Locale } from '../i18n/locale.js';
import { conversation } from './conversation.js';
import { fakeGit, loadModel, PROJECT_CONFIG_GITHUB, PROJECT_CONFIG_V3, projectFixture, tempDir, writeTree } from './fixtures.js';

export const ITEM = 'jira-DEMO-1';
export const LOTE = '<write op="update_issue" issue="DEMO-1"><field name="description"><p>Ação no caixa.</p></field></write>';

type Test = Parameters<typeof tempDir>[0];
type Decision = { permissionDecision: string; permissionDecisionReason: string; updatedInput?: Record<string, unknown> };

/**
 * GitHub as a second target of a Jira factory. The configuration takes one external target only, but
 * the manifest, the board and the hooks already work with more (spec 005).
 */
async function addGithub(t: Test, root: string): Promise<void> {
  const other = await tempDir(t);
  await writeTree(other, projectFixture(PROJECT_CONFIG_GITHUB));
  const from = JSON.parse(generateManifest(await loadModel(other))[0]!.content);
  const path = join(root, '.claude/factory/manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.targets.github = { ...from.targets.github, source: false };
  for (const [id, station] of Object.entries<{ tools: string[] }>(manifest.stations)) station.tools.push(...from.stations[id].tools);
  await writeFile(path, JSON.stringify(manifest));
}

/**
 * A project with the generated bundles, a session in it, and the item `ITEM` with one write approved by
 * the inspection and still to push, to Jira and, with `github`, to GitHub too.
 */
export async function boardProject(t: Test, { locale = 'pt-BR', github = false }: { locale?: Locale; github?: boolean } = {}) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG_V3.replace('locale: pt-BR', `locale: ${locale}`)), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  if (github) await addGithub(t, root);
  const data = await tempDir(t);
  const chat = await conversation(t, root, { LOCALAPPDATA: data, XDG_DATA_HOME: data });
  const dir = boardDir('exemplo', chat.env);
  const store = await BoardStore.open(dir, 'exemplo');
  if (github) await store.updateItem<Item>(ITEM, () => ({ id: ITEM, keys: { jira: 'DEMO-1', github: 'DEMO-1' }, writes: [] }));

  const record = async (lote: string, at: string) => (await recordBatch(store, (await readBoardConfig(root)).manifest, { station: 'refinar', issue: 'DEMO-1', lote, at })).calls;
  const calls = await record(LOTE, '2026-11-27T11:00:00.000Z');
  const item = async () => (await store.readItem<Item>(ITEM))!;
  const target = async (name = 'jira') => (await item()).writes[0]!.targets[name]!;

  return {
    root,
    store,
    chat,
    record,
    item,
    /** The first write of the item in a target. */
    target,
    /** The line the board screen writes: the hashes of every open write of the item in the target. */
    line: async (name = 'jira') => {
      const open = (await item()).writes.flatMap((w) => (['to-push', 'pending'].includes(w.targets[name]?.status ?? '') ? [w.targets[name]!] : []));
      return `Aprovo subir ${ITEM} para ${name} (sha256 ${open.flatMap(lineHashes).join(',')})`;
    },
    /** PreToolUse for the write's call to a target, as the board stored it. */
    push: (name = 'jira'): Decision => {
      const call = calls.find((c) => c.target === name)!;
      const run = chat.use(call.tool, call.args);
      assert.equal(run.status, 0, run.stderr);
      return (run.json as { hookSpecificOutput: Decision }).hookSpecificOutput;
    },
  };
}

/** What the submit hook answers about the board lines. */
export const answerOf = (sent: { run: { json: unknown } }): string => (sent.run.json as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
