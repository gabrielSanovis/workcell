import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { CallContext } from '../adapter.js';
import { UnsupportedWrite } from '../adapter.js';
import { builtinAdapters, load } from '../builtin.js';
import { WRITES } from '../../preset/model.js';
import { setLocale } from '../../i18n/locale.js';
import type { Loose } from '../../hooks/common.js';
import { declarativeAdapter } from './adapter.js';
import { AdapterError, parseAdapter } from './spec.js';
import { fillArgs, issueNumber } from './template.js';

setLocale('en');

const SOURCES = JSON.parse(readFileSync(new URL('../adapters.json', import.meta.url), 'utf8')) as Record<string, { adapter: Record<string, unknown>; docs: Record<string, string> }>;

/** A copy of the built-in Jira adapter, changed by `edit`, to test one refusal at a time. */
function jiraWith(edit: (a: Record<string, Loose>) => void): () => unknown {
  const raw = structuredClone(SOURCES.jira!.adapter) as Record<string, Loose>;
  edit(raw);
  return () => parseAdapter(raw, SOURCES.jira!.docs);
}

function refusedWith(code: string, edit: (a: Record<string, Loose>) => void): void {
  assert.throws(jiraWith(edit), (e: unknown) => e instanceof AdapterError && e.code === code, code);
}

const ctx: CallContext = {
  project: 'DEMO',
  repository: 'octo-org/app',
  issueType: (t) => (t === 'Story' ? 'História' : t),
  subtaskType: 'Sub-task',
  key: (ref) => (ref.startsWith('DEMO-') ? ref : `<key of ${ref}>`),
  status: (state, issue) => `${state}@${issue ?? '-'}`,
};

test('the built-in adapters are the folders of src/tracker/adapters, Jira first, each mapping every write', () => {
  const folders = readdirSync(new URL('../../../src/tracker/adapters/', import.meta.url)).sort();
  assert.deepEqual(Object.keys(builtinAdapters()), ['jira', 'github']);
  assert.deepEqual(folders, ['github', 'github-forge', 'jira']);
  for (const [type, { adapter, docs }] of Object.entries(SOURCES).filter(([, source]) => source.adapter.kind === 'tracker')) {
    const spec = parseAdapter(adapter, docs);
    assert.deepEqual(Object.keys(spec.operations).sort(), [...WRITES].sort(), type);
    assert.ok(Object.values(spec.operations).every((op) => op.class === 'external'), `${type}: every tracker write is external`);
    assert.deepEqual(Object.keys(docs).sort(), ['en', 'pt-BR'], type);
  }
});

test('no file of src/tracker names a Jira or GitHub tool: the names live in the adapter files (SC-006)', () => {
  const dir = new URL('../../../src/tracker/', import.meta.url);
  const tools = ['jira_create_issue', 'jira_transition_issue', 'update_issue_labels', 'issue_dependency_write', 'add_issue_comment', 'create_pull_request', 'pull_request_read', 'merge_pull_request', 'submit_pending_pull_request_review'];
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  for (const file of files) {
    const text = readFileSync(new URL(file.replace(/\\/g, '/'), dir), 'utf8');
    for (const tool of tools) assert.ok(!text.includes(tool), `${file} names ${tool}`);
  }
});

test('the format refuses what it does not know, with the code of contracts/adapter.md', () => {
  refusedWith('adapter-schema', (a) => (a.adapterSchema = 2));
  refusedWith('unknown-kind', (a) => (a.kind = 'forge'));
  refusedWith('unknown-kind', (a) => (a.kind = 'wiki'));
  for (const key of ['remotes', 'shell', 'pipelines', 'ci', 'denied']) refusedWith('adapter-schema', (a) => (a[key] = []));
  refusedWith('unknown-operation', (a) => (a.operations.merge = a.operations.add_comment));
  refusedWith('unknown-arg-rule', (a) => (a.operations.add_comment.args.comment = 'anything'));
  refusedWith('template-arg-without-rule', (a) => (a.operations.add_comment.call.extra = '{project}'));
  refusedWith('unknown-expression', (a) => (a.operations.add_comment.call.comment = '{secret:comment}'));
  refusedWith('unknown-converter', (a) => (a.text.converter = 'rich-text'));
  refusedWith('unknown-converter', (a) => (a.operations.link_issues.converters.comment = 'rtf'));
  refusedWith('unknown-extractor', (a) => (a.reads.issue.fields.key = [{ env: 'HOME' }]));
  refusedWith('invalid-pattern', (a) => (a.reads.pattern = '^(jira_'));
  refusedWith('invalid-pattern', (a) => (a.createdKey.patterns = ['"key":"{project}-\\d+"']));
  refusedWith('adapter-schema', (a) => (a.operations.transition_issue.note = 'nowhere'));
  refusedWith('adapter-schema', (a) => (a.messages.subtasksHow = { 'pt-BR': 'só português' }));
  refusedWith('adapter-schema', (a) => delete a.doc.rows.states);
  // A header of the address: of a parameter in urlQuery, and with a header's name.
  const query = { urlQuery: { features: ['issues'] } };
  assert.doesNotThrow(jiraWith((a) => (a.server = { ...query, urlQueryHeaders: { features: 'X-Features' } })));
  refusedWith('adapter-schema', (a) => (a.server = { urlQueryHeaders: { features: 'X-Features' } }));
  refusedWith('adapter-schema', (a) => (a.server = { ...query, urlQueryHeaders: { toolsets: 'X-Features' } }));
  refusedWith('adapter-schema', (a) => (a.server = { ...query, urlQueryHeaders: { features: 'X Features' } }));
  // Header names ignore case: one repeated, or equal to the key's, would send the wrong value in silence.
  refusedWith('adapter-schema', (a) => (a.server = { ...query, keyHeader: 'Authorization', urlQueryHeaders: { features: 'authorization' } }));
  refusedWith('adapter-schema', (a) => (a.server = { urlQuery: { features: ['a'], toolsets: ['b'] }, urlQueryHeaders: { features: 'X-Same', toolsets: 'x-same' } }));
  // A typo in an expression's argument, a condition, a message, a read field or encode is refused too.
  refusedWith('unknown-expression', (a) => (a.operations.add_comment.call.comment = '{field:comentario}'));
  refusedWith('unknown-expression', (a) => (a.operations.add_comment.call.issue_key = '{key}'));
  refusedWith('unknown-expression', (a) => (a.operations.add_comment.call.issue_key = '{project:x}'));
  refusedWith('unknown-expression', (a) => (a.operations.add_comment.refuse = [{ when: { field: 'sumary' }, message: 'subtasksHow' }]));
  refusedWith('unknown-expression', (a) => (a.operations.add_comment.refuse = [{ when: { noField: 'body' }, message: 'subtasksHow' }]));
  refusedWith('unknown-expression', (a) => (a.messages.transitionNote = 'troque pelo id de "{stauts:state}"'));
  refusedWith('unknown-expression', (a) => (a.messages.subtasksHow = { en: 'JQL {password}', 'pt-BR': 'JQL' }));
  refusedWith('adapter-schema', (a) => (a.reads.issue.fields.titel = [['summary']]));
  refusedWith('adapter-schema', (a) => (a.operations.update_issue.call.fields.encode = 'json'));
  refusedWith('adapter-schema', (a) => (a.operations.update_issue.call.fields.keepEmpty = 'yes'));
  assert.throws(
    () => parseAdapter(SOURCES.jira!.adapter, { en: 'Tools: {tool:jira_search}, secret: {password}' }),
    (e: unknown) => e instanceof AdapterError && e.code === 'unknown-expression',
  );
});

test('the class of each operation: present, known, not below the floor, with an approval it can take (008 R2, R6, R7)', () => {
  refusedWith('operation-without-class', (a) => delete a.operations.add_comment.class);
  refusedWith('unknown-operation-class', (a) => (a.operations.add_comment.class = 'safe'));
  // Every tracker write has the floor external: read cannot map one (local: the next test).
  refusedWith('class-below-floor', (a) => (a.operations.add_comment.class = 'read'));
  // Nothing lowers the approval of an irreversible operation; an unknown value is refused, and so is any approval on read or local.
  refusedWith('irreversible-needs-approval', (a) => Object.assign(a.operations.add_comment, { class: 'irreversible', approval: 'board' }));
  refusedWith('irreversible-needs-approval', (a) => Object.assign(a.operations.add_comment, { class: 'irreversible', approval: 'never' }));
  refusedWith('unknown-approval', (a) => (a.operations.add_comment.approval = 'person'));
  // Two operations on one tool (Jira create_issue and create_subtask) must agree on the guard the hook reads.
  refusedWith('tool-class-conflict', (a) => (a.operations.create_subtask.class = 'irreversible'));
  refusedWith('tool-class-conflict', (a) => (a.operations.create_subtask.approval = 'ask'));
  refusedWith('tool-class-conflict', (a) => (a.operations.create_subtask.args = { ...a.operations.create_subtask.args, extra: 'free' }));
  // The same rules in another key order are the same guard.
  assert.doesNotThrow(jiraWith((a) => (a.operations.create_subtask.args = Object.fromEntries(Object.entries(a.operations.create_subtask.args).reverse()))));
  // A raised class is accepted, and the approval is kept only when it is not the class default.
  const raised = jiraWith((a) => Object.assign(a.operations.transition_issue, { class: 'irreversible' }))() as ReturnType<typeof parseAdapter>;
  assert.equal(raised.operations.transition_issue!.class, 'irreversible');
  const adapter = declarativeAdapter(raised);
  assert.deepEqual([adapter.writeTool('transition_issue').class, adapter.writeTool('transition_issue').approval], ['irreversible', undefined]);
  const asked = declarativeAdapter(jiraWith((a) => (a.operations.add_comment.approval = 'ask'))() as ReturnType<typeof parseAdapter>);
  assert.deepEqual([asked.writeTool('add_comment').class, asked.writeTool('add_comment').approval], [undefined, 'ask']);
  const board = declarativeAdapter(jiraWith((a) => (a.operations.add_comment.approval = 'board'))() as ReturnType<typeof parseAdapter>);
  assert.equal(board.writeTool('add_comment').approval, undefined, 'board is the default of external');
});

test('a local operation has no approval and no content rule (unknown-approval, content-rule-on-local)', () => {
  // A test kind with a local floor does not exist yet (#76): the checks run on a local operation of a test adapter.
  const local = (edit: (op: Record<string, Loose>) => void) => {
    const raw = structuredClone(SOURCES.jira!.adapter) as Record<string, Loose>;
    raw.operations.add_comment.class = 'local';
    edit(raw.operations.add_comment);
    return () => parseAdapter(raw, SOURCES.jira!.docs);
  };
  const code = (c: string) => (e: unknown) => e instanceof AdapterError && e.code === c;
  assert.throws(local((op) => (op.approval = 'board')), code('unknown-approval'));
  assert.throws(local(() => {}), code('content-rule-on-local'), 'the comment argument is a content rule');
  assert.throws(
    local((op) => {
      op.args = { issue_key: 'issueKey', meta: { json: { body: 'contentList' } } };
      op.call = { issue_key: '{key:issue}' };
    }),
    code('content-rule-on-local'),
    'a content rule inside json counts too',
  );
  // Without content rules, the local operation passes the format checks and only the floor refuses it.
  assert.throws(
    local((op) => {
      op.args = { issue_key: 'issueKey' };
      op.call = { issue_key: '{key:issue}' };
      delete op.textField;
    }),
    code('class-below-floor'),
  );
});

test('the call template: one expression keeps its type, text is filled, empty values are left out', () => {
  const numbers = { placeholder: false };
  const args = fillArgs(
    {
      n: '{number:issue}',
      t: 'to "{status:state}"',
      p: '{key:parent}',
      fixed: 'add',
      o: '{repository.owner}',
      j: { a: '{field:summary}', l: '{field:labels}', encode: 'json-text' },
      e: { a: '{field:comment}', encode: 'json-text' },
      k: { a: '{field:comment}', encode: 'json-text', keepEmpty: true },
    },
    { attrs: { issue: 'DEMO-7', state: 'ready' }, fields: { summary: 'S', labels: [] }, ctx },
    numbers,
  );
  assert.deepEqual(args, { n: 7, t: 'to "ready@DEMO-7"', fixed: 'add', o: 'octo-org', j: '{"a":"S"}', k: '{}' });
  assert.equal(numbers.placeholder, false);
  fillArgs({ n: '{number:issue}' }, { attrs: { issue: 't1' }, fields: {}, ctx }, numbers);
  assert.equal(numbers.placeholder, true);
  assert.equal(issueNumber('<key of t1>'), '<key of t1>');
});

test('a status with $ patterns goes into the call and the document as written', () => {
  const github = builtinAdapters().github!;
  const call = github.buildCall('transition_issue', { issue: 'DEMO-7', state: 'x' }, {}, { ...ctx, status: () => 'a $& b' });
  assert.equal(call.args.labels, '<issue labels with "a $& b">');
  const doc = github.issueTrackerDoc({ factory: 'f', project: 'DEMO', repository: 'o/r', mcpServer: 's', issueTypes: [], subtaskType: 'S', decisionType: 'T', states: [{ state: 'x', status: '$1 $&' }], locale: 'en' });
  assert.match(doc, /\| `x` \| `\$1 \$&` \|/);
});

test('a refusal message is filled with the write; a note with an expression that has no value is left out', () => {
  const github = builtinAdapters().github!;
  assert.throws(() => github.buildCall('link_issues', { from: 'DEMO-1', to: 'DEMO-2' }, {}, ctx), (e: unknown) => e instanceof UnsupportedWrite && /link of type :/.test(e.message));
  assert.equal(github.buildCall('create_issue', {}, { summary: 'T' }, ctx).note, undefined);
});

test('reads: paths, arguments, labels and from with positiveInt', () => {
  const github = builtinAdapters().github!;
  const rc = { project: 'DEMO', states: { ready: 'factory:ready' }, issueTypes: { Story: 'Story' }, updatedField: 'updated_at' };
  assert.equal(github.readIssue({ issue_number: '12' }, { title: 'x' }, rc)?.key, 'DEMO-12');
  assert.equal(github.readIssue({ issue_number: 0 }, { title: 'x' }, rc)?.key, undefined);
  assert.equal(github.readIssue({ method: 'get' }, { number: 9, labels: ['factory:ready'] }, rc)?.status, 'factory:ready');
  const jira = builtinAdapters().jira!;
  assert.deepEqual(jira.readIssue({ issue_key: 'DEMO-3' }, { fields: { status: { name: 'Done' }, updated: 'u' } }, { ...rc, updatedField: 'updated' }), { key: 'DEMO-3', status: 'Done', updated: 'u' });
  assert.equal(jira.askedKey({ issue_key: 3 }, 'DEMO'), undefined);
  assert.equal(jira.createdKey('created DE.MO-12', 'DE.MO'), undefined);
  assert.equal(jira.createdKey('{"key": "DEMO-12"}', 'DEMO'), 'DEMO-12');
});

test('a new adapter is data: another tracker with other tool names works through the same interface', () => {
  const raw = structuredClone(SOURCES.jira!.adapter) as Record<string, Loose>;
  raw.type = 'acme';
  raw.displayName = 'Acme';
  for (const op of Object.values<Loose>(raw.operations)) op.tool = String(op.tool).replace('jira_', 'acme_');
  raw.reads.tools = raw.reads.tools.map((t: string) => t.replace('jira_', 'acme_'));
  for (const role of ['issue', 'transitions', 'listSubtasks']) raw.reads[role].tool = String(raw.reads[role].tool).replace('jira_', 'acme_');
  raw.reads.pattern = '^acme_(get_|search)';
  const acme = declarativeAdapter(parseAdapter(raw, SOURCES.jira!.docs));
  assert.equal(acme.writeTool('add_comment').tool, 'acme_add_comment');
  assert.deepEqual(acme.buildCall('add_comment', { issue: 'DEMO-1' }, { comment: 'Hi' }, ctx), { tool: 'acme_add_comment', args: { issue_key: 'DEMO-1', comment: 'Hi' } });
  assert.match(acme.issueTrackerDoc({ factory: 'f', project: 'DEMO', mcpServer: 'acme', issueTypes: [], subtaskType: 'S', decisionType: 'T', states: [], locale: 'en' }), /`mcp__acme__jira_search`/);
});

test('a built-in adapter missing a write is refused with unmapped-operation, not a TypeError later', () => {
  const raw = structuredClone(SOURCES.jira!.adapter) as Record<string, Loose>;
  delete raw.operations.link_issues;
  delete raw.operations.add_comment;
  assert.throws(
    () => load('jira', { adapter: raw, docs: SOURCES.jira!.docs }),
    (e: unknown) => e instanceof AdapterError && e.code === 'unmapped-operation' && /link_issues, add_comment/.test(e.message),
  );
});

test('the read filter compares the argument as sent: a list with "get" is not a read of the issue', () => {
  const github = builtinAdapters().github!;
  const rc = { project: 'DEMO', states: {}, issueTypes: {}, updatedField: 'updated_at', repository: 'o/r' };
  const call = { owner: 'o', repo: 'r', issue_number: 5 };
  assert.equal(github.readIssue({ ...call, method: ['get'] }, { number: 5, title: 't' }, rc), undefined);
  assert.equal(github.readIssue({ ...call, method: 1 }, { number: 5, title: 't' }, rc), undefined);
  assert.equal(github.readIssue({ ...call, method: 'get' }, { number: 5, title: 't' }, rc)?.key, 'DEMO-5');
  assert.equal(github.readIssue(call, { number: 5, title: 't' }, rc)?.key, 'DEMO-5');
});

test('reads.access: a read tool, only the target expressions, and a valid pattern', () => {
  const withAccess = (change: Record<string, unknown>) => (a: Record<string, Loose>) => (a.reads.access = { tool: 'jira_search', call: { jql: 'project = {project}' }, denied: 'denied', ...change });
  const jira = declarativeAdapter(jiraWith(withAccess({}))() as ReturnType<typeof parseAdapter>);
  const probe = jira.accessProbe!({ project: 'DEMO' });
  assert.deepEqual([probe.tool, probe.args, probe.denied('Access DENIED'), probe.denied('rate limit')], ['jira_search', { jql: 'project = DEMO' }, true, false]);
  refusedWith('adapter-schema', withAccess({ tool: 'jira_create_issue' }));
  refusedWith('unknown-expression', withAccess({ call: { jql: '{key:issue}' } }));
  refusedWith('invalid-pattern', withAccess({ denied: '(' }));
});
