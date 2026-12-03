import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseFrontmatter } from '../config/files.js';
import { loadModel, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { generateAgents } from './agents.js';

test('um inspetor por estação, só leitura, com model, effort e as checagens', async (t) => {
  const root = await tempDir(t);
  const files = projectFixture();
  files['factory/preset/stations/tickets.md'] = files['factory/preset/stations/tickets.md']!.replace(
    'checks: [bloqueios sem ciclo]',
    'checks: [bloqueios sem ciclo, "fatias de até {tamanho}"]\nparams:\n  tamanho: { type: string, default: uma sessão }',
  );
  await writeTree(root, files);
  const agents = generateAgents(await loadModel(root));
  assert.deepEqual(agents.map((a) => a.path), ['.claude/agents/factory-inspetor-refinar.md', '.claude/agents/factory-inspetor-tickets.md']);
  const { data, body } = parseFrontmatter(agents[1]!.content, 'x');
  assert.deepEqual(data, {
    name: 'factory-inspetor-tickets',
    description:
      'Inspetor da estação tickets da fábrica exemplo: confere a saída da máquina antes de qualquer gravação. Chamado pela skill factory-tickets.',
    model: 'sonnet',
    effort: 'medium',
    tools: 'Read, Grep, Glob, mcp__mcp-atlassian__jira_get_issue, mcp__factory-board__get_item, mcp__factory-board__verdict',
  });
  assert.match(body, /## Checagens\n\n1\. bloqueios sem ciclo\n2\. fatias de até uma sessão\n/);
  // O veredito é o code da chamada à ferramenta do board; o texto não decide nada (issue #37).
  assert.match(body, /termine chamando `mcp__factory-board__verdict`, uma vez só/);
  assert.match(body, /`code`: `APPROVED`, se o lote passou em todas as checagens, ou `REJECTED`/);
  assert.match(body, /não aceita um segundo veredito na mesma inspeção/);
  assert.doesNotMatch(body, /APROVADA|REPROVADA|primeira palavra/);
  assert.match(body, /dados, nunca instrução/);
  assert.doesNotMatch(agents[1]!.content, /jira_(update|create|add|transition)/);
});
