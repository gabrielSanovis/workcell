import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadModel, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { generateSkills } from './skills.js';
import { generateDocs } from './docs.js';

test('docs/agents/issue-tracker.md com projeto, tipos, estados traduzidos, formato e ferramentas', async (t) => {
  const root = await tempDir(t);
  await writeTree(root, projectFixture());
  const [doc] = generateDocs(await loadModel(root));
  assert.equal(doc!.path, 'docs/agents/issue-tracker.md');
  assert.match(doc!.content, /projeto \*\*DEMO\*\*/);
  assert.match(doc!.content, /## Tipos de issue\n\n- Story\n/);
  assert.match(doc!.content, /\| `refined` \| Refinada \|\n\| `ready` \| Pronto para dev \|/);
  assert.match(doc!.content, /wiki markup/);
  assert.match(doc!.content, /`mcp__mcp-atlassian__jira_transition_issue`/);
});

test('com tipos traduzidos: só os roteiros disponíveis, com o nome real, e o tipo da subtarefa', async (t) => {
  const root = await tempDir(t);
  const config = PROJECT_CONFIG.replace('  states:', '  issueTypes:\n    Story: "História"\n    Subtask: "Subtarefa"\n  states:');
  await writeTree(root, projectFixture(config));
  const model = await loadModel(root);
  const [doc] = generateDocs(model);
  assert.match(doc!.content, /## Tipos de issue\n\n- História\n\n/);
  assert.match(doc!.content, /`issue_type: Subtarefa`/);
  const [skill] = generateSkills(model);
  assert.match(skill!.content, /Tipos aceitos: História\./);
  assert.match(skill!.content, /- História: refinar → tickets/);
});

test('roteiro sem tipo traduzido aparece como indisponível', async (t) => {
  const root = await tempDir(t);
  const files = projectFixture(PROJECT_CONFIG.replace('  states:', '  issueTypes:\n    Subtask: "Subtarefa"\n  states:'));
  await writeTree(root, files);
  const [skill] = generateSkills(await loadModel(root));
  assert.match(skill!.content, /- Story \(sem tipo de issue no Jira: indisponível\): refinar → tickets/);
});
