import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadModel, PROJECT_CONFIG, PROJECT_CONFIG_GITHUB, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import type { FactoryModel } from '../factory.js';
import { applyBlock, applyJson, applyLines, managedOutput, ownedKeys, SharedFileError } from './managed.js';
import { generateManifest } from './manifest.js';

async function output(t: Parameters<typeof tempDir>[0], config = PROJECT_CONFIG) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(config));
  return managedOutput(await loadModel(root));
}

test('settings.json: leituras em permissions.allow; as escritas do destino ficam com o hook, fora de permissions.ask', async (t) => {
  const out = await output(t);
  const settings = out.json.find((j) => j.file === '.claude/settings.json')!;
  const ask = settings.items.filter((i) => i.path.join('.') === 'permissions.ask').map((i) => i.value);
  const allow = settings.items.filter((i) => i.path.join('.') === 'permissions.allow').map((i) => i.value);
  // Uma regra ask nas escritas do destino passaria por cima do allow do hook, e o aval do board não
  // dispensaria a pergunta (R5). Só o mark_synced, que fecha a escrita sem ir ao destino, pergunta.
  assert.deepEqual(ask, ['mcp__factory-board__mark_synced']);
  assert.ok(allow.includes('mcp__factory-board__record_batch'));
  assert.ok(allow.includes('mcp__mcp-atlassian__jira_get_issue'));
  assert.ok(!allow.some((t) => /jira_(update|create|add|transition)_/.test(String(t))));
});

test('an irreversible operation goes in permissions.ask, and its class in the manifest; external ones keep the old bytes (spec 008, R5, R9)', async (t) => {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG));
  const model = await loadModel(root);
  const before = generateManifest(model)[0]!.content;
  const writeTool = model.adapter.writeTool;
  const raised: FactoryModel = {
    ...model,
    adapter: { ...model.adapter, writeTool: (w) => (w === 'transition_issue' ? { ...writeTool(w), class: 'irreversible' } : w === 'add_comment' ? { ...writeTool(w), approval: 'ask' } : writeTool(w)) },
  };
  const settings = managedOutput(raised).json.find((j) => j.file === '.claude/settings.json')!;
  const ask = settings.items.filter((i) => i.path.join('.') === 'permissions.ask').map((i) => i.value);
  assert.deepEqual(ask, ['mcp__mcp-atlassian__jira_transition_issue', 'mcp__factory-board__mark_synced']);
  const tools = JSON.parse(generateManifest(raised)[0]!.content).targets.jira.writeTools;
  assert.equal(tools['mcp__mcp-atlassian__jira_transition_issue'].class, 'irreversible');
  assert.equal(tools['mcp__mcp-atlassian__jira_transition_issue'].approval, undefined, 'ask is the default of irreversible');
  assert.deepEqual([tools['mcp__mcp-atlassian__jira_add_comment'].class, tools['mcp__mcp-atlassian__jira_add_comment'].approval], [undefined, 'ask']);
  assert.ok(!before.includes('"class"') && !before.includes('"approval"'), 'Jira, all external with the board approval, writes neither key');
});

test('.mcp.json: o servidor do board e o do tracker, com a chave só por nome de variável', async (t) => {
  const out = await output(t);
  const mcp = out.json.find((j) => j.file === '.mcp.json')!;
  assert.deepEqual(mcp.items, [
    { key: 'mcpServers.factory-board', path: ['mcpServers', 'factory-board'], kind: 'set', value: { command: 'node', args: ['.claude/factory/board.mjs', 'serve'] } },
    {
      key: 'mcpServers.mcp-atlassian',
      path: ['mcpServers', 'mcp-atlassian'],
      kind: 'set',
      value: { type: 'http', url: 'https://example.invalid/mcp', headers: { 'Ocp-Apim-Subscription-Key': '${TRACKER_MCP_KEY}' } },
    },
  ]);
  const semUrl = await output(t, PROJECT_CONFIG.replace('  mcpUrl: https://example.invalid/mcp\n', ''));
  assert.deepEqual(semUrl.json[1]!.items.map((i) => i.key), ['mcpServers.factory-board']);
  const semChave = await output(t, PROJECT_CONFIG.replace('access:\n  apimKeyEnv: TRACKER_MCP_KEY\n', ''));
  assert.deepEqual(semChave.json[1]!.items[1]!.value, { type: 'http', url: 'https://example.invalid/mcp' });
});

test('.mcp.json on GitHub: the features also go in X-MCP-Features, which wins over ?features= when the client sends its own', async (t) => {
  const headersOf = async (config: string) => {
    const out = await output(t, config);
    return (out.json.find((j) => j.file === '.mcp.json')!.items[1]!.value as { headers?: Record<string, string> }).headers;
  };
  const features = 'issues_granular,issue_dependencies';
  assert.deepEqual(await headersOf(PROJECT_CONFIG_GITHUB), { 'X-MCP-Features': features, Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' });
  assert.deepEqual(await headersOf(PROJECT_CONFIG_GITHUB.replace('    keyEnv: GITHUB_MCP_TOKEN\n', '')), { 'X-MCP-Features': features });
  // The header replaces the query in the server: a feature the person added to the address must be in it too.
  assert.deepEqual((await headersOf(PROJECT_CONFIG_GITHUB.replace(features, `${features},csv_output`)))!['X-MCP-Features'], `${features},csv_output`);
});

test('applyJson mexe só nas chaves da fábrica e preserva o resto', () => {
  const text = '{\n  "model": "opus",\n  "permissions": { "allow": ["Bash(git status)"], "deny": ["Read(.env)"] },\n  "hooks": { "Stop": [] }\n}\n';
  const items = [
    { key: 'permissions.ask[x]', path: ['permissions', 'ask'], kind: 'arrayItem' as const, value: 'x' },
    { key: 'permissions.allow[r]', path: ['permissions', 'allow'], kind: 'arrayItem' as const, value: 'r' },
    { key: 'statusLine', path: ['statusLine'], kind: 'setIfAbsent' as const, value: { type: 'command' } },
  ];
  const after = JSON.parse(applyJson('s.json', text, items, [])!);
  assert.deepEqual(after, {
    model: 'opus',
    permissions: { allow: ['Bash(git status)', 'r'], deny: ['Read(.env)'], ask: ['x'] },
    hooks: { Stop: [] },
    statusLine: { type: 'command' },
  });
  const kept = applyJson('s.json', '{"statusLine":{"type":"meu"}}', [items[2]!], []);
  assert.deepEqual(JSON.parse(kept!), { statusLine: { type: 'meu' } });
});

test('applyJson devolve o texto original quando nada muda e tira as chaves que saíram', () => {
  const text = '{ "permissions": { "ask": ["x", "y"] }, "mcpServers": { "a": {}, "b": {} } }';
  const items = [{ key: 'permissions.ask[x]', path: ['permissions', 'ask'], kind: 'arrayItem' as const, value: 'x' }];
  assert.equal(applyJson('s.json', text, items, []), text);
  const after = JSON.parse(applyJson('s.json', text, items, ['permissions.ask[y]', 'mcpServers.b', 'nao.existe', 'nao.existe[z]'])!);
  assert.deepEqual(after, { permissions: { ask: ['x'] }, mcpServers: { a: {} } });
});

test('applyJson cria o arquivo quando há chave e não cria vazio; recusa JSON inválido', () => {
  const set = [{ key: 'a.b', path: ['a', 'b'], kind: 'set' as const, value: 1 }];
  assert.equal(applyJson('s.json', undefined, set, []), '{\n  "a": {\n    "b": 1\n  }\n}\n');
  assert.equal(applyJson('s.json', undefined, [], []), undefined);
  assert.throws(() => applyJson('s.json', '{ quebrado', set, []), SharedFileError);
  assert.throws(() => applyJson('s.json', '[1]', set, []), SharedFileError);
});

test('bloco do CLAUDE.md: troca entre marcadores, acrescenta ou cria, sem tocar no resto', () => {
  assert.equal(applyBlock(undefined, 'novo'), '<!-- factory:begin -->\nnovo\n<!-- factory:end -->\n');
  assert.equal(applyBlock('# Projeto\n\nTexto meu.\n', 'novo'), '# Projeto\n\nTexto meu.\n\n<!-- factory:begin -->\nnovo\n<!-- factory:end -->\n');
  assert.equal(
    applyBlock('# P\n\n<!-- factory:begin -->\nvelho\n<!-- factory:end -->\n\n## Depois\n', 'novo'),
    '# P\n\n<!-- factory:begin -->\nnovo\n<!-- factory:end -->\n\n## Depois\n',
  );
});

test('linhas do .gitignore: só as que faltam, no fim', () => {
  assert.equal(applyLines(undefined, ['a', 'b'], '# fábrica de software (workcell apply)'), '# fábrica de software (workcell apply)\na\nb\n');
  assert.equal(applyLines('node_modules/\na\n', ['a', 'b'], '# fábrica de software (workcell apply)'), 'node_modules/\na\n\n# fábrica de software (workcell apply)\nb\n');
  assert.equal(applyLines('a\r\nb\r\n', ['a', 'b'], '# x'), 'a\r\nb\r\n');
  // O comentário da fábrica em outro idioma vira o atual, mesmo sem linha faltando; o resto fica.
  const en = '# software factory (workcell apply)';
  assert.equal(applyLines('x/\r\n\r\n# fábrica de software (workcell apply)\r\na\r\nb\r\n', ['a', 'b'], en), `x/\r\n\r\n${en}\r\na\r\nb\r\n`);
  assert.equal(applyLines('# fábrica de software (workcell apply)\na\n', ['a', 'b'], en), `${en}\na\n\n${en}\nb\n`);
});

test('bloco do CLAUDE.md da fábrica lista os roteiros e as estações', async (t) => {
  const out = await output(t);
  assert.match(out.block!.content, /## Fábrica de software \(exemplo\)/);
  assert.match(out.block!.content, /- Story: refinar → tickets/);
  assert.match(out.block!.content, /`\/factory-refinar`: refinar \(máquina entrevista@1\.0\.0, sonnet medium\)/);
  assert.match(out.block!.content, /issue do Jira DEMO/);
});

test('hooks da fábrica no settings.json: troca as entradas dela e preserva as do projeto', () => {
  const mine = { matcher: 'Bash', hooks: [{ type: 'command', command: 'meu-hook.sh' }] };
  const oldFactory = { matcher: '*', hooks: [{ type: 'command', command: 'powershell.exe', args: ['-File', '${CLAUDE_PROJECT_DIR}/.claude/factory/hooks/velho.ps1'] }] };
  const fresh = { matcher: 'Skill', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', 'pre-tool-use'] }] };
  const item = { key: 'hooks.PreToolUse[factory]', path: ['hooks', 'PreToolUse'], kind: 'factoryHook' as const, value: fresh };
  const text = JSON.stringify({ hooks: { PreToolUse: [mine, oldFactory], Stop: [mine] } });
  const after = JSON.parse(applyJson('s.json', text, [item], [])!);
  assert.deepEqual(after.hooks, { PreToolUse: [mine, fresh], Stop: [mine] });
  assert.equal(applyJson('s.json', JSON.stringify(after), [item], []), JSON.stringify(after));
  const removed = JSON.parse(applyJson('s.json', JSON.stringify(after), [], ['hooks.PreToolUse[factory]', 'hooks.Stop[factory]'])!);
  assert.deepEqual(removed.hooks, { PreToolUse: [mine], Stop: [mine] });
  const onlyFactory = JSON.parse(applyJson('s.json', JSON.stringify({ model: 'x', hooks: { Stop: [fresh] } }), [], ['hooks.Stop[factory]'])!);
  assert.deepEqual(onlyFactory, { model: 'x' });
});

test('chaves da fábrica no lockfile: a linha de status do projeto nunca entra', () => {
  const items = [
    { key: 'permissions.ask[x]', path: ['permissions', 'ask'], kind: 'arrayItem' as const, value: 'x' },
    { key: 'statusLine', path: ['statusLine'], kind: 'setIfAbsent' as const, value: { type: 'command', command: 'fabrica' } },
  ];
  assert.deepEqual(ownedKeys('{"statusLine":{"type":"command","command":"fabrica"}}', items), ['permissions.ask[x]', 'statusLine']);
  assert.deepEqual(ownedKeys('{"statusLine":{"type":"command","command":"meu"}}', items), ['permissions.ask[x]']);
  assert.deepEqual(ownedKeys(undefined, items), ['permissions.ask[x]']);
});

test('settings.json da fábrica: hooks em forma exec, matcher do tracker e a linha de status', async (t) => {
  const settings = (await output(t)).json.find((j) => j.file === '.claude/settings.json')!;
  const byKey = new Map(settings.items.map((i) => [i.key, i]));
  const pre = byKey.get('hooks.PreToolUse[factory]')!.value as { matcher: string; hooks: { command: string; args: string[] }[] };
  assert.equal(pre.matcher, 'Skill|Agent|Task|mcp__mcp-atlassian__.*|mcp__factory-board__record_batch|mcp__factory-board__verdict');
  assert.equal(pre.hooks[0]!.command, 'node');
  assert.deepEqual(pre.hooks[0]!.args, ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', 'pre-tool-use']);
  assert.ok(byKey.has('hooks.UserPromptSubmit[factory]'));
  const post = byKey.get('hooks.PostToolUse[factory]')!.value as { matcher: string; hooks: { args: string[] }[] };
  assert.equal(post.matcher, 'Agent|Task|mcp__mcp-atlassian__.*|mcp__factory-board__record_batch|mcp__factory-board__verdict');
  const failure = byKey.get('hooks.PostToolUseFailure[factory]')!.value as { matcher: string; hooks: { args: string[] }[] };
  assert.equal(failure.matcher, 'mcp__mcp-atlassian__.*');
  assert.equal(failure.hooks[0]!.args.at(-1)!, 'post-tool-use');
  assert.equal(post.hooks[0]!.args.at(-1)!, 'post-tool-use');
  assert.equal((byKey.get('hooks.SubagentStop[factory]')!.value as { matcher: string }).matcher, 'factory-inspetor-.*');
  const start = byKey.get('hooks.SessionStart[factory]')!.value as { matcher: string; hooks: { args: string[] }[] };
  assert.equal(start.matcher, 'startup|resume|clear');
  assert.equal(start.hooks[0]!.args.at(-1)!, 'session-start');
  assert.match(JSON.stringify(byKey.get('hooks.Stop[factory]')!.value), /"stop"/);
  assert.equal(byKey.get('statusLine')!.kind, 'setIfAbsent');
});
