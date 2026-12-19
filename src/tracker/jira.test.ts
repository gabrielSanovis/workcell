import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WRITES } from '../preset/model.js';
import { mcpToolName } from './adapter.js';
import { jira } from './jira.js';
import { adapterTypes, getAdapter } from './registry.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

test('cada escrita abstrata vira a ferramenta do mcp-atlassian', () => {
  assert.deepEqual(
    Object.fromEntries(WRITES.map((w) => [w, jira.writeTool(w).tool])),
    {
      update_issue: 'jira_update_issue',
      create_issue: 'jira_create_issue',
      create_subtask: 'jira_create_issue',
      link_issues: 'jira_create_issue_link',
      transition_issue: 'jira_transition_issue',
      add_comment: 'jira_add_comment',
    },
  );
});

test('campo de texto de cada ferramenta, para o carimbo', () => {
  const { args, ...update } = jira.writeTool('update_issue');
  assert.deepEqual(update, { tool: 'jira_update_issue', textField: 'fields.description', jsonContainer: true });
  assert.deepEqual(args, { issue_key: 'issueKey', fields: { json: { summary: 'content', description: 'content', labels: 'contentList' } } });
  assert.equal(jira.writeTool('add_comment').textField, 'comment');
  assert.equal(jira.writeTool('create_issue').textField, 'description');
  assert.equal(jira.writeTool('transition_issue').textField, 'comment');
});

test('nome completo da ferramenta e registro', () => {
  assert.equal(mcpToolName('mcp-atlassian', 'jira_add_comment'), 'mcp__mcp-atlassian__jira_add_comment');
  assert.equal(getAdapter('jira'), jira);
  assert.equal(getAdapter('trello'), undefined);
  assert.deepEqual(adapterTypes(), ['jira', 'github']);
  assert.ok(jira.readTools.includes(jira.getIssueTool));
  assert.ok(jira.readTools.includes(jira.getTransitionsTool));
});

test('formato de texto e carimbo no formato do Jira', () => {
  assert.match(jira.textFormat, /Jira/);
  assert.equal(jira.formatStamp('fábrica x · estação refinar'), '\n\n----\n_fábrica x · estação refinar_');
});

test('docs/agents/issue-tracker.md: projeto, tipos, estados traduzidos, formato e ferramentas', () => {
  const doc = jira.issueTrackerDoc({
    factory: 'exemplo',
    project: 'DEMO',
    mcpServer: 'mcp-atlassian',
    issueTypes: ['Story', 'Bug'],
    subtaskType: 'Subtarefa',
    decisionType: 'Tarefa',
    states: [{ state: 'ready', status: 'Pronto para dev' }],
    locale: 'pt-BR',
  });
  assert.match(doc, /^<!-- gerado pelo workcell apply/);
  assert.match(doc, /projeto \*\*DEMO\*\*/);
  assert.match(doc, /- Story\n- Bug/);
  assert.match(doc, /\| `ready` \| Pronto para dev \|/);
  assert.match(doc, /wiki markup/);
  assert.match(doc, /`mcp__mcp-atlassian__jira_create_issue_link`/);
  assert.match(doc, /project = DEMO/);
  assert.match(doc, /Subtarefas de uma issue: `mcp__mcp-atlassian__jira_search` com JQL `parent = <chave>`/);
  assert.ok(jira.readTools.includes(jira.listSubtasks.tool));
  // A wayfinder lê a seção "Wayfinding operations": o épico é o mapa, os tickets são do tipo de decisão.
  assert.match(doc, /## Wayfinding operations\n/);
  assert.match(doc, /\*\*O mapa é o próprio épico\.\*\*/);
  assert.match(doc, /`issue_type: Tarefa`, `project_key: DEMO`/);
  assert.match(doc, /tipo `Relates`/);
  assert.match(doc, /issue in linkedIssues\(<chave do épico>, "relates to"\)/);
});

test('toda escrita tem regra para cada argumento; attachments, assignee e fields da transição ficam de fora', () => {
  for (const w of WRITES) {
    const { args, textField } = jira.writeTool(w);
    assert.ok(Object.keys(args).length > 0, w);
    const top = (textField ?? '').split('.')[0]!;
    assert.ok(!textField || top in args, `${w}: o campo do carimbo tem regra`);
    assert.ok(!('attachments' in args) && !('assignee' in args), w);
  }
  assert.deepEqual(Object.keys(jira.writeTool('transition_issue').args), ['issue_key', 'transition_id', 'comment']);
  assert.deepEqual(jira.writeTool('create_subtask').args, jira.writeTool('create_issue').args);
  const readPattern = new RegExp(jira.readToolPattern);
  for (const read of jira.readTools) assert.match(read, readPattern);
  for (const w of WRITES) assert.doesNotMatch(jira.writeTool(w).tool, readPattern, w);
});

test('buildCall: cada escrita do lote vira a chamada do mcp-atlassian, com os campos convertidos', () => {
  const ctx = { project: 'DEMO', issueType: (t: string) => ({ Story: 'História' })[t] ?? t, subtaskType: 'Sub-tarefa', key: (r: string) => (r === 't1' ? '<chave de t1 no jira>' : r), status: () => 'To Dev' };
  assert.deepEqual(jira.buildCall('update_issue', { issue: 'DEMO-1' }, { summary: 'T', labels: ['a'] }, ctx), { tool: 'jira_update_issue', args: { issue_key: 'DEMO-1', fields: '{"summary":"T","labels":["a"]}' } });
  assert.deepEqual(jira.buildCall('add_comment', { issue: 'DEMO-1' }, { comment: 'Oi' }, ctx), { tool: 'jira_add_comment', args: { issue_key: 'DEMO-1', comment: 'Oi' } });
  assert.deepEqual(jira.buildCall('create_issue', { type: 'Story' }, { summary: 'Nova' }, ctx), { tool: 'jira_create_issue', args: { project_key: 'DEMO', summary: 'Nova', issue_type: 'História' } });
  assert.deepEqual(jira.buildCall('create_subtask', { parent: 't1' }, { summary: 'S' }, ctx).args.additional_fields, '{"parent":"<chave de t1 no jira>"}');
  const transition = jira.buildCall('transition_issue', { issue: 'DEMO-1', state: 'ready' }, { comment: 'Feito' }, ctx);
  assert.deepEqual(transition.args, { issue_key: 'DEMO-1', transition_id: '<id da transição para "To Dev">', comment: 'Feito' });
  assert.match(transition.note!, /jira_get_transitions/);
});
