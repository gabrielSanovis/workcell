import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadModel, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { generateManifest } from './manifest.js';

test('manifest.json (versão 2): fábrica, board, destinos com ferramentas e traduções, estações, limites e nomes de variável', async (t) => {
  const root = await tempDir(t);
  const files = projectFixture(
    PROJECT_CONFIG + 'limits:\n  usdPerRun: 5\n  minutesPerRun: 45\n  stations:\n    refinar: { minutesPerRun: 60 }\n  enforce: { env: FACTORY_ENFORCE_LIMITS, default: true }\n',
  );
  files['factory/preset/stations/tickets.md'] = files['factory/preset/stations/tickets.md']!.replace(
    'inspection:',
    'deprecated: { since: 1.2.0, removedIn: 2.0.0, reason: "Sai." }\ninspection:',
  );
  await writeTree(root, files);
  const [file] = generateManifest(await loadModel(root));
  assert.equal(file!.path, '.claude/factory/manifest.json');
  const m = JSON.parse(file!.content);
  assert.equal(m.$generated, 'gerado pelo workcell apply a partir de factory/factory.yaml; não edite');
  assert.equal(m.factory, 'exemplo');
  assert.deepEqual(m.preset, { name: 'preset-exemplo', version: '1.2.0' });
  assert.equal(m.manifestVersion, 2);
  const jira = m.targets.jira;
  assert.deepEqual(Object.keys(m.targets), ['jira']);
  assert.deepEqual(
    [jira.type, jira.displayName, jira.mcpServer, jira.mcpUrl, jira.project, jira.source, jira.readToolPattern, jira.getIssueTool, jira.issueUpdatedField],
    ['jira', 'Jira', 'mcp-atlassian', 'https://example.invalid/mcp', 'DEMO', true, '^jira_(get_|search)', 'mcp__mcp-atlassian__jira_get_issue', 'updated'],
  );
  assert.deepEqual(jira.states, { refined: 'Refinada', ready: 'Pronto para dev' });
  assert.deepEqual(jira.issueTypes, { Story: 'Story', Subtask: 'Subtask' });
  assert.equal(jira.subtaskType, 'Subtask');
  assert.equal(jira.ops.create_subtask, 'mcp__mcp-atlassian__jira_create_issue');
  assert.equal(jira.transitionTool, 'mcp__mcp-atlassian__jira_transition_issue');
  assert.equal(jira.stampFormat, '\n\n----\n_{stamp}_');
  assert.deepEqual(m.stations.refinar, {
    machine: 'entrevista',
    version: '1.0.0',
    model: 'sonnet',
    effort: 'medium',
    produces: 'refined',
    tools: ['mcp__mcp-atlassian__jira_transition_issue', 'mcp__mcp-atlassian__jira_update_issue'],
    inspector: 'factory-inspetor-refinar',
    maxReturns: 2,
  });
  assert.deepEqual(jira.writeTools['mcp__mcp-atlassian__jira_update_issue'], {
    textField: 'fields.description',
    jsonContainer: true,
    args: { issue_key: 'issueKey', fields: { json: { summary: 'content', description: 'content', labels: 'contentList' } } },
  });
  assert.deepEqual(jira.writeTools['mcp__mcp-atlassian__jira_add_comment'], { textField: 'comment', args: { issue_key: 'issueKey', comment: 'content' } });
  assert.deepEqual(m.board, { server: 'factory-board', dir: 'exemplo', bundle: '.claude/factory/board.mjs', format: 1, maxFormat: 2, columns: [{ state: 'refined', name: 'refined' }, { state: 'ready', name: 'ready' }] });
  for (const legacy of ['tracker', 'states', 'writeTools', 'transitionTool', 'stampFormat']) assert.equal(m[legacy], undefined, legacy);
  assert.deepEqual(m.limits, { usdPerRun: 5, minutesPerRun: 45, stations: { refinar: { minutesPerRun: 60 } } });
  assert.deepEqual(m.enforce, { env: 'FACTORY_ENFORCE_LIMITS', default: true });
  assert.equal(m.keyEnv, 'TRACKER_MCP_KEY');
  assert.deepEqual(m.prices, { sonnet: { input: 3, output: 15 } });
  assert.deepEqual(m.deprecated, [{ station: 'tickets', since: '1.2.0', removedIn: '2.0.0', reason: 'Sai.' }]);
});

test('sem limites nem chave: aplicação ligada por padrão e chave nula', async (t) => {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG.replace('access:\n  apimKeyEnv: TRACKER_MCP_KEY\n', '')));
  const m = JSON.parse(generateManifest(await loadModel(root))[0]!.content);
  assert.deepEqual(m.limits, { stations: {} });
  assert.deepEqual(m.enforce, { default: true });
  assert.equal(m.keyEnv, null);
});
