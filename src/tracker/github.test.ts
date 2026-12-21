import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WRITES } from '../preset/model.js';
import { type CallContext, UnsupportedWrite } from './adapter.js';
import { github, issueNumber } from './github.js';
import { getAdapter, getFormat } from './registry.js';
import { setLocale } from '../i18n/locale.js';

setLocale('en');

const REPO = { owner: 'octo-org', repo: 'app' };

function ctx(over: Partial<CallContext> = {}): CallContext {
  return {
    project: 'DEMO',
    repository: 'octo-org/app',
    issueType: (type) => type,
    subtaskType: 'Subtask',
    key: (ref) => (ref.startsWith('DEMO-') ? ref : `<chave de ${ref} no github>`),
    status: (state) => `factory:${state}`,
    ...over,
  };
}

test('each factory write has its own granular tool, so the hook tells a transition from an edit', () => {
  const tools = Object.fromEntries(WRITES.map((w) => [w, github.writeTool(w).tool]));
  assert.deepEqual(tools, {
    update_issue: 'update_issue_body',
    create_issue: 'create_issue',
    create_subtask: 'create_issue',
    link_issues: 'issue_dependency_write',
    transition_issue: 'update_issue_labels',
    add_comment: 'add_issue_comment',
  });
  assert.equal(new Set([tools.update_issue, tools.transition_issue, tools.add_comment, tools.link_issues]).size, 4);
  assert.equal(github.mcpUrlProblem!(new URL('https://api.example.com/mcp?features=issues_granular,issue_dependencies')), undefined);
  assert.match(github.mcpUrlProblem!(new URL('https://api.example.com/mcp?features=issues_granular')) ?? '', /features=issues_granular,issue_dependencies.*missing: issue_dependencies/);
});

test('the stamp goes in the body; labels and dependencies have no text and no stamp', () => {
  assert.equal(github.writeTool('update_issue').textField, 'body');
  assert.equal(github.writeTool('add_comment').textField, 'body');
  assert.equal(github.writeTool('create_issue').textField, 'body');
  assert.equal(github.writeTool('transition_issue').textField, undefined);
  assert.equal(github.writeTool('link_issues').textField, undefined);
  assert.equal(github.formatStamp('factory x'), '\n\n----\n_factory x_');
});

test('every argument has a rule: owner and repo are the configured repository, numbers are issues', () => {
  assert.deepEqual(github.writeTool('add_comment').args, { owner: 'repoOwner', repo: 'repoName', issue_number: 'issueNumber', body: 'content' });
  assert.deepEqual(github.writeTool('create_subtask').args, { owner: 'repoOwner', repo: 'repoName', title: 'content', body: 'content', parent_issue_number: 'issueNumber' });
  assert.deepEqual(github.writeTool('link_issues').args.type, { oneOf: ['blocking'] });
});

test('the PROJECT-N key becomes the issue number; a placeholder stays as it is', () => {
  assert.equal(issueNumber('DEMO-83'), 83);
  assert.equal(issueNumber('<chave de t1 no github>'), '<chave de t1 no github>');
});

test('update, comment and sub-issue calls', () => {
  assert.deepEqual(github.buildCall('update_issue', { issue: 'DEMO-7' }, { description: 'New body' }, ctx()), {
    tool: 'update_issue_body',
    args: { ...REPO, issue_number: 7, body: 'New body' },
  });
  assert.deepEqual(github.buildCall('add_comment', { issue: 'DEMO-7' }, { comment: 'Hi' }, ctx()), {
    tool: 'add_issue_comment',
    args: { ...REPO, issue_number: 7, body: 'Hi' },
  });
  assert.deepEqual(github.buildCall('create_subtask', { parent: 'DEMO-7' }, { summary: 'Slice', description: 'Do it' }, ctx()), {
    tool: 'create_issue',
    args: { ...REPO, title: 'Slice', body: 'Do it', parent_issue_number: 7 },
  });
  const created = github.buildCall('create_issue', { type: 'Task' }, { summary: 'Q?' }, ctx());
  assert.deepEqual(created.args, { ...REPO, title: 'Q?' });
  assert.match(created.note ?? '', /without the type Task/);
});

test('blocking link: from blocks to, with keys created in the same batch as placeholders', () => {
  const call = github.buildCall('link_issues', { type: 'Blocks', from: 't1', to: 'DEMO-9' }, {}, ctx());
  assert.deepEqual(call.args, { ...REPO, method: 'add', type: 'blocking', issue_number: '<chave de t1 no github>', related_issue_number: 9 });
  assert.match(call.note ?? '', /number of the created issue \(84 for DEMO-84\)/);
  assert.equal(github.buildCall('add_comment', { issue: 'DEMO-7' }, { comment: 'x' }, ctx()).note, undefined);
});

test('transition: the labels are read at the time, so the call carries a placeholder and a note', () => {
  const call = github.buildCall('transition_issue', { issue: 'DEMO-7', state: 'ready' }, {}, ctx());
  assert.equal(call.tool, 'update_issue_labels');
  assert.deepEqual({ ...call.args, labels: undefined }, { ...REPO, issue_number: 7, labels: undefined });
  assert.match(String(call.args.labels), /^<.*factory:ready.*>$/);
  assert.match(call.note ?? '', /get_labels/);
});

test('what GitHub cannot take in the same call is refused, not dropped', () => {
  const refused = (fn: () => unknown, re: RegExp) => assert.throws(fn, (e: unknown) => e instanceof UnsupportedWrite && re.test(e.message));
  refused(() => github.buildCall('update_issue', { issue: 'DEMO-7' }, { summary: 'T', description: 'B' }, ctx()), /title/);
  refused(() => github.buildCall('update_issue', { issue: 'DEMO-7' }, { labels: ['x'], description: 'B' }, ctx()), /labels/);
  refused(() => github.buildCall('create_issue', {}, { summary: 'T', labels: ['x'] }, ctx()), /labels/);
  refused(() => github.buildCall('link_issues', { type: 'Relates', from: 'DEMO-1', to: 'DEMO-2' }, {}, ctx()), /Relates/);
  refused(() => github.buildCall('link_issues', { type: 'Blocks', from: 'DEMO-1', to: 'DEMO-2' }, { comment: 'c' }, ctx()), /comment/);
  refused(() => github.buildCall('transition_issue', { issue: 'DEMO-1', state: 'ready' }, { comment: 'c' }, ctx()), /comment/);
});

test('reading an issue: key from the number, status and type from the labels', () => {
  const read = github.readIssue(
    { method: 'get', issue_number: 12 },
    { number: 12, title: 'Login', body: 'Text', labels: [{ name: 'bug-ish' }, { name: 'factory:ready' }, 'Story'], updated_at: '2026-12-01T00:00:00Z' },
    { project: 'DEMO', states: { ready: 'factory:ready' }, issueTypes: { Story: 'Story' }, updatedField: 'updated_at' },
  );
  assert.deepEqual(read, { key: 'DEMO-12', summary: 'Login', status: 'factory:ready', type: 'Story', description: 'Text', updated: '2026-12-01T00:00:00Z' });
});

test('the issue type wins over a type label; other read methods are not a read of the issue', () => {
  const rc = { project: 'DEMO', states: {}, issueTypes: { Story: 'Story' }, updatedField: 'updated_at' };
  assert.equal(github.readIssue({ method: 'get' }, { number: 3, type: { name: 'Bug' }, labels: ['Story'] }, rc)?.type, 'Bug');
  assert.equal(github.readIssue({ method: 'get_comments', issue_number: 3 }, { number: 3 }, rc), undefined);
  assert.equal(github.askedKey({ issue_number: 3 }, 'DEMO'), 'DEMO-3');
  assert.equal(github.askedKey({ issue_number: 'x' }, 'DEMO'), undefined);
});

test('created key: from the number field or the issue URL', () => {
  assert.equal(github.createdKey('{"id":991,"number":84,"url":"https://github.com/octo-org/app/issues/84"}', 'DEMO'), 'DEMO-84');
  assert.equal(github.createdKey('{"url":"https://github.com/octo-org/app/issues/85"}', 'DEMO'), 'DEMO-85');
  assert.equal(github.createdKey('created', 'DEMO'), undefined);
});

test('registry, reads and the issue-tracker document', () => {
  assert.equal(getAdapter('github'), github);
  assert.equal(getFormat('github'), github);
  assert.ok(github.readTools.includes(github.getIssueTool));
  assert.match('issue_read', new RegExp(github.readToolPattern));
  assert.doesNotMatch('update_issue_body', new RegExp(github.readToolPattern));
  assert.doesNotMatch('issue_write', new RegExp(github.readToolPattern));
  assert.equal(github.keyHeader, 'Authorization');
  assert.equal(github.keyScheme, 'Bearer');
  const doc = github.issueTrackerDoc({
    factory: 'exemplo',
    project: 'DEMO',
    repository: 'octo-org/app',
    mcpServer: 'github',
    issueTypes: ['Story', 'Bug'],
    subtaskType: 'Subtask',
    decisionType: 'Task',
    states: [{ state: 'ready', status: 'factory:ready' }],
    locale: 'en',
  });
  assert.match(doc, /repository \*\*octo-org\/app\*\*/);
  assert.match(doc, /`DEMO-123` is issue\s+#123/);
  assert.match(doc, /\| `ready` \| `factory:ready` \|/);
  assert.match(doc, /`mcp__github__update_issue_labels`/);
});

test('a decision ticket with a parent is a sub-issue of it (map station, no Relates link on GitHub)', () => {
  const call = github.buildCall('create_issue', { type: 'Task', parent: 'DEMO-5' }, { summary: 'Which database?' }, ctx());
  assert.deepEqual(call.args, { ...REPO, title: 'Which database?', parent_issue_number: 5 });
});

test('a read of another repository is not the source: no item, and no missing mark on a 404', () => {
  const rc = { project: 'DEMO', states: {}, issueTypes: {}, updatedField: 'updated_at', repository: 'octo-org/app' };
  assert.equal(github.readIssue({ method: 'get', owner: 'other', repo: 'lib', issue_number: 5 }, { number: 5, title: 'x' }, rc), undefined);
  assert.equal(github.readIssue({ method: 'get', owner: 'Octo-Org', repo: 'App', issue_number: 5 }, { number: 5, title: 'x' }, rc)?.key, 'DEMO-5');
  assert.equal(github.askedKey({ owner: 'other', repo: 'lib', issue_number: 5 }, 'DEMO', 'octo-org/app'), undefined);
  assert.equal(github.askedKey({ owner: 'octo-org', repo: 'app', issue_number: 5 }, 'DEMO', 'octo-org/app'), 'DEMO-5');
});

test('refusals come in the factory language', () => {
  setLocale('pt-BR');
  try {
    assert.throws(() => github.buildCall('transition_issue', { issue: 'DEMO-1', state: 'ready' }, { comment: 'c' }, ctx()), /não recebe comentário no transition_issue/);
  } finally {
    setLocale('en');
  }
});

test('the gh CLI and other GitHub MCP servers are declared as paths that skip the hook', () => {
  assert.deepEqual(github.shellDenied, ['gh issue', 'gh api']);
  const other = new RegExp(github.otherServerPattern!, 'i');
  assert.match('https://api.githubcopilot.com/mcp/', other);
  assert.match('docker run -i --rm ghcr.io/github/github-mcp-server', other);
  assert.match('npx -y @modelcontextprotocol/server-github', other);
  assert.doesNotMatch('https://mcp.example.com/jira-mcp/mcp', other);
});
