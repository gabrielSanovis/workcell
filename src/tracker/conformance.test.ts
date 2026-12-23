import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseYamlText } from '../config/files.js';
import { setLocale } from '../i18n/index.js';
import { ACME_ADAPTER, acmeFiles } from '../testing/acme.js';
import { builtinAdapters } from './builtin.js';
import { conformanceProblems } from './conformance.js';
import { declarativeAdapter } from './declarative/adapter.js';
import { AdapterError, parseAdapter, runtimeAdapter } from './declarative/spec.js';

setLocale('en');

const DOC = { en: acmeFiles()['adapters/acme/doc.en.md']! };
const acme = (from = '', to = '', docs: Record<string, string> = DOC) => {
  assert.ok(ACME_ADAPTER.includes(from), from);
  return declarativeAdapter(parseAdapter(parseYamlText(ACME_ADAPTER.replace(from, () => to), 'adapter.yaml'), docs, 'preset'));
};

for (const [type, adapter] of Object.entries(builtinAdapters())) {
  test(`conformance: the built-in ${type} adapter`, () => assert.deepEqual(conformanceProblems(adapter), []));
}

test('conformance: the preset adapter of the tests, whole and read back from its run-time copy', () => {
  assert.deepEqual(conformanceProblems(acme()), []);
  const spec = parseAdapter(parseYamlText(ACME_ADAPTER, 'adapter.yaml'), DOC, 'preset');
  const copy = parseAdapter(JSON.parse(JSON.stringify(runtimeAdapter(spec))), undefined, 'preset');
  assert.deepEqual({ ...copy, doc: spec.doc }, spec);
});

test('conformance: each problem the shape of the file cannot tell', () => {
  const cases: [string, ReturnType<typeof acme>, RegExp][] = [
    ['a rule the call never meets', acme('{ card: issueKey, stage: free }', '{ card: projectKey, stage: free }'), /transition_issue: the hook would refuse the adapter's own call: .*card/],
    ['an approved field left out', acme("parent: '{key:parent}', kind: '{subtaskType}', title: '{field:summary}', body: '{field:description}'", "parent: '{key:parent}', kind: '{subtaskType}', title: '{field:summary}'"), /create_subtask: the call leaves out description/],
    ['an issue left out', acme("{ blocker: '{key:from}', blocked: '{key:to}' }", "{ blocker: '{key:from}' }"), /link_issues: the call leaves out to/],
    ['the status left out', acme("stage: '{status:state}'", "stage: '{attr:state}'"), /transition_issue: the call leaves out state/],
    ['a stamp in an argument the tool does not have', acme('textField: body', 'textField: text'), /update_issue: the stamp goes in text/],
    ['a stamp in a container that gets plain text', acme('    textField: body\n    args: { card: issueKey, title', '    textField: body.x\n    jsonContainer: true\n    args: { card: issueKey, title'), /update_issue: the stamp goes in body\.x/],
    ['an operation that refuses everything', acme('notIn: [Blocks]', 'notIn: [Clones]'), /link_issues: every sample write is refused/],
    ['a key the hook would not take', acme("keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$'", "keyPattern: '^#\\d+$'"), /keyPattern does not take a key like DEMO-101/],
    ['a stamp format with no stamp', acme('[{stamp}]', '[stamped]'), /text\.stamp has no \{stamp\}/],
    ['a document with no project', acme('', '', { en: DOC.en.replace('{project}', '') }), /doc\.en\.md does not show DEMO/],
  ];
  for (const [name, adapter, problem] of cases) assert.match(conformanceProblems(adapter).join('\n'), problem, name);
});

test('the engine writes the read pattern of a preset adapter: exactly its reads, escaped', () => {
  const re = new RegExp(acme('acme_find_cards]', 'acme.find-cards]').readToolPattern, 'i');
  for (const tool of ['acme_get_card', 'acme.find-cards', 'acme_list_stages']) assert.ok(re.test(tool), tool);
  for (const tool of ['acmeXfind-cards', 'acme_get_card2', 'acme_edit_card']) assert.ok(!re.test(tool), tool);
});

test('a built-in adapter keeps its own pattern, which must take its reads and no operation', () => {
  const refused = (pattern: string, code: string) =>
    assert.throws(
      () => parseAdapter(parseYamlText(ACME_ADAPTER.replace('reads:\n', `reads:\n  pattern: '${pattern}'\n`), 'adapter.yaml'), DOC),
      (e: unknown) => e instanceof AdapterError && e.code === code,
      code,
    );
  refused('^acme_get', 'read-tool-outside-pattern');
  refused('^acme_', 'read-pattern-matches-operation');
});
