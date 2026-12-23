import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateManifest } from '../generate/manifest.js';
import { loadModel, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { MANIFEST_FILE } from './config.js';
import { boardCommand } from './hook-commands.js';
import { BOARD_COMMANDS, main, type MainDeps } from './main.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

function deps(over: Partial<MainDeps> = {}): MainDeps & { output: string[] } {
  const output: string[] = [];
  return { serve: async () => {}, stdin: async () => '{}', out: (t) => output.push(t), root: '.', env: {}, ...over, output };
}

test('comandos do bundle do board: desconhecido sai com 2', async () => {
  assert.deepEqual([...BOARD_COMMANDS], ['serve', 'render', 'result', 'command', 'reserve']);
  assert.equal(await main(['apagar-tudo'], deps()), 2);
  assert.equal(await main([], deps()), 2);
});

test('serve inicia o servidor; consume saiu (o result marca o aval como usado)', async () => {
  let served = 0;
  assert.equal(await main(['serve'], deps({ serve: async () => void served++ })), 0);
  assert.equal(served, 1);
  assert.equal(await main(['consume'], deps()), 2);
});

async function projectWithManifest(t: Parameters<typeof tempDir>[0]): Promise<string> {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG));
  await writeTree(root, { [MANIFEST_FILE]: generateManifest(await loadModel(root))[0]!.content });
  return root;
}

test('render: por destino, o texto convertido e normalizado; ou o erro do parser com a linha', async (t) => {
  const root = await projectWithManifest(t);
  const ok = deps({ root, stdin: async () => JSON.stringify({ lote: '<write op="add_comment" issue="DEMO-1"><field name="comment"><p>Olá <em>mundo</em></p></field></write>' }) });
  assert.equal(await main(['render'], ok), 0);
  assert.deepEqual(JSON.parse(ok.output[0]!), { ok: true, rendered: { jira: 'Olá *mundo*' }, notCovered: { jira: [] } });
  const bad = deps({ root, stdin: async () => JSON.stringify({ lote: '<write op="add_comment" issue="DEMO-1">\n<field name="comment"><div>x</div></field></write>' }) });
  await main(['render'], bad);
  assert.match(JSON.parse(bad.output[0]!).error, /^markup-rejected: .*\(linha 2/);
});

test('result e render sem manifest, ou com entrada que não é JSON: erro em JSON, saída 0', async (t) => {
  // `result` as the hook calls it: the terminal refuses it (terminal.test.ts).
  const empty = await boardCommand('result', '{"tool_name":"x"}', await tempDir(t), {});
  assert.match(String(empty.error), /^board-unavailable: o projeto não tem/);
  const root = await projectWithManifest(t);
  const garbage = deps({ root, stdin: async () => 'não é json' });
  await main(['render'], garbage);
  assert.match(JSON.parse(garbage.output[0]!).error, /^invalid-input: a entrada não é JSON/);
  const data = await tempDir(t);
  const ignored = await boardCommand('result', '{"tool_name":"mcp__outro__x"}', root, { LOCALAPPDATA: data, XDG_DATA_HOME: data });
  assert.deepEqual(ignored, { ok: true, action: 'ignored', why: 'mcp__outro__x não é de um destino da fábrica' });
});
