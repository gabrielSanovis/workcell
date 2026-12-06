import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { lineHashes, type Item } from '../../board/items.js';
import { boardDir } from '../../board/store.js';
import { runApply } from '../../commands/run.js';
import { fakeGit, PROJECT_CONFIG_V3 as PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../../testing/fixtures.js';
import { pathWithoutNode, powershellSkip, runHook } from '../../testing/powershell.js';

/**
 * Os hooks com o board (spec 005, US2): a conversão do lote na aprovação do inspetor, a decisão de
 * record_batch, a conferência pelo texto convertido e o registro do resultado de cada ferramenta.
 * Rodam o PowerShell e o bundle do board de verdade.
 */

const skip = powershellSkip();
const PRE = '.claude/factory/hooks/pre-tool-use.ps1';
const POST = '.claude/factory/hooks/post-tool-use.ps1';
const SESSION = 'sessao-board';
const RECORD = 'mcp__factory-board__record_batch';
const UPDATE = 'mcp__mcp-atlassian__jira_update_issue';
const GET = 'mcp__mcp-atlassian__jira_get_issue';

type Out = { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string; updatedInput?: Record<string, unknown> } };

const LOTE = `<write op="update_issue" issue="DEMO-1">
  <field name="description"><h2>Problema</h2><p>Texto com <strong>ênfase</strong>.</p></field>
</write>
<write op="transition_issue" issue="DEMO-1" state="refined" />`;
const CONVERTED = '## Problema\n\nTexto com **ênfase**.';

async function project(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  const data = await tempDir(t);
  return { root, env: { LOCALAPPDATA: data, XDG_DATA_HOME: data } };
}

type P = Awaited<ReturnType<typeof project>>;
const pre = (p: P, tool_name: string, tool_input: unknown, env: Record<string, string> = {}) =>
  runHook(p.root, PRE, { session_id: SESSION, hook_event_name: 'PreToolUse', cwd: p.root, tool_name, tool_input }, { ...p.env, ...env });
const decision = (run: ReturnType<typeof pre>) => (run.json as Out).hookSpecificOutput;
const post = (p: P, payload: Record<string, unknown>, env: Record<string, string> = {}) =>
  runHook(p.root, POST, { session_id: SESSION, hook_event_name: 'PostToolUse', cwd: p.root, ...payload }, { ...p.env, ...env });
let agents = 0;
/** O inspetor dá APPROVED pela ferramenta do board, de dentro do subagente; o Agent volta com o lote. */
const approve = (p: P, lote = LOTE, env: Record<string, string> = {}) => {
  const agent_id = `inspetor-${++agents}`;
  post(p, { tool_name: 'mcp__factory-board__verdict', tool_input: { code: 'APPROVED', reasons: [] }, agent_id, agent_type: 'factory-inspector-refinar' }, env);
  return post(p, { tool_name: 'Agent', tool_input: { subagent_type: 'factory-inspector-refinar', prompt: `Issue DEMO-1.\n<<<LOTE\n${lote}\nLOTE>>>` }, tool_response: { status: 'completed', agentId: agent_id, content: [{ type: 'text', text: 'APPROVED' }] } }, env);
};
const state = async (p: P) => JSON.parse(await readFile(join(p.root, '.claude/factory/state', `${SESSION}.json`), 'utf8'));
const boardItem = async (p: P, id: string) => JSON.parse(await readFile(join(boardDir('exemplo', p.env), 'items', `${id}.json`), 'utf8')) as Item;
/** A linha de aval que a tela monta: os hashes do texto e a identidade de cada escrita aberta do item. */
async function approveLine(p: P, id: string): Promise<string> {
  const open = (await boardItem(p, id)).writes.flatMap((w) => {
    const tw = w.targets.jira;
    return tw && (tw.status === 'to-push' || tw.status === 'pending') ? [tw] : [];
  });
  return `Aprovo subir ${id} para jira (sha256 ${open.flatMap(lineHashes).join(',')})`;
}
/** O board respondeu ao record_batch; o PostToolUse só marca o lote como gravado se ele gravou. */
const recorded = (p: P, text = 'Lote gravado no board (1 item).') =>
  post(p, { tool_name: RECORD, tool_input: { station: 'refinar', issue: 'DEMO-1', lote: LOTE }, tool_response: [{ type: 'text', text }] });

test('aprovação do inspetor guarda o lote e o texto convertido de cada destino, pelo bundle do board', { skip }, async (t) => {
  const p = await project(t);
  pre(p, 'Skill', { skill: 'factory-refinar' });
  assert.equal(approve(p).status, 0);
  const s = await state(p);
  assert.equal(s.inspection.verdict, 'APPROVED');
  assert.equal(s.inspection.lote, LOTE);
  assert.equal(s.inspection.recorded, false);
  assert.equal(s.inspection.rendered.jira, '## Problema Texto com **ênfase**.');
});

test('lote com marcação recusada ou sem Node: nada é liberado, nem o board', { skip }, async (t) => {
  const p = await project(t);
  pre(p, 'Skill', { skill: 'factory-refinar' });
  approve(p, '<write op="add_comment" issue="DEMO-1"><field name="comment"><div>x</div></field></write>');
  assert.match((await state(p)).inspection.renderError, /^markup-rejected: .*div/);
  const denied = decision(pre(p, RECORD, { station: 'refinar', issue: 'DEMO-1', lote: 'x' }));
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /A fábrica não aceitou o lote aprovado \(markup-rejected/);
  const system = pathWithoutNode();
  approve(p, LOTE, { PATH: system, Path: system });
  assert.match((await state(p)).inspection.renderError, /^node-missing/);
  assert.match(decision(pre(p, UPDATE, { issue_key: 'DEMO-1', fields: '{}' })).permissionDecisionReason, /O Node não está instalado neste computador/);
});

test('record_batch: só com estação ativa, inspeção APPROVED e o mesmo lote; aí passa sem pergunta', { skip }, async (t) => {
  const p = await project(t);
  assert.match(decision(pre(p, RECORD, { station: 'refinar', issue: 'DEMO-1', lote: LOTE })).permissionDecisionReason, /Nenhuma estação da fábrica está ativa/);
  pre(p, 'Skill', { skill: 'factory-refinar' });
  assert.match(decision(pre(p, RECORD, { station: 'refinar', issue: 'DEMO-1', lote: LOTE })).permissionDecisionReason, /ainda não passou pela inspeção/);
  approve(p);
  const other = decision(pre(p, RECORD, { station: 'refinar', issue: 'DEMO-1', lote: `<<<LOTE\n${LOTE.replace('ênfase', 'outra')}\nLOTE>>>` }));
  assert.match(other.permissionDecisionReason, /não é o que o inspetor factory-inspector-refinar aprovou/);
  assert.match(decision(pre(p, RECORD, { station: 'tickets', issue: 'DEMO-1', lote: LOTE })).permissionDecisionReason, /A estação ativa é refinar/);
  assert.equal((await state(p)).inspection.recorded, false);
  const ok = decision(pre(p, RECORD, { station: 'refinar', issue: 'DEMO-1', lote: `<<<LOTE\n${LOTE.replace(/\n/g, '\n  ')}\nLOTE>>>` }));
  assert.equal(ok.permissionDecision, 'allow');
  assert.equal((await state(p)).inspection.recorded, false, 'o lote só conta como gravado depois da resposta do board');
  recorded(p, 'o board recusou o lote: ocupado');
  assert.equal((await state(p)).inspection.recorded, false);
  recorded(p);
  assert.equal((await state(p)).inspection.recorded, true);
});

test('escrita no destino: só depois do board, e com o texto convertido; o carimbo diz que o aval foi na conversa', { skip }, async (t) => {
  const p = await project(t);
  pre(p, 'Skill', { skill: 'factory-refinar' });
  approve(p);
  const input = (description: string) => ({ issue_key: 'DEMO-1', fields: JSON.stringify({ description }) });
  assert.match(decision(pre(p, UPDATE, input(CONVERTED))).permissionDecisionReason, /Grave primeiro o lote aprovado no board, com mcp__factory-board__record_batch/);
  pre(p, RECORD, { station: 'refinar', issue: 'DEMO-1', lote: LOTE });
  recorded(p);
  const raw = decision(pre(p, UPDATE, input('<h2>Problema</h2><p>Texto com <strong>ênfase</strong>.</p>')));
  assert.equal(raw.permissionDecision, 'deny');
  assert.match(raw.permissionDecisionReason, /convertido para este destino/);
  const ok = decision(pre(p, UPDATE, input(CONVERTED)));
  assert.equal(ok.permissionDecision, 'ask');
  assert.match(JSON.parse(ok.updatedInput!.fields as string).description, /aval de Ana \(conversa\)_$/);
});

test('leitura da issue e resultado das escritas vão para o board; falha deixa pendente', { skip }, async (t) => {
  const p = await project(t);
  const issue = { key: 'DEMO-1', summary: 'Cupom', status: { name: 'Analysis' }, issue_type: { name: 'Story' }, updated: '2026-11-27T10:00:00.000+0000', description: 'texto' };
  assert.equal(post(p, { tool_name: GET, tool_input: { issue_key: 'DEMO-1' }, tool_response: [{ type: 'text', text: JSON.stringify(issue) }] }).status, 0);
  const read = await boardItem(p, 'jira-DEMO-1');
  assert.deepEqual([read.source?.summary, read.source?.status, read.source?.type, read.source?.updated], ['Cupom', 'Analysis', 'Story', issue.updated]);
  pre(p, 'Skill', { skill: 'factory-refinar' });
  approve(p);
  // O board grava o lote (o servidor faria isso no record_batch); aqui pelo próprio bundle, em processo.
  const { recordBatch } = await import('../../board/batch.js');
  const { readBoardConfig } = await import('../../board/config.js');
  const { BoardStore } = await import('../../board/store.js');
  const store = await BoardStore.open(boardDir('exemplo', p.env), 'exemplo');
  const batch = await recordBatch(store, (await readBoardConfig(p.root)).manifest, { station: 'refinar', issue: 'DEMO-1', lote: LOTE, at: '2026-11-27T11:00:00.000Z' });
  assert.equal(batch.calls.length, 2);
  const update = batch.calls[0]!;
  assert.equal(post(p, { tool_name: update.tool, tool_input: update.args, tool_response: [{ type: 'text', text: '{"message":"ok"}' }] }).status, 0);
  const transition = batch.calls[1]!;
  const failed = { tool_name: transition.tool, tool_input: { ...transition.args, transition_id: '31' }, error: 'Jira indisponível (502)' };
  assert.equal(post(p, { ...failed, hook_event_name: 'PostToolUseFailure' }).status, 0);
  const after = await boardItem(p, 'jira-DEMO-1');
  assert.equal(after.state, 'refined');
  assert.equal(after.writes[0]!.targets.jira!.status, 'pushed');
  assert.deepEqual([after.writes[1]!.targets.jira!.status, after.writes[1]!.targets.jira!.reason], ['pending', 'Jira indisponível (502)']);
});

async function pending(p: P, lote: string, station = 'refinar') {
  const { recordBatch } = await import('../../board/batch.js');
  const { readBoardConfig } = await import('../../board/config.js');
  const { BoardStore } = await import('../../board/store.js');
  const store = await BoardStore.open(boardDir('exemplo', p.env), 'exemplo');
  return recordBatch(store, (await readBoardConfig(p.root)).manifest, { station, issue: 'DEMO-1', lote, at: '2026-11-27T11:00:00.000Z' });
}

const prompt = (p: P, text: string, env: Record<string, string> = {}) =>
  runHook(p.root, PRE, { session_id: SESSION, hook_event_name: 'UserPromptSubmit', cwd: p.root, prompt: text }, { ...p.env, ...env });
const context = (run: ReturnType<typeof prompt>) => (run.json as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;

test('linhas da pessoa: o hook grava pelo board e devolve o resultado de cada uma; sem linha ou sem Node, nada', { skip }, async (t) => {
  const p = await project(t);
  await pending(p, '<write op="update_issue" issue="DEMO-1"><field name="description"><p>Ação no caixa.</p></field></write>');
  const line = await approveLine(p, 'jira-DEMO-1');
  const ok = prompt(p, `Olá.\n${line}\nRetiro o aval de jira-DEMO-9 para jira`);
  assert.equal(ok.status, 0, ok.stderr);
  const text = context(ok);
  assert.match(text, /não as repita nem chame ferramenta para elas/);
  assert.match(text, /- gravada \(Aprovo subir jira-DEMO-1 para jira \(sha256 [0-9a-f]{64}(,[0-9a-f]{64})*\)\): aval gravado/);
  assert.match(text, /- recusada \(Retiro o aval de jira-DEMO-9 para jira\): o board não tem o item jira-DEMO-9/);
  assert.equal((await boardItem(p, 'jira-DEMO-1')).writes[0]!.targets.jira!.approval?.by, 'Ana');
  assert.equal(prompt(p, 'Me mostre o board').stdout, '');
  const system = pathWithoutNode();
  assert.match(context(prompt(p, line, { PATH: system, Path: system })), /nenhuma linha foi gravada: node-missing/);
});

test('subir do board fora da estação: com aval do board passa sem pergunta; sem aval pergunta; sem item, recusa', { skip }, async (t) => {
  const p = await project(t);
  const batch = await pending(p, '<write op="update_issue" issue="DEMO-1"><field name="description"><p>Ação no caixa, com <strong>ênfase</strong>.</p></field></write>');
  const call = batch.calls[0]!;
  const asked = decision(pre(p, call.tool, call.args));
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /subir jira-DEMO-1 do board/);
  assert.match(JSON.parse(asked.updatedInput!.fields as string).description, /estação refinar · máquina entrevista@1\.0\.0 · sonnet medium · aval de Ana \(conversa\)_$/);
  prompt(p, await approveLine(p, 'jira-DEMO-1'));
  // O aval vale só para a issue da escrita: o mesmo texto em outra issue não acha escrita no board.
  const elsewhere = decision(pre(p, call.tool, { ...call.args, issue_key: 'DEMO-999' }));
  assert.equal(elsewhere.permissionDecision, 'deny');
  assert.match(elsewhere.permissionDecisionReason, /Nenhuma estação da fábrica está ativa/);
  const allowed = decision(pre(p, call.tool, call.args));
  assert.equal(allowed.permissionDecision, 'allow');
  assert.match(JSON.parse(allowed.updatedInput!.fields as string).description, /aval de Ana \(board\)_$/);
  // O hook gastou o aval antes de liberar: sem o PostToolUse (falhou ou não veio), a próxima pergunta.
  assert.equal((await boardItem(p, 'jira-DEMO-1')).writes[0]!.targets.jira!.approval?.used, true);
  const again = decision(pre(p, call.tool, call.args));
  assert.equal(again.permissionDecision, 'ask');
  assert.match(JSON.parse(again.updatedInput!.fields as string).description, /aval de Ana \(conversa\)_$/);
  const changed = decision(pre(p, call.tool, { ...call.args, fields: JSON.stringify({ description: 'Outro texto.' }) }));
  assert.equal(changed.permissionDecision, 'deny');
  assert.match(changed.permissionDecisionReason, /Nenhuma estação da fábrica está ativa/);
  post(p, { tool_name: call.tool, tool_input: call.args, tool_response: 'ok' });
  assert.equal((await boardItem(p, 'jira-DEMO-1')).writes[0]!.targets.jira!.status, 'pushed');
  assert.equal(decision(pre(p, call.tool, call.args)).permissionDecision, 'deny');
});

test('subir do board: chaves de itens do lote conferidas pelo board; transição e outro link não passam sem pergunta', { skip }, async (t) => {
  const p = await project(t);
  const batch = await pending(
    p,
    `<write op="create_subtask" parent="DEMO-1" ref="t1"><field name="summary">Fatia 1</field></write>
<write op="create_subtask" parent="DEMO-1" ref="t2"><field name="summary">Fatia 2</field></write>
<write op="link_issues" type="Blocks" from="t1" to="t2" />
<write op="transition_issue" issue="DEMO-1" state="ready" />`,
    'tickets',
  );
  const [first, second, link, transition] = batch.calls;
  assert.deepEqual([link!.args.inward_issue_key, link!.args.outward_issue_key], ['<chave de t1 no jira>', '<chave de t2 no jira>']);
  post(p, { tool_name: first!.tool, tool_input: first!.args, tool_response: '{"key":"DEMO-11"}' });
  post(p, { tool_name: second!.tool, tool_input: second!.args, tool_response: '{"key":"DEMO-12"}' });
  // A linha sem nenhum hash não aprova mais escrita sem texto: ela precisa da identidade da escrita.
  assert.match(context(prompt(p, `Aprovo subir ${link!.item} para jira (sha256 )`)), /- recusada/);
  assert.match(context(prompt(p, await approveLine(p, link!.item))), /- gravada/);
  const linked = { ...link!.args, inward_issue_key: 'DEMO-11', outward_issue_key: 'DEMO-12' };
  assert.equal(decision(pre(p, link!.tool, { ...linked, outward_issue_key: 'DEMO-999' })).permissionDecision, 'deny');
  assert.equal(decision(pre(p, link!.tool, { ...linked, link_type: 'Relates' })).permissionDecision, 'deny');
  assert.equal(decision(pre(p, link!.tool, linked)).permissionDecision, 'allow');
  // O id da transição só o Jira sabe: a fábrica não o confere, e a pessoa confirma mesmo com o aval do board.
  assert.match(context(prompt(p, await approveLine(p, 'jira-DEMO-1'))), /- gravada/);
  const moved = decision(pre(p, transition!.tool, { ...transition!.args, transition_id: '31' }));
  assert.equal(moved.permissionDecision, 'ask');
  assert.match(moved.permissionDecisionReason, /A fábrica não confere transition_id desta chamada/);
  assert.equal(decision(pre(p, transition!.tool, { ...transition!.args, issue_key: 'DEMO-2', transition_id: '31' })).permissionDecision, 'deny');
});
