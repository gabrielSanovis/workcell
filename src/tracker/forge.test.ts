import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseYamlText } from '../config/files.js';
import { checkArgs, type ForgeArgContext } from '../hooks/arg-rules.js';
import type { Loose } from '../hooks/common.js';
import { setLocale } from '../i18n/index.js';
import { blocksOf, BrokenBlock, withBlock } from '../lote/blocks.js';
import { ACME_FORGE, ACME_FORGE_DOC, ACME_FORGE_EXAMPLES } from '../testing/forge.js';
import type { ArgRule } from './adapter.js';
import { builtinForges } from './builtin.js';
import { forgeAdapter, type ForgeCallInput, NoPullRequest } from './declarative/forge-adapter.js';
import { checksState, readChecks, readPullRequest, readReviews, readThreads, roleOfCall } from './declarative/forge-reads.js';
import { callsOf, parseForgeAdapter, READ_ROLES } from './declarative/forge-spec.js';
import { AdapterError } from './declarative/spec.js';
import { type ForgeExamples, forgeProblems } from './forge-conformance.js';
import { forgeTypes, getAdapter } from './registry.js';

setLocale('en');

const ROOT = new URL('../../src/tracker/', import.meta.url);
const json = (path: string): Loose => JSON.parse(readFileSync(new URL(path, ROOT), 'utf8'));
const SOURCE = JSON.parse(readFileSync(new URL('./adapters.json', import.meta.url), 'utf8'))['github-forge'] as { adapter: Loose; docs: Record<string, string> };
const EXAMPLES: ForgeExamples = Object.fromEntries(readdirSync(new URL('adapters/github-forge/examples/', ROOT)).map((f) => [f.replace(/\.json$/, ''), json(`adapters/github-forge/examples/${f}`)]));
const github = builtinForges()['github-forge']!;
const acme = (from = '', to = '') => {
  assert.ok(ACME_FORGE.includes(from), from);
  return forgeAdapter(parseForgeAdapter(parseYamlText(ACME_FORGE.replace(from, () => to), 'adapter.yaml'), ACME_FORGE_DOC, 'preset'));
};

const REPO = 'example-org/app';
const SHA = '4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c';

function refusedWith(code: string, edit: (a: Loose) => void): void {
  const raw = structuredClone(SOURCE.adapter) as Loose;
  edit(raw);
  assert.throws(() => parseForgeAdapter(raw, SOURCE.docs), (e: unknown) => e instanceof AdapterError && e.code === code, code);
}

test('conformance: the built-in GitHub forge and one with other names', () => {
  assert.deepEqual(forgeProblems(github, EXAMPLES), []);
  assert.deepEqual(forgeProblems(acme(), ACME_FORGE_EXAMPLES), []);
});

test('the forge is no tracker: a plant cannot name it as its target yet', () => {
  assert.deepEqual(forgeTypes(), ['github-forge']);
  assert.equal(getAdapter('github-forge'), undefined);
});

test('the format of a forge refuses what it does not know, with the code of contracts/forge-adapter.md', () => {
  refusedWith('unknown-kind', (a) => (a.kind = 'tracker'));
  for (const op of ['start_branch', 'commit', 'push_branch']) refusedWith('engine-operation', (a) => (a.operations[op] = a.operations.merge));
  refusedWith('unknown-operation', (a) => (a.operations.add_comment = a.operations.reply_review_comment));
  for (const op of ['open_pull_request', 'update_pull_request', 'submit_review']) refusedWith('missing-operation', (a) => delete a.operations[op]);
  for (const role of ['pullRequest', 'checks', 'reviews']) refusedWith('missing-read-role', (a) => delete a.reads[role]);
  refusedWith('merge-without-head', (a) => (a.operations.merge.args.expectedHeadSha = 'free'));
  refusedWith('merge-without-head', (a) => delete a.operations.merge.call.expectedHeadSha);
  for (const op of ['open_pull_request', 'submit_review']) refusedWith('class-below-floor', (a) => (a.operations[op].class = 'read'));
  refusedWith('class-below-floor', (a) => (a.operations.merge.class = 'external'));
  refusedWith('irreversible-needs-approval', (a) => (a.operations.merge.approval = 'board'));
  for (const key of ['remotes', 'pipelines', 'ci']) refusedWith('adapter-schema', (a) => delete a[key]);
  for (const path of ['/etc/**', '../other/**', 'a\\b']) refusedWith('adapter-schema', (a) => (a.ci = [path]));
  for (const step of ['open', 'comment', 'submit']) refusedWith('incomplete-review-steps', (a) => delete a.operations.submit_review.steps[step]);
  refusedWith('incomplete-review-steps', (a) => delete a.reads.reviews.fields.pending);
  refusedWith('incomplete-review-steps', (a) => delete a.reads.threads);
  refusedWith('adapter-schema', (a) => (a.operations.submit_review.tool = 'x'));
  refusedWith('invalid-pattern', (a) => (a.remotes = ['^https://github\\.com/[^/]+/[^/]+$']));
  refusedWith('invalid-pattern', (a) => (a.remotes = ['^(https://']));
  refusedWith('unknown-extractor', (a) => (a.reads.pullRequest.fields.url = [{ labelIn: 'products' }]));
  for (const rule of ['issueKey', 'projectKey', 'issueNumber']) refusedWith('unknown-arg-rule', (a) => (a.operations.merge.args.commit_message = rule));
  for (const expression of ['{project}', '{key:issue}', '{block}', '{block:other}', '{commit:x}']) refusedWith('unknown-expression', (a) => (a.operations.merge.call.pullNumber = expression));
  refusedWith('adapter-schema', (a) => delete a.operations.update_pull_request.textField);
  refusedWith('adapter-schema', (a) => (a.reads.checks.fields.state[0].values.success = 'green'));
  refusedWith('adapter-schema', (a) => delete a.reads.pullRequest.fields.headSha);
  refusedWith('read-tool-is-operation', (a) => (a.reads.diff.tool = 'create_pull_request_review'));
  refusedWith('read-pattern-matches-operation', (a) => (a.reads.pattern = 'pull_request'));
});

interface RecordedTool {
  readOnly: boolean;
  required: string[];
  arguments: Record<string, { type: string; enum?: string[] }>;
}
const { tools } = json('testdata/github-forge/tools.json') as { tools: Record<string, RecordedTool> };

function checkEnum(name: string, arg: string, rule: ArgRule): void {
  const allowed = tools[name]!.arguments[arg]!.enum;
  if (allowed && typeof rule === 'object' && 'oneOf' in rule) assert.ok(rule.oneOf.every((v) => allowed.includes(v)), `${name}.${arg}`);
}

test('the operations of the built-in forge use the tools and the arguments of the recorded list of the server', () => {
  for (const [name, op] of Object.entries(callsOf(github.spec))) {
    const tool = tools[op.tool];
    assert.ok(tool && !tool.readOnly, `${name}: ${op.tool}`);
    for (const arg of Object.keys(op.args)) assert.ok(arg in tool.arguments, `${op.tool}.${arg}`);
    for (const arg of tool.required) assert.ok(arg in op.call, `${op.tool} needs ${arg}`);
    for (const [arg, rule] of Object.entries(op.args)) checkEnum(op.tool, arg, rule);
  }
});

test('the reads of the built-in forge only read, and none of the denied tools is one', () => {
  const { reads, denied } = github.spec;
  for (const name of github.readTools) assert.equal(tools[name]?.readOnly, true, name);
  for (const role of Object.values(reads.roles)) for (const method of role.only!.in) assert.ok(tools[role.tool]!.arguments.method!.enum!.includes(method), method);
  for (const name of denied) assert.ok(tools[name] && !new RegExp(github.readToolPattern).test(name), name);
});

test('nothing in the forge approves, blocks, closes or retargets a pull request', () => {
  const { spec } = github;
  assert.deepEqual(callsOf(spec)['submit_review.steps.submit']!.args.event, { oneOf: ['COMMENT'] });
  assert.ok(!('event' in callsOf(spec)['submit_review.steps.open']!.args));
  assert.ok(!('merge_method' in spec.operations.merge!.args));
});

const input = (pullRequest?: { number: number; body: string }): ForgeCallInput => ({
  attrs: { commit: SHA, to: '4788586617' },
  fields: { summary: 'Title', description: 'New text.', comment: 'Fixed.' },
  ctx: { repository: REPO, base: 'main', branch: 'factory/demo-101', station: 'implement', draft: false, ...(pullRequest ? { pullRequest } : {}) },
  review: 'Summary.',
  findings: [{ path: 'a.ts', line: 4, text: 'One.' }, { path: 'b.ts', line: 9, startLine: 7, side: 'old', text: 'Two.' }, { text: 'No place.' }],
});

test('the calls: a new pull request, a body where only the station block changes, and a merge at the commit', () => {
  const open = github.buildCall('open_pull_request', input());
  assert.deepEqual(open.args, {
    owner: 'example-org', repo: 'app', title: 'Title', head: 'factory/demo-101', base: 'main', draft: false,
    body: `<!-- workcell:implement:begin -->\nNew text.\n\nCommit: ${SHA}\n<!-- workcell:implement:end -->`,
  });
  const body = 'By a person.\r\n\r\n<!-- workcell:implement:begin -->\nOld.\n<!-- workcell:implement:end -->\n\nAfter.';
  const update = github.buildCall('update_pull_request', input({ number: 57, body })).args;
  assert.equal(update.body, body.replace('Old.', () => `New text.\n\nCommit: ${SHA}`));
  assert.equal(update.pullNumber, 57);
  assert.deepEqual(github.buildCall('merge', input({ number: 57, body })).args, { owner: 'example-org', repo: 'app', pullNumber: 57, expectedHeadSha: SHA });
  assert.equal(github.buildCall('reply_review_comment', input({ number: 57, body })).args.commentId, 4788586617);
  for (const op of ['update_pull_request', 'reply_review_comment', 'merge'] as const) assert.throws(() => github.buildCall(op, input()), NoPullRequest, op);
});

test('a review goes by steps, or in one call when the tool takes everything', () => {
  const calls = github.buildReview(input({ number: 57, body: '' }));
  assert.deepEqual(calls.map((c) => c.step), ['open', 'comment', 'comment', 'submit']);
  const { path, line, startLine, side, startSide } = calls[2]!.args;
  assert.deepEqual({ path, line, startLine, side, startSide }, { path: 'b.ts', line: 9, startLine: 7, side: 'LEFT', startSide: 'LEFT' });
  assert.ok(!('startLine' in calls[1]!.args) && !('startSide' in calls[1]!.args));
  assert.equal(calls[3]!.args.event, 'COMMENT');
  const [single, ...rest] = acme().buildReview(input({ number: 57, body: '' }));
  assert.equal(rest.length, 0);
  assert.deepEqual(single!.args.notes, [{ file: 'a.ts', last: 4, side: 'after', text: 'One.' }, { file: 'b.ts', last: 9, first: 7, side: 'before', text: 'Two.' }]);
});

test('the rules of a forge refuse what is not of the item, an empty value included', () => {
  const base: ForgeArgContext = { branch: 'factory/demo-101', base: 'main', pullNumber: 57, commit: SHA, finding: { path: 'a.ts', line: 4, startLine: 2 }, reviewComments: ['9'], findings: [{ path: 'a.ts', line: 4 }], block: { body: 'P', station: 'implement', text: 'T' } };
  const check = (rule: ArgRule, value: unknown, forge: ForgeArgContext | undefined = base): string => checkArgs({ project: '', repository: REPO, approved: '', msg: (key) => key, ...(forge ? { forge } : {}) }, { x: value }, { x: rule });
  const cases: [ArgRule, unknown[], unknown[]][] = [
    ['itemBranch', ['factory/demo-101'], ['main', 'factory/demo-1010', '', null]],
    ['baseBranch', ['main'], ['develop', '']],
    ['pullNumber', [57, '57'], [58, '', null]],
    ['commit', [SHA], [SHA.slice(0, 12), SHA.toUpperCase(), 'main', '', null]],
    ['diffPath', ['a.ts'], ['b.ts', '']],
    ['reviewComment', [9], [8, '']],
    ['block', [withBlock('P', 'implement', 'T'), withBlock('P', 'implement', 'T').replace(/\n/g, '\r\n')], ['T', withBlock('P2', 'implement', 'T'), withBlock('P', 'implement', 'T2'), withBlock('P', 'review', 'T')]],
    [{ list: { path: 'diffPath' } }, [[{ path: 'a.ts' }]], [[], [{ path: 'b.ts' }], [{ path: 'a.ts' }, { path: 'a.ts' }], [{ path: 'a.ts', other: 1 }], '']],
  ];
  for (const [rule, good, bad] of cases) {
    for (const value of good) assert.equal(check(rule, value), '', `${JSON.stringify(rule)} ${String(value)}`);
    for (const value of bad) assert.notEqual(check(rule, value), '', `${JSON.stringify(rule)} ${JSON.stringify(value)}`);
    assert.notEqual(checkArgs({ project: '', repository: REPO, approved: '', msg: (key) => key }, { x: good[0] }, { x: rule }), '', 'with no item, nothing passes');
  }
});

test('a call to a forge that leaves out what ties it to the item is refused', () => {
  const forge: ForgeArgContext = {
    branch: 'factory/demo-101', base: 'main', pullNumber: 57, commit: SHA, reviewComments: ['4788586617'],
    block: { body: '', station: 'implement', text: `New text.\n\nCommit: ${SHA}` },
  };
  const body = { number: 57, body: '' };
  const check = (args: Loose, rules: Record<string, ArgRule>, more: Partial<ForgeArgContext> = {}): string =>
    checkArgs({ project: '', repository: REPO, approved: 'Title New text. Fixed. Summary. One. Two.', forge: { ...forge, ...more }, msg: (key, params) => `${key} ${String(params?.name)}` }, args, rules);
  const refusedWithout = (args: Loose, rules: Record<string, ArgRule>, names: string[], more: Partial<ForgeArgContext> = {}): void => {
    assert.equal(check(args, rules, more), '', 'the whole call passes');
    for (const name of names) assert.equal(check(Object.fromEntries(Object.entries(args).filter(([n]) => n !== name)), rules, more), `hooks.arg.missing ${name}`);
  };
  const ops: [Parameters<typeof github.buildCall>[0], string[]][] = [
    ['open_pull_request', ['owner', 'repo', 'head', 'base', 'body']],
    ['update_pull_request', ['owner', 'repo', 'pullNumber', 'body']],
    ['reply_review_comment', ['owner', 'repo', 'pullNumber', 'commentId']],
    ['merge', ['owner', 'repo', 'pullNumber', 'expectedHeadSha']],
  ];
  for (const [op, names] of ops) refusedWithout(github.buildCall(op, input(op === 'open_pull_request' ? undefined : body)).args, github.writeTools(op).call!.args, names);
  assert.match(check(undefined, github.writeTools('merge').call!.args), /hooks\.arg\.missing/, 'a call with no arguments at all');

  const steps = github.writeTools('submit_review');
  const [open, one, range, submit] = github.buildReview(input(body));
  refusedWithout(open!.args, steps.open!.args, ['owner', 'repo', 'pullNumber', 'commitID']);
  refusedWithout(one!.args, steps.comment!.args, ['pullNumber', 'path', 'line'], { finding: { path: 'a.ts', line: 4 } });
  refusedWithout(range!.args, steps.comment!.args, ['pullNumber', 'path', 'line', 'startLine'], { finding: { path: 'b.ts', line: 9, startLine: 7 } });
  refusedWithout(submit!.args, steps.submit!.args, ['pullNumber', 'event']);

  const other = acme();
  const findings = [{ path: 'a.ts', line: 4 }, { path: 'b.ts', line: 9, startLine: 7 }];
  const [single] = other.buildReview(input(body));
  const rules = other.writeTools('submit_review').call!.args;
  refusedWithout(single!.args, rules, ['project_owner', 'change', 'commit', 'verdict', 'notes'], { findings });
  const notes = structuredClone(single!.args.notes) as Loose[];
  delete notes[1]!.first;
  assert.equal(check({ ...single!.args, notes }, rules, { findings }), 'hooks.arg.missing notes[1].first');
});

test('the blocks of a body: a broken one is refused, and the text of a batch cannot make one', () => {
  const [b, e] = ['<!-- workcell:implement:begin -->', '<!-- workcell:implement:end -->'];
  for (const body of [b, e, `${b}${b}${e}`, `${b}x${e}${b}y${e}`, `${b}<!-- workcell:review:begin -->${e}<!-- workcell:review:end -->`]) assert.throws(() => blocksOf(body), BrokenBlock, body);
  assert.equal(withBlock(`A ${b}x${e} $& B`, 'implement', '$1'), `A ${b}\n$1\n${e} $& B`);
  const code = github.renderHtml([{ kind: 'p', children: [{ kind: 'code', text: e }] }]);
  assert.ok('notCovered' in code, 'a code span keeps the marker as it is');
});

test('the address of a remote: only the whole address of this forge gives a repository', () => {
  for (const address of EXAMPLES.remotes as string[]) assert.equal(github.repositoryOf(address), REPO, address);
  for (const address of [`https://${['user', 'token'].join(':')}@github.com/example-org/app`, 'https://github.com.evil.example/example-org/app', 'https://evil.example/https://github.com/example-org/app', 'https://github.com/example-org', '/tmp/app.git']) assert.equal(github.repositoryOf(address), undefined, address);
  // A pattern written without anchors is still compared with the whole address.
  assert.equal(acme().repositoryOf('https://evil.example/?https://forge.acme.example/example-org/app'), undefined);
});

const get = (role: string) => structuredClone(EXAMPLES[role]) as { input: Loose; response: Loose };

test('each read is of one role, and only about the repository of the target', () => {
  for (const role of READ_ROLES) assert.equal(roleOfCall(github.spec, 'pull_request_read', get(role).input, REPO), role);
  assert.equal(roleOfCall(github.spec, 'pull_request_read', { ...get('checks').input, method: 'get_files' }, REPO), undefined);
  assert.equal(roleOfCall(github.spec, 'pull_request_read', { ...get('checks').input, repo: 'other' }, REPO), undefined);
  assert.equal(roleOfCall(github.spec, 'pull_request_read', { method: 'get' }, REPO), undefined);
});

test('a pull request read: merged, with no body, and one that comes from a fork', () => {
  const { input: call, response } = get('pullRequest');
  const read = (change: Loose) => readPullRequest(github.spec, call, { ...response, ...change }, REPO);
  assert.equal(read({})!.draft, true);
  assert.equal(read({ state: 'closed', merged: true })!.state, 'merged');
  assert.equal(read({ state: 'closed' })!.state, 'closed');
  assert.equal(read({ body: undefined })!.body, '');
  assert.equal(read({ state: 'unheard' }), undefined);
  assert.equal(read({ head: { ...response.head, repo: { full_name: 'someone/app' } } }), undefined);
});

test('the checks pass only with every list whole and all of it passing', () => {
  const checks = (runs: Loose[], total = runs.length) => readChecks(github.spec, 'checks', get('checks').input, { total_count: total, check_runs: runs })!;
  const ok = { name: 'a', conclusion: 'success' };
  const none = readChecks(github.spec, 'statuses', get('statuses').input, { sha: SHA, total_count: 0, statuses: [] })!;
  assert.equal(checksState([checks([ok]), none]), 'passing');
  assert.equal(checksState([checks([ok]), undefined]), 'pending', 'the statuses were not read');
  assert.equal(checksState([checks([]), none]), 'pending', 'no check is never passing');
  assert.equal(checksState([checks([ok, { name: 'b' }]), none]), 'pending');
  assert.equal(checksState([checks([ok], 101), none]), 'pending', 'one page');
  assert.equal(checksState([checks([ok, { name: 'b', conclusion: 'failure' }], 101), none]), 'failing');
  for (const conclusion of ['cancelled', 'timed_out', 'action_required', 'something_new']) assert.equal(checksState([checks([{ name: 'a', conclusion }]), none]), 'failing', conclusion);
  assert.equal(readChecks(github.spec, 'checks', {}, { message: 'error' }), undefined);
  assert.equal(readChecks(github.spec, 'checks', {}, { check_runs: [ok] })!.complete, false, 'no total in the answer');
  const partial = readChecks(github.spec, 'statuses', {}, get('statuses').response)!;
  assert.equal(partial.sha, SHA);
});

test('the reviews are whole only on a first page of the largest size that is not full', () => {
  const { input: call, response } = get('reviews');
  const whole = (args: Loose, list: Loose = response) => readReviews(github.spec, args, list)!.complete;
  assert.deepEqual(readReviews(github.spec, call, response)!.items.map((r) => r.pending), [false, true]);
  assert.equal(whole(call), true);
  assert.equal(whole({ ...call, page: 1 }), true);
  assert.equal(whole({ ...call, page: 2 }, []), false);
  assert.equal(whole({ ...call, perPage: 30 }), false);
  assert.equal(whole({ ...call, perPage: undefined }), false);
  assert.equal(whole(call, Array(100).fill(response[0])), false);
  assert.equal(whole(call, [{ state: 'PENDING' }]), false, 'one with no number');
});

test('the threads give the number of each comment, from its address', () => {
  const { input: call, response } = get('threads');
  const { items, complete } = readThreads(github.spec, call, response)!;
  assert.deepEqual(items[0], { comment: '4788586617', url: 'https://github.com/example-org/app/pull/57#discussion_r4788586617', path: 'src/login.ts', line: 42, author: 'octocat', resolved: true, body: 'Check the length after the trim.' });
  assert.equal(complete, true);
  assert.equal(readThreads(github.spec, get('threads.partial').input, get('threads.partial').response)!.items[0]!.line, 40);
});

test('the key of a new pull request comes from the address in the answer', () => {
  assert.equal(github.createdKey('{"id":"3021","url":"https://github.com/example-org/app/pull/57"}', REPO), 'example-org/app#57');
  assert.equal(github.createdKey('{"message":"error"}', REPO), undefined);
});

test('the address of the server needs the features, and they go in the header too', () => {
  const features = 'https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular';
  assert.match(github.mcpUrlProblem(new URL(features))!, /mcp_apps_disable_form_deferral/);
  assert.match(github.mcpUrlProblem(new URL(`${features},mcp_apps_disable_form_deferral`))!, /tools=add_issue_comment/);
  const url = new URL(`${features},mcp_apps_disable_form_deferral&tools=add_issue_comment`);
  assert.equal(github.mcpUrlProblem(url), undefined);
  assert.deepEqual(github.mcpUrlHeaders(url), { 'X-MCP-Features': 'pull_requests_granular,mcp_apps_disable_form_deferral', 'X-MCP-Tools': 'add_issue_comment' });
});

test('a comment goes only to the conversation of the pull request of the item, with no reaction', () => {
  const { tool, args } = github.buildCall('pull_request_comment', input({ number: 57, body: '' }));
  assert.deepEqual([tool, args], ['add_issue_comment', { owner: 'example-org', repo: 'app', issue_number: 57, body: 'Fixed.' }]);
  const rules = github.writeTools('pull_request_comment').call!.args;
  assert.deepEqual(Object.keys(rules).filter((arg) => ['reaction', 'comment_id'].includes(arg)), []);
});

test('conformance: each problem the shape of the file cannot tell', () => {
  const problems = (from: string, to: string): string => forgeProblems(acme(from, to), ACME_FORGE_EXAMPLES).join('\n');
  assert.match(problems('from: itemBranch', 'from: free'), /open_pull_request: no argument has the rule itemBranch/);
  assert.match(problems('change: pullNumber, text: block', 'change: free, text: block'), /update_pull_request: no argument has the rule pullNumber/);
  assert.match(problems('is_draft: "{draft}"', 'is_draft: maybe'), /open_pull_request: the hook would refuse the adapter's own call: .*is_draft/);
  assert.match(problems('summary: "{review}"', 'summary: "{field:comment}"'), /the review does not have one submission/);
  assert.match(problems('project_owner: repoOwner, project_name: repoName, change: pullNumber, text: block', 'project_owner: free, project_name: free, change: pullNumber, text: block'), /update_pull_request: the hook would accept the call with another repository/);
  assert.match(problems("  - 'git@forge\\.acme\\.example:(.+?)(?:\\.git)?'\n", ''), /remotes does not read git@forge/);
  assert.match(problems('body: [[body]]', 'body: [[description]]'), /pullRequest\.json: the role does not read body/);
  const without = (name: string) => forgeProblems(acme(), Object.fromEntries(Object.entries(ACME_FORGE_EXAMPLES).filter(([n]) => n !== name))).join('\n');
  for (const name of Object.keys(ACME_FORGE_EXAMPLES)) assert.ok(without(name).includes(`examples/${name}.json is missing`), name);
  const whole = forgeProblems(acme(), { ...ACME_FORGE_EXAMPLES, 'checks.partial': ACME_FORGE_EXAMPLES.checks });
  assert.match(whole.join('\n'), /checks\.partial\.json: a page of the answer is taken as the whole/);
});
