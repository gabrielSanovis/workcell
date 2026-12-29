import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { ManifestForgeTarget } from '../board/code.js';
import { readBoardConfig } from '../board/config.js';
import type { Item } from '../board/items.js';
import type { Manifest } from '../board/manifest.js';
import { boardDir, BoardStore } from '../board/store.js';
import { setLocale } from '../i18n/index.js';
import { getProvider } from '../provider/registry.js';
import { repoContext } from '../repository/context.js';
import { GIT_READS, GIT_WRITES, REPO_SERVER } from '../repository/names.js';
import { parseLote } from '../lote/envelope.js';
import { createRepoServer } from '../repository/server.js';
import { PROJECT_CONFIG_GITHUB_V4, PROJECT_CONFIG_V4, projectFixture, tempDir } from '../testing/fixtures.js';
import { acmeForgeFiles } from '../testing/forge.js';
import { applied, FORGE_CONFIG, forgePreset, forgeProject } from '../testing/forge-project.js';
import { builtinForges } from '../tracker/builtin.js';
import { parseForgeAdapter, runtimeForgeAdapter } from '../tracker/declarative/forge-spec.js';

/** What a plant with a forge generates, and that the board and `factory-repo` read it (spec 009, part 5). */

setLocale('en');

const MANIFEST = '.claude/factory/manifest.json';

const forgeOf = (files: Record<string, string>): ManifestForgeTarget => (JSON.parse(files[MANIFEST]!) as Manifest).targets.code as ManifestForgeTarget;
type Settings = { permissions: Record<'allow' | 'ask' | 'deny', string[]>; enabledMcpjsonServers: string[]; hooks: Record<string, { matcher: string }[]> };
const settingsOf = (files: Record<string, string>): Settings => JSON.parse(files['.claude/settings.json']!) as Settings;

/** A preset's forge in place of GitHub's, which answers no comment of a review. */
function acmeProject(): Record<string, string> {
  const config = FORGE_CONFIG.replace(/ {4}type: github-forge\n {4}mcpServer: github-code\n {4}mcpUrl: .*\n/, '    type: acme-forge\n    mcpServer: acme\n    mcpUrl: https://forge.example.invalid/mcp\n');
  const stations = Object.fromEntries(Object.entries(forgePreset()).map(([path, text]) => [path, text.replace(' reply_review_comment,', '')]));
  return forgeProject(config, { ...stations, ...acmeForgeFiles() });
}

test('the manifest has the forge, and the board reads it', async (t) => {
  const { root, files } = await applied(t);
  const forge = forgeOf(files);
  assert.deepEqual(
    [forge.kind, forge.type, forge.mcpServer, forge.gitServer, forge.repository, forge.base, forge.branch, forge.keyEnv, forge.keyVariables, forge.impact, forge.places],
    ['forge', 'github-forge', 'github-code', REPO_SERVER, 'acme/shop', 'main', 'factory/{key}', 'FORGE_MCP_TOKEN', ['TRACKER_MCP_KEY', 'FORGE_MCP_TOKEN'], { low: ['docs/**'] }, { change: 'draft', 'review-report': 'review' }],
  );
  assert.deepEqual([forge.shell!.program, forge.pipelines.includes('.github/**'), forge.ci.every((p) => forge.pipelines.includes(p))], ['gh', true, true]);
  assert.equal(new RegExp(forge.remotes[0]!).test('https://github.com/acme/shop.git'), true);
  assert.deepEqual(forge.writeTools['mcp__factory-repo__push_branch'], { args: { issue: 'stationItem', commit: 'itemCommit' }, class: 'local' });
  // Every operation has its tool among the ones the hook checks.
  assert.deepEqual([...new Set(Object.values(forge.ops))].sort(), Object.keys(forge.writeTools).sort());

  const { manifest } = await readBoardConfig(root);
  assert.deepEqual(Object.keys(manifest.forges!), ['github-forge']);
  const { implement, review, tickets } = manifest.stations;
  assert.deepEqual([tickets!.loops, implement!.loops, review!.loops], [undefined, [{ name: 'rethink', early: true }], [{ name: 'rework' }]]);
  const reviewSteps = ['open', 'comment', 'submit'].map((step) => forge.ops[`submit_review.${step}`]!);
  assert.deepEqual(review!.tools, [...new Set([...reviewSteps, forge.ops.reply_review_comment!, 'mcp__mcp-atlassian__jira_transition_issue'])].sort());
  assert.deepEqual(implement!.tools.filter((tool) => tool.startsWith('mcp__factory-repo__')), ['commit', 'push_branch', 'start_branch'].map((name) => `mcp__factory-repo__${name}`));
});

test('factory-repo reads the generated manifest', async (t) => {
  const { root } = await applied(t);
  const data = await tempDir(t);
  const env = { ...process.env, LOCALAPPDATA: data, XDG_DATA_HOME: data };
  execFileSync('git', ['init', '--quiet', root]);
  const { factory, manifest } = await readBoardConfig(root);
  const store = await BoardStore.open(boardDir(factory, env), factory, { format: manifest.board.format });
  await store.updateItem<Item>('jira-SHOP-12', () => ({ id: 'jira-SHOP-12', keys: { jira: 'SHOP-12' }, writes: [] }));
  await store.addKeys({ 'jira:SHOP-12': 'jira-SHOP-12' });
  const ctx = await repoContext(root, env, 'SHOP-12');
  assert.deepEqual([ctx.branch, ctx.target.repository, ctx.stations.implement!.tools.length > 0], ['factory/shop-12', 'acme/shop', true]);
});

test('the rules of the git operations are the arguments of their tools', async (t) => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1' });
  await Promise.all([createRepoServer({ root: await tempDir(t) }).connect(serverSide), client.connect(clientSide)]);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  for (const { tool, args } of Object.values(GIT_WRITES)) {
    const found = tools.find((other) => other.name === tool)!;
    assert.deepEqual(Object.keys(args).sort(), Object.keys(found.inputSchema.properties!).sort(), tool);
  }
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...GIT_READS, ...Object.keys(GIT_WRITES)].sort());
});

test('.mcp.json has factory-repo and the server of the forge, with the name of the variable', async (t) => {
  const { files } = await applied(t);
  const { mcpServers } = JSON.parse(files['.mcp.json']!) as { mcpServers: Record<string, { command?: string; args?: string[]; url?: string; headers?: Record<string, string> }> };
  assert.deepEqual(Object.keys(mcpServers).sort(), ['factory-board', 'factory-repo', 'github-code', 'mcp-atlassian']);
  assert.deepEqual(mcpServers['factory-repo'], { command: 'node', args: ['.claude/factory/repo.mjs', 'serve'] });
  assert.equal(mcpServers['github-code']!.headers!.Authorization, 'Bearer ${FORGE_MCP_TOKEN}');
  assert.match(files['.claude/factory/repo.mjs']!, /branch_status/);
});

test('settings.json: the matcher, the reads that pass, and the text rules of the shell', async (t) => {
  const settings = settingsOf((await applied(t)).files);
  const matches = (event: string, tool: string): boolean => settings.hooks[event]!.some(({ matcher }) => new RegExp(`^(?:${matcher})$`).test(tool));
  const writes = ['mcp__github-code__merge_pull_request', 'mcp__factory-repo__commit', 'mcp__mcp-atlassian__jira_update_issue'];
  for (const tool of [...writes, 'Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'NotebookEdit']) assert.equal(matches('PreToolUse', tool), true, tool);
  for (const tool of ['Read', 'Grep', 'WebFetch', 'BashOutput']) assert.equal(matches('PreToolUse', tool), false, tool);
  for (const tool of writes) assert.deepEqual([matches('PostToolUse', tool), matches('PostToolUseFailure', tool)], [true, true], tool);
  assert.equal(matches('PostToolUse', 'Bash'), false);

  const { allow, ask, deny } = settings.permissions;
  assert.ok(settings.enabledMcpjsonServers.includes('factory-repo'));
  const forgeTools = allow.filter((rule) => /github-code|factory-repo/.test(rule));
  assert.deepEqual(forgeTools.filter((rule) => /commit|push|start_branch|create|update|merge|write/.test(rule)), ['mcp__factory-repo__merge_check'], 'it only reads');
  assert.equal(settings.hooks.SessionStart![0]!.matcher, 'startup|resume|clear|fork');
  assert.ok(forgeTools.includes('mcp__factory-repo__branch_status') && forgeTools.includes('mcp__factory-repo__branch_diff') && forgeTools.includes('mcp__github-code__pull_request_read'), forgeTools.join());
  assert.deepEqual(ask.filter((rule) => rule.startsWith('mcp__github-code__')), ['mcp__github-code__merge_pull_request']);
  for (const shell of ['Bash', 'PowerShell']) {
    for (const rule of ['git push', 'git push *', 'gh * merge', 'gh * merge *']) assert.ok(ask.includes(`${shell}(${rule})`), rule);
    assert.ok(deny.includes(`${shell}(*repo.mjs*serve*)`));
  }
});

/** A permission rule over the text of a command, as the provider matches it: `*` is anything. */
function covers(rules: string[], tool: string, command: string): boolean {
  return rules
    .filter((rule) => rule.startsWith(`${tool}(`))
    .some((rule) => new RegExp(`^${rule.slice(tool.length + 1, -1).split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^]*')}$`).test(command));
}

test("the key variables: the hook's line passes as it is, and the forms that read one are refused (SC-005)", async (t) => {
  const { files } = await applied(t);
  const { allow, deny } = settingsOf(files).permissions;
  const names = forgeOf(files).keyVariables;
  for (const tool of ['Bash', 'PowerShell']) {
    const line = getProvider().withoutVariablesLine(tool, names);
    for (const name of names) assert.ok(line.includes(name), line);
    assert.deepEqual([covers(allow, tool, line), covers(deny, tool, line), covers(deny, tool, `${line}\nnpm test`)], [true, false, false], line);
  }
  assert.equal(getProvider().withoutVariablesLine('Monitor', names), getProvider().withoutVariablesLine('Bash', names));
  for (const name of names) {
    const bash = [`echo $${name}`, `echo "\${${name}:-x}"`, `printenv ${name}`, `powershell -c "[Environment]::GetEnvironmentVariable('${name}','User')"`];
    const powershell = [`Write-Output $env:${name}`, `[Environment]::GetEnvironmentVariable('${name}','User')`, 'Get-ItemProperty HKCU:\\Environment', 'reg query HKEY_CURRENT_USER\\Environment'];
    for (const command of bash) assert.equal(covers(deny, 'Bash', command), true, command);
    for (const command of powershell) assert.equal(covers(deny, 'PowerShell', command), true, command);
  }
  assert.equal(covers(deny, 'Bash', 'npm test'), false);
});

test('hideKeys: false leaves the variables in the commands, and goes on refusing the forms that read one', async (t) => {
  const { files } = await applied(t, forgeProject(FORGE_CONFIG.replace('    base: main\n', '    base: main\n    hideKeys: false\n')));
  const on = await applied(t);
  assert.equal(forgeOf(files).hideKeys, false);
  assert.equal(forgeOf(on.files).hideKeys, undefined);
  assert.deepEqual(forgeOf(files).keyVariables, forgeOf(on.files).keyVariables, 'git still goes without them');
  const { allow, deny } = settingsOf(files).permissions;
  assert.deepEqual(allow.filter((rule) => /unset|Remove-Item/.test(rule)), []);
  assert.deepEqual(deny, settingsOf(on.files).permissions.deny);
});

test('a plant whose targets have no key has no rule about one', async (t) => {
  const { files } = await applied(t, forgeProject(FORGE_CONFIG.replace(/^ {4}keyEnv: .*\n/gm, '')));
  assert.deepEqual(forgeOf(files).keyVariables, []);
  const { allow, deny } = settingsOf(files).permissions;
  assert.deepEqual([...allow, ...deny].filter((rule) => /unset|Remove-Item|HKCU|GetEnvironmentVariable/.test(rule)), []);
});

test('the skill of a station has the calls it can make, and what lives in the pull request', async (t) => {
  const { files } = await applied(t);
  const skill = (id: string): string => files[`.claude/skills/factory-${id}/SKILL.md`]!;
  const implement = skill('implement');
  assert.match(implement, /`mcp__factory-repo__commit` with `\{"issue":"<key>","station":"implement","message":"<message>","paths":\["<path>"\]\}`/);
  assert.match(implement, /`mcp__factory-repo__push_branch` with `\{"issue":"<key>","commit":"<hash>"\}`/);
  assert.match(implement, /- `open_pull_request`: `issue="<key>" commit="<full hash>"`/);
  assert.match(implement, /<write op="open_pull_request" issue="SHOP-123"/);
  assert.doesNotMatch(implement, /transition_issue/);
  assert.doesNotMatch(implement, /- `(commit|push_branch|start_branch)`:/);
  assert.match(implement, /delivers it, in the state `draft`[^]*The issue keeps its status/);
  assert.match(implement, /`change` \(status none of its own: it is in the pull request, as `draft`/);
  assert.doesNotMatch(implement, /No merge, push or code change/);
  assert.match(implement, /docs\/agents\/forge\.md/);

  const review = skill('review');
  // The examples are batches the board takes, once the marker gives place to a hash.
  for (const text of [implement, review]) assert.equal(parseLote(/```html\n([^]*?)```/.exec(text)![1]!.replace('[full hash]', 'a'.repeat(40)), { forge: true }).writes.length, 1);
  assert.match(review, /<finding id="f1"/);
  assert.match(review, /`submit_review` delivers it\. The transition to `review-report` is the\n {2}last write/);
  assert.match(review, /No merge, push or code change/);
  assert.match(review, /mcp__github-code__pull_request_read/);
  assert.doesNotMatch(review, /mcp__factory-repo__commit/);
  assert.match(review, /to Jira \/ GitHub, only after showing/);

  const tickets = skill('tickets');
  assert.doesNotMatch(tickets, /## Repository|forge\.md|factory-repo/);
  assert.match(tickets, /No merge, push or code change/);

  assert.match(files['.claude/skills/factory/SKILL.md']!, /`change` \(in the pull request, as `draft`\)/);
  const inspector = (id: string): string => /^tools: (.*)$/m.exec(Object.entries(files).find(([path]) => path.startsWith('.claude/agents/') && path.endsWith(`${id}.md`))![1])![1]!;
  assert.match(inspector('implement'), /mcp__factory-repo__branch_status, mcp__factory-repo__branch_diff.*mcp__github-code__pull_request_read/);
  assert.doesNotMatch(inspector('implement'), /Bash|factory-repo__commit/);
  assert.doesNotMatch(inspector('tickets'), /factory-repo|github-code/);
  const doc = files['docs/agents/forge.md']!;
  for (const text of ['acme/shop', 'main', 'factory/{key}', 'mcp__github-code__']) assert.ok(doc.includes(text), text);
});

/** The project with `merge` in the station and in its machine. */
const withMerge = (id: string, config = FORGE_CONFIG): Record<string, string> =>
  forgeProject(config, Object.fromEntries([`stations/${id}.md`, `machines/${id}-machine.md`].map((path) => [path, forgePreset()[path]!.replace(/^(writes|can): \[/m, '$1: [merge, ')])));

test('a machine with merge: the skill sends it in the batch, and does not forbid what it lists', async (t) => {
  const rule = async (id: string, config?: string): Promise<string> => {
    const text = (await applied(t, withMerge(id, config))).files[`.claude/skills/factory-${id}/SKILL.md`]!;
    assert.match(text, /- `merge`: `issue=/);
    assert.match(text, /mcp__factory-repo__merge_check/);
    assert.doesNotMatch(text, /[Nn]o merge|Nada de merge|nem de merge/);
    return text;
  };
  assert.match(await rule('review'), /- No push or code change at this station\. The merge goes out only as a write of the approved batch\./);
  assert.match(await rule('implement'), /no `git commit`, `git push`\n {2}or program of the forge in a shell; the merge goes out only as a write of the approved batch\./);
  const ptBR = FORGE_CONFIG.replace('name: shop\n', 'name: shop\nlocale: pt-BR\n');
  assert.match(await rule('review', ptBR), /Nada de push ou alteração de código nesta estação\. O merge só sai como escrita do lote aprovado\./);
  assert.match(await rule('implement', ptBR), /em um shell; o merge só sai como escrita do lote aprovado\./);
});

/** A second line, of Bug, through the same stations. */
function twoTypes(jira: string): Record<string, string> {
  const preset = Object.fromEntries(Object.entries(forgePreset()).map(([path, text]) => [path, text.replace('issueTypes: [Story]', 'issueTypes: [Story, Bug]')]));
  preset['preset.yaml'] = preset['preset.yaml']!.replace('packs:\n', '  fix:\n    type: Bug\n    stations: [tickets, implement, review]\n    delivers: review-report\n    loops:\n      rework: { from: review, to: implement }\npacks:\n');
  return forgeProject(FORGE_CONFIG.replace('jira: { status: "In review" }', jira), preset);
}

test('a status only in some types: the skill says in which there is a transition', async (t) => {
  const review = async (jira: string): Promise<string> => (await applied(t, twoTypes(jira))).files['.claude/skills/factory-review/SKILL.md']!;
  const some = await review('jira: { byType: { Bug: "In review" } }');
  assert.match(some, /`submit_review` delivers it\. In Bug, the transition to `review-report` is the\n {2}last write\. In Story, the batch has no transition: the issue keeps its status\./);
  assert.match(some, /When done: `review-report` \(status in Bug, "In review"; in Story, none of its own: it is in the pull request, as `review`, and the issue keeps the one it has\)/);
  for (const jira of ['jira: { status: "In review" }', 'jira: { byType: { Bug: "In review", Story: "In review" } }']) {
    const all = await review(jira);
    assert.match(all, /`submit_review` delivers it\. The transition to `review-report` is the\n {2}last write\./);
    assert.match(all, /When done: `review-report` \(status "In review"\)/);
  }
});

test('in the language of the factory', async (t) => {
  const { files } = await applied(t, forgeProject(FORGE_CONFIG.replace('name: shop\n', 'name: shop\nlocale: pt-BR\n')));
  const skill = files['.claude/skills/factory-implement/SKILL.md']!;
  assert.match(skill, /## Repositório/);
  assert.match(skill, /A issue fica com o status que tem/);
  assert.equal(/\{(forgeRules|code|delivery|destinations|pullRequest)\}/.test(Object.entries(files).filter(([path]) => path.endsWith('.md')).map(([, text]) => text).join('\n')), false);
});

test("a forge of the preset: the board reads the copy, the lockfile has the adapter's hash", async (t) => {
  const { root, files, model } = await applied(t, acmeProject());
  const { manifest } = await readBoardConfig(root);
  const copy = manifest.forges!['acme-forge']!;
  assert.deepEqual({ ...copy.spec, doc: undefined }, { ...model.forgeAdapter!.spec, doc: undefined });
  assert.equal(copy.readToolPattern, forgeOf(files).readToolPattern);
  assert.deepEqual(Object.keys((JSON.parse(files['factory/factory.lock.json']!) as { adapters: object }).adapters), ['acme-forge']);
  assert.deepEqual(manifest.stations.review!.tools.filter((tool) => tool.startsWith('mcp__acme__')), ['mcp__acme__post_review']);
});

test("the copy of a forge reads back as the adapter, with a review by steps too", () => {
  const { spec } = builtinForges()['github-forge']!;
  const back = parseForgeAdapter(JSON.parse(JSON.stringify(runtimeForgeAdapter(spec))), undefined, 'preset');
  const comparable = (s: typeof spec): object => ({ ...s, doc: undefined, reads: { ...s.reads, pattern: undefined } });
  assert.deepEqual(comparable(back), comparable(spec));
});

test('a plant without a forge generates nothing of one', async (t) => {
  for (const config of [PROJECT_CONFIG_V4, PROJECT_CONFIG_GITHUB_V4]) {
    const { files } = await applied(t, projectFixture(config));
    const own = Object.entries(files).filter(([path]) => !path.endsWith('.mjs'));
    assert.deepEqual(own.filter(([path]) => /repo\.mjs|forge\.md/.test(path)), []);
    assert.deepEqual(own.filter(([, text]) => /factory-repo|repo\.mjs|NotebookEdit|\bunset\b|"loops"|"places"/.test(text)).map(([path]) => path), []);
    assert.equal('.claude/factory/repo.mjs' in files, false);
  }
});

