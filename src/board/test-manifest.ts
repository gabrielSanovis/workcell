import { mcpToolName } from '../tracker/adapter.js';
import { github } from '../tracker/github.js';
import { jira } from '../tracker/jira.js';
import { MANIFEST_VERSION, type Manifest, type ManifestStation, manifestWriteTool } from './manifest.js';
import { BOARD_FORMAT } from './store.js';

/**
 * Um manifest mínimo de um projeto com o Jira, montado a partir do adaptador, para os testes do board
 * que não dependem da geração (que só chega depois na pilha).
 */

const SERVER = 'mcp-atlassian';
const OPS = ['update_issue', 'create_issue', 'create_subtask', 'link_issues', 'add_comment', 'transition_issue'] as const;
const tool = (name: string) => mcpToolName(SERVER, name);

function station(produces: string, tools: string[]): ManifestStation {
  return { machine: 'maquina', version: '1.0.0', model: 'sonnet', effort: 'medium', produces, tools, inspector: 'factory-inspetor', maxReturns: 2 };
}

export function testManifest(): Manifest {
  const ops = Object.fromEntries(OPS.map((op) => [op, tool(jira.writeTool(op).tool)]));
  const writeTools = Object.fromEntries(OPS.map((op) => [tool(jira.writeTool(op).tool), manifestWriteTool(jira.writeTool(op))]));
  const all = [...new Set(Object.values(ops))];
  return {
    manifestVersion: MANIFEST_VERSION,
    factory: 'exemplo',
    board: { server: 'factory-board', dir: 'exemplo', bundle: '.claude/factory/board.mjs', format: BOARD_FORMAT, maxFormat: BOARD_FORMAT, columns: [{ state: 'refined', name: 'refined' }] },
    targets: {
      jira: {
        type: 'jira',
        displayName: 'Jira',
        mcpServer: SERVER,
        project: 'DEMO',
        source: true,
        readToolPattern: jira.readToolPattern,
        getIssueTool: tool(jira.getIssueTool),
        issueUpdatedField: jira.issueUpdatedField,
        ops,
        writeTools,
        transitionTool: tool(jira.writeTool('transition_issue').tool),
        stampFormat: jira.formatStamp('{stamp}'),
        states: { refined: 'Refinada', ready: 'Pronto para dev' },
        issueTypes: { Story: 'Story', Subtask: 'Subtask' },
        subtaskType: 'Subtask',
      },
    },
    stations: { refinar: station('refined', all), tickets: station('ready', all) },
  };
}

/** The same manifest with GitHub Issues as the only external target (issue #83). */
export function githubTestManifest(): Manifest {
  const server = 'github';
  const ghTool = (name: string) => mcpToolName(server, name);
  const ops = Object.fromEntries(OPS.map((op) => [op, ghTool(github.writeTool(op).tool)]));
  const writeTools = Object.fromEntries(OPS.map((op) => [ghTool(github.writeTool(op).tool), manifestWriteTool(github.writeTool(op))]));
  const all = [...new Set(Object.values(ops))];
  return {
    ...testManifest(),
    targets: {
      github: {
        type: 'github',
        displayName: 'GitHub',
        mcpServer: server,
        project: 'DEMO',
        repository: 'octo-org/app',
        source: true,
        readToolPattern: github.readToolPattern,
        getIssueTool: ghTool(github.getIssueTool),
        issueUpdatedField: github.issueUpdatedField,
        ops,
        writeTools,
        transitionTool: ghTool(github.writeTool('transition_issue').tool),
        stampFormat: github.formatStamp('{stamp}'),
        states: { refined: 'factory:refined', ready: 'factory:ready' },
        issueTypes: { Story: 'Story', Subtask: 'Subtask' },
        subtaskType: 'Subtask',
      },
    },
    stations: { refinar: station('refined', all), tickets: station('ready', all) },
  };
}
