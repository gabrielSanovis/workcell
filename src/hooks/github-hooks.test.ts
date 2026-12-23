import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { fakeGit, PROJECT_CONFIG_GITHUB, PROJECT_CONFIG_V3, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { runHook } from '../testing/hooks.js';

/**
 * A factory with GitHub Issues (issue #83), from `workcell apply` to the write hook: the generated files
 * name the GitHub tools, and the hook checks owner, repo and issue number against the configured
 * repository before a write goes through.
 */

const HOOK = 'pre-tool-use';
const POST = 'post-tool-use';
const SESSION = 'session-1';
const BODY = 'mcp__github__update_issue_body';
const LABELS = 'mcp__github__update_issue_labels';
const RECORD = 'mcp__factory-board__record_batch';
const VERDICT = 'mcp__factory-board__verdict';
const REPO = { owner: 'octo-org', repo: 'app' };

type Out = { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string; updatedInput?: Record<string, unknown> } };

async function project(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG_GITHUB), 'factory/local.yaml': 'person: "Ana Souza"\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

const tool = (root: string, tool_name: string, tool_input: unknown) => runHook(root, HOOK, { session_id: SESSION, hook_event_name: 'PreToolUse', cwd: root, tool_name, tool_input });
const decision = (root: string, tool_name: string, tool_input: unknown) => (tool(root, tool_name, tool_input).json as Out).hookSpecificOutput;

/** The station's inspector approves the batch, and the station records it on the board, as in the real flow. */
function approve(root: string, lote: string) {
  const agent_id = 'a0000000000000001';
  const agent_type = 'factory-inspector-refinar';
  const payload = { session_id: SESSION, cwd: root, tool_name: VERDICT, tool_input: { code: 'APPROVED', reasons: [] }, agent_id, agent_type };
  runHook(root, HOOK, { ...payload, hook_event_name: 'PreToolUse' });
  runHook(root, POST, { ...payload, hook_event_name: 'PostToolUse', tool_response: [{ type: 'text', text: 'APPROVED: report' }] });
  const prompt = `Issue DEMO-1.\n<<<LOTE\n${lote}\nLOTE>>>\n`;
  const response = { status: 'completed', agentId: agent_id, content: [{ type: 'text', text: 'Report.' }] };
  runHook(root, POST, { session_id: SESSION, hook_event_name: 'PostToolUse', cwd: root, tool_name: 'Agent', tool_input: { subagent_type: agent_type, description: 'inspection', prompt }, tool_response: response });
  const input = { station: 'refinar', issue: 'DEMO-1', lote: `<<<LOTE\n${lote}\nLOTE>>>` };
  const pre = tool(root, RECORD, input);
  assert.match(pre.stdout, /"allow"/, pre.stdout);
  runHook(root, POST, { session_id: SESSION, hook_event_name: 'PostToolUse', cwd: root, tool_name: RECORD, tool_input: input, tool_response: { content: [{ type: 'text', text: 'Lote gravado no board (1 item).' }] } });
}

const LOTE = '<write op="update_issue" issue="DEMO-1"><field name="description"><p>Problem: the total differs</p></field></write><write op="transition_issue" issue="DEMO-1" state="refined" />';

test('apply: the GitHub server goes in .mcp.json with Bearer, and the docs and manifest name the GitHub tools', async (t) => {
  const root = await project(t);
  const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8'));
  assert.deepEqual(mcp.mcpServers.github, {
    type: 'http',
    url: 'https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies',
    headers: { 'X-MCP-Features': 'issues_granular,issue_dependencies', Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' },
  });
  const manifest = JSON.parse(await readFile(join(root, '.claude/factory/manifest.json'), 'utf8'));
  assert.equal(manifest.targets.github.repository, 'octo-org/app');
  assert.equal(manifest.targets.github.transitionTool, LABELS);
  const doc = await readFile(join(root, 'docs/agents/issue-tracker.md'), 'utf8');
  assert.match(doc, /octo-org\/app/);
  const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'));
  assert.ok(settings.permissions.allow.includes('mcp__github__issue_read'));
  assert.ok(!settings.permissions.allow.includes(BODY));
});

test('approved body update: asks, with the stamp at the end of the body', async (t) => {
  const root = await project(t);
  tool(root, 'Skill', { skill: 'factory-refinar' });
  approve(root, LOTE);
  const out = decision(root, BODY, { ...REPO, issue_number: 1, body: 'Problem: the total differs' });
  assert.equal(out.permissionDecision, 'ask', out.permissionDecisionReason);
  assert.match(String(out.updatedInput!.body), /^Problem: the total differs\n\n----\n_fábrica exemplo · estação refinar/);
});

test('another repository or a value that is not an issue number is refused', async (t) => {
  const root = await project(t);
  tool(root, 'Skill', { skill: 'factory-refinar' });
  approve(root, LOTE);
  const other = decision(root, BODY, { owner: 'someone', repo: 'app', issue_number: 1, body: 'Problem: the total differs' });
  assert.equal(other.permissionDecision, 'deny');
  assert.match(other.permissionDecisionReason, /octo-org\/app/);
  const notNumber = decision(root, BODY, { ...REPO, issue_number: 'DEMO-1', body: 'Problem: the total differs' });
  assert.equal(notNumber.permissionDecision, 'deny');
  const extra = decision(root, BODY, { ...REPO, issue_number: 1, body: 'Problem: the total differs', state: 'closed' });
  assert.equal(extra.permissionDecision, 'deny');
});

test('labels transition: no text, so no stamp; it still asks and marks the end of the station', async (t) => {
  const root = await project(t);
  tool(root, 'Skill', { skill: 'factory-refinar' });
  approve(root, LOTE);
  const input = { ...REPO, issue_number: 1, labels: ['bug', 'factory:refined'] };
  const out = decision(root, LABELS, input);
  assert.equal(out.permissionDecision, 'ask', out.permissionDecisionReason);
  assert.deepEqual(out.updatedInput, input);
  runHook(root, POST, { session_id: SESSION, hook_event_name: 'PostToolUse', cwd: root, tool_name: LABELS, tool_input: input, tool_response: '{}' });
  const state = JSON.parse(await readFile(join(root, '.claude/factory/state', `${SESSION}.json`), 'utf8'));
  assert.equal(state.transitioned, true);
});

test('a GitHub tool that is neither a read nor a factory write is refused; a read passes', async (t) => {
  const root = await project(t);
  tool(root, 'Skill', { skill: 'factory-refinar' });
  assert.equal(decision(root, 'mcp__github__update_issue_state', { ...REPO, issue_number: 1, state: 'closed' }).permissionDecision, 'deny');
  assert.equal(tool(root, 'mcp__github__issue_read', { ...REPO, issue_number: 1, method: 'get' }).stdout, '');
});

test('settings deny the gh CLI paths that write to issues; a Jira factory does not get them', async (t) => {
  const root = await project(t);
  const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'));
  for (const rule of ['Bash(gh issue*)', 'Bash(bash *gh api*)', 'Bash(/*/gh issue*)', 'PowerShell(gh.exe api*)']) assert.ok(settings.permissions.deny.includes(rule), rule);
  assert.ok(!settings.permissions.deny.some((r: string) => /\(\*[^:/]?gh(\.exe)? /.test(r)), 'no rule matches gh issue in the middle of a text');
  const jira = await tempDir(t);
  await writeTree(jira, { ...projectFixture(PROJECT_CONFIG_V3), 'factory/local.yaml': 'person: "Ana Souza"\n' });
  const { diag } = await runApply({ dir: jira, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  const jiraSettings = JSON.parse(await readFile(join(jira, '.claude/settings.json'), 'utf8'));
  assert.deepEqual(jiraSettings.permissions.deny.filter((r: string) => /\bgh(\.exe)? /.test(r)), []);
});

test('session start warns about the general GitHub MCP server, which writes to the same issues', async (t) => {
  const root = await project(t);
  const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8'));
  mcp.mcpServers['github-all'] = { type: 'http', url: 'https://api.githubcopilot.com/mcp/' };
  await writeTree(root, { '.mcp.json': JSON.stringify(mcp) });
  const run = runHook(root, 'session-start', { session_id: SESSION, hook_event_name: 'SessionStart', cwd: root, source: 'startup' }, { GITHUB_MCP_TOKEN: 'x', FACTORY_DOCTOR: '1' });
  const checks = (run.json as { checks: { code: string; message: string }[] }).checks;
  const check = checks.find((c) => c.code === 'other-tracker-server');
  assert.ok(check, JSON.stringify(checks));
  assert.match(check.message, /github-all/);
});

test('a GitHub server in another project of ~/.claude.json is not active here: no warning; one in this project is', async (t) => {
  const root = await project(t);
  const home = await tempDir(t);
  const server = { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] };
  const write = (projects: Record<string, unknown>) => writeTree(home, { '.claude.json': JSON.stringify({ projects }) });
  const codes = () => {
    const run = runHook(root, 'session-start', { session_id: SESSION, hook_event_name: 'SessionStart', cwd: root, source: 'startup' }, { GITHUB_MCP_TOKEN: 'x', FACTORY_DOCTOR: '1', HOME: home, USERPROFILE: home });
    return (run.json as { checks: { code: string }[] }).checks.map((c) => c.code);
  };
  await write({ [join(home, 'other-project')]: { mcpServers: { gh: server } } });
  assert.ok(!codes().includes('other-tracker-server'));
  await write({ [root.replaceAll('\\', '/')]: { mcpServers: { gh: server } } });
  assert.ok(codes().includes('other-tracker-server'));
});
