import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Diagnostics } from './diagnostics.js';
import { parseFactoryConfig } from './factory-config.js';
import { looksLikeSecret } from './check.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

/** A chave do servidor MCP por destino, o tipo da schemaVersion e os segredos dentro da URL. */

const V2 = (tracker: string, extra = '') => `schemaVersion: 2
name: exemplo
preset:
  uses: ./factory/preset
trackers:
  jira:
    mcpServer: mcp-atlassian
    project: DEMO
    states: { refined: "Refinada" }
${tracker}${extra}`;

function parse(text: string) {
  const diag = new Diagnostics();
  const config = parseFactoryConfig(text, diag);
  return { config, errors: diag.errors.map((e) => `${e.field}|${e.code}`), messages: diag.errors.map((e) => e.message) };
}

test('keyEnv e keyHeader ficam no destino; sem keyHeader, o cabeçalho é o padrão', () => {
  const { config, errors } = parse(V2('    mcpUrl: https://mcp.example.com/mcp\n    keyEnv: TRACKER_MCP_KEY\n    keyHeader: Authorization\n'));
  assert.deepEqual(errors, []);
  assert.deepEqual([config!.tracker.keyEnv, config!.tracker.keyHeader], ['TRACKER_MCP_KEY', 'Authorization']);
  assert.deepEqual(parse(V2('    keyHeader: X-Chave\n')).errors, ['trackers.jira.keyHeader|key-header-without-key-env']);
  assert.deepEqual(parse(V2('    keyEnv: "o valor da chave"\n')).errors, ['trackers.jira.keyEnv|expected-variable-name']);
});

test('access na schemaVersion 2 aponta o lugar novo; na 1, apimKeyEnv vira a keyEnv do destino', () => {
  const { errors, messages } = parse(V2('', 'access:\n  apimKeyEnv: TRACKER_MCP_KEY\n'));
  assert.deepEqual(errors, ['access|field-moved']);
  assert.match(messages[0]!, /trackers\.<nome>\.keyEnv/);
  const v1 = parse(`schemaVersion: 1
name: exemplo
preset:
  uses: ./factory/preset
tracker:
  type: jira
  mcpServer: mcp-atlassian
  project: DEMO
  states: { refined: "Refinada" }
access:
  apimKeyEnv: TRACKER_MCP_KEY
`);
  assert.deepEqual(v1.errors, []);
  assert.equal(v1.config!.tracker.keyEnv, 'TRACKER_MCP_KEY');
});

test('schemaVersion entre aspas é erro de tipo, não versão desconhecida', () => {
  const quoted = parse(V2('').replace('schemaVersion: 2', 'schemaVersion: "2"'));
  assert.deepEqual(quoted.errors, ['schemaVersion|invalid-type']);
  assert.match(quoted.messages[0]!, /sem aspas.*"2"/);
  assert.deepEqual(parse(V2('').replace('schemaVersion: 2', 'schemaVersion: 9')).errors, ['schemaVersion|unknown-schema']);
});

// Tokens falsos montados aqui, para a varredura de segredos do repositório não os confundir com reais.
const FAKE_GITHUB = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
const FAKE_ATLASSIAN = ['ATATT3xFfGF0', 'aBcDeFgHiJkLmN0123456789'].join('');

test('segredo dentro da URL do MCP é recusado: no parâmetro, no usuário e senha, no caminho', () => {
  for (const url of [
    `https://mcp.example.com/sse?token=${FAKE_GITHUB}`,
    `https://bot:${FAKE_ATLASSIAN}@mcp.example.com/mcp`,
    'https://mcp.example.com/k/AbCdEf0123456789GhIjKl/mcp',
  ]) {
    assert.ok(parse(V2(`    mcpUrl: "${url}"\n`)).errors.some((e) => e.endsWith('|secret')), url);
  }
  assert.deepEqual(parse(V2('    mcpUrl: https://mcp.example.com/jira/mcp?region=sa-east-1\n')).errors, []);
  assert.equal(looksLikeSecret(`header Bearer ${FAKE_GITHUB}`), true);
  assert.equal(looksLikeSecret('task-list e risk-free'), false);
});

test('chave de projeto do destino: só letras, números, _ e hífen (ela entra no instalador)', () => {
  for (const project of ['DEMO$(Write-Host x)', 'DE MO', '"@']) {
    assert.deepEqual(parse(V2('').replace('project: DEMO', `project: '${project.replace(/'/g, "''")}'`)).errors, ['trackers.jira.project|invalid-value'], project);
  }
});
