import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import type { Runner } from '../preset/remote.js';
import { fakeGit, PROJECT_CONFIG_V3, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import type { CommandDeps } from './context.js';
import { readVerdict } from './bench.js';

const CASE = `issue:
  type: Story
  title: "Fechamento de caixa"
  description: "O fechamento está ruim."
answers:
  - "Quem fecha é o gerente."
expect:
  - "nomeia o gerente"
`;
const REPO_CASE = `issue:
  type: Story
  title: "Com código"
  description: "Bug no total."
repo:
  src/total.js: "export const total = 1;\\n"
expect:
  - "aponta src/total.js"
`;
const machine = (skill: string, model: string) =>
  `---\nstation: refinar\nversion: 1.0.0\ntooling: { pack: exemplo, skill: ${skill} }\nengine: { model: ${model}, effort: low }\noperator: claude-code\ncan: [update_issue]\n---\nOutra máquina.\n`;

interface Call {
  args: string[];
  cwd?: string;
  input?: string;
  files: string[];
}

/** `claude -p` falso: a máquina devolve um lote; o juiz aprova ou reprova conforme `verdicts`. */
function fakeClaude(verdicts: string[]) {
  const calls: Call[] = [];
  let judge = 0;
  const runner: Runner = async (cmd, args, cwd, input) => {
    assert.equal(cmd, 'claude');
    const files = [];
    for (const p of ['.claude/skills/entrevista/SKILL.md', 'docs/agents/issue-tracker.md', 'src/total.js']) {
      if (await stat(join(cwd!, p)).catch(() => undefined)) files.push(p);
    }
    calls.push({ args, cwd, input, files });
    const isJudge = input!.startsWith('Você é o inspetor');
    const result = isJudge ? verdicts[judge++ % verdicts.length]! : 'Lote: atualizar a descrição de DEMO-1 com "Público: gerente".';
    return JSON.stringify({ type: 'result', is_error: false, result, total_cost_usd: 0.25 });
  };
  return { runner, calls };
}

async function project(t: Parameters<typeof tempDir>[0], runner: Runner, extra: Record<string, string> = {}) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG_V3), 'factory/preset/bench/refinar/caso-a.yaml': CASE, ...extra });
  const io = { out: '', err: '' };
  const git = fakeGit();
  const base = git.git;
  const gitCalls: string[][] = [];
  const deps: CommandDeps = {
    out: (s) => (io.out += s),
    err: (s) => (io.err += s),
    git: async (args, cwd) => {
      gitCalls.push(args);
      return ['init', 'add', 'commit'].includes(args[0]!) || args.includes('commit') ? '' : base(args, cwd);
    },
    cacheDir: await tempDir(t),
    motorVersion: '0.1.0',
    run: runner,
  };
  assert.equal(await run(['apply', '--dir', root], deps), EXIT.ok, io.err);
  io.out = '';
  return { root, io, deps, gitCalls };
}

const APPROVED = '{"itens":[{"ok":true,"motivo":"ok"},{"ok":true,"motivo":"ok"}]}';
const REJECTED = '```json\n{"itens":[{"ok":false,"motivo":"sem critério de aceite"},{"ok":true,"motivo":"ok"}]}\n```';

test('bancada: cada caso N vezes, sem MCP e com as escritas bloqueadas, e o relatório por checagem (FR-026)', async (t) => {
  const { runner, calls } = fakeClaude([APPROVED, REJECTED]);
  const { root, io, deps } = await project(t, runner);
  assert.equal(await run(['bench', 'refinar', '--runs', '2', '--dir', root], deps), EXIT.ok, io.err);
  assert.equal(calls.length, 4, 'máquina e juiz em cada rodada');
  for (const c of calls) {
    assert.ok(c.args.includes('--strict-mcp-config'), 'nenhum servidor MCP: o tracker nem existe na bancada');
    const blocked = c.args[c.args.indexOf('--disallowedTools') + 1]!.split(',');
    for (const tool of ['jira_update_issue', 'jira_create_issue', 'jira_create_issue_link', 'jira_transition_issue', 'jira_add_comment']) {
      assert.ok(blocked.includes(`mcp__mcp-atlassian__${tool}`), tool);
    }
    assert.equal(c.args[c.args.indexOf('--model') + 1], 'sonnet');
    assert.equal(c.args[c.args.indexOf('--effort') + 1], 'medium');
    assert.deepEqual(c.files, ['.claude/skills/entrevista/SKILL.md', 'docs/agents/issue-tracker.md'], 'as skills do projeto vão para a pasta do caso');
    assert.ok(!c.cwd!.startsWith(root), 'roda numa pasta temporária, fora do projeto');
  }
  const machine = calls[0]!.input!;
  assert.match(machine, /leia \.claude\/skills\/entrevista\/SKILL\.md/);
  assert.match(machine, /do mesmo jeito\. As regras do tracker/, 'without project skills, one space');
  assert.match(machine, /Issue \(Story\): Fechamento de caixa\nO fechamento está ruim\./);
  assert.match(machine, /1\. Quem fecha é o gerente\./);
  assert.match(machine, /não grave nada: escreva o lote que a estação gravaria, entre uma linha <<<LOTE e uma linha LOTE>>>, no envelope da fábrica/);
  const judge = calls[1]!.input!;
  assert.match(judge, /Lote: atualizar a descrição de DEMO-1/);
  assert.match(judge, /1\. \[inspeção\] tem critério de aceite\n2\. \[esperado\] nomeia o gerente/);
  assert.match(io.out, /^workcell bench refinar: máquina entrevista@1\.0\.0 \(sonnet\), 1 caso\(s\) × 2 rodada\(s\), US\$ 1\.00 estimados\n/);
  assert.match(io.out, /\n {2}caso-a: aprovado em 1\/2\n {4}1\/2 {2}inspeção: tem critério de aceite\n {10}motivo: sem critério de aceite\n {4}2\/2 {2}esperado: nomeia o gerente\n/);
  assert.match(io.out, /Nada foi gravado no tracker/);
  for (const c of calls) assert.equal(await stat(c.cwd!).catch(() => undefined), undefined, 'a pasta do caso é apagada');
});

test('bancada com código: os arquivos do caso num git próprio; --json traz os resultados', async (t) => {
  const { runner, calls } = fakeClaude([APPROVED]);
  const { root, io, deps, gitCalls } = await project(t, runner, { 'factory/preset/bench/refinar/caso-b.yaml': REPO_CASE });
  assert.equal(await run(['bench', 'refinar', '--runs', '1', '--dir', root, '--json'], deps), EXIT.ok, io.err);
  const withRepo = calls.find((c) => c.input!.includes('Com código'))!;
  assert.ok(withRepo.files.includes('src/total.js'));
  assert.ok(gitCalls.some((a) => a[0] === 'init'));
  const out = JSON.parse(io.out) as { ok: boolean; bench: { station: string; runs: number; cases: { name: string }[] } };
  assert.equal(out.ok, true);
  assert.deepEqual([out.bench.station, out.bench.runs, out.bench.cases.map((c) => c.name)], ['refinar', 1, ['caso-a', 'caso-b']]);
});

test('bancada com outra máquina (--machine): o modelo e a skill dela', async (t) => {
  const { runner, calls } = fakeClaude([APPROVED]);
  const { root, io, deps } = await project(t, runner, {
    'factory/machines/perguntas-haiku.md': machine('perguntas', 'haiku'),
    'factory/machines/solta.md': machine('solta', 'haiku'),
  });
  assert.equal(await run(['bench', 'refinar', '--machine', 'perguntas-haiku', '--runs', '1', '--dir', root], deps), EXIT.ok, io.err);
  assert.equal(calls[0]!.args[calls[0]!.args.indexOf('--model') + 1], 'haiku');
  assert.match(calls[0]!.input!, /máquina perguntas-haiku@1\.0\.0: leia \.claude\/skills\/perguntas\/SKILL\.md/);
  assert.equal(await run(['bench', 'refinar', '--machine', 'solta', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /a skill solta da máquina solta não está em \.claude\/skills: ponha a máquina na configuração e rode workcell apply/);
});

test('bancada: falha do claude, juiz sem JSON, estação desconhecida ou sem casos', async (t) => {
  const failing: Runner = async () => {
    throw new Error('claude: comando não encontrado');
  };
  const { root, io, deps } = await project(t, failing);
  assert.equal(await run(['bench', 'refinar', '--runs', '1', '--dir', root], deps), EXIT.ok);
  assert.match(io.out, /aprovado em 0\/1/);
  assert.match(io.out, /motivo: o claude -p falhou: claude: comando não encontrado/);
  assert.deepEqual(readVerdict('não sei', 2), { ok: [false, false], why: ['o juiz não respondeu em JSON', 'o juiz não respondeu em JSON'] });
  assert.equal(await run(['bench', 'revisar', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /o preset não tem a estação revisar/);
  assert.equal(await run(['bench', 'tickets', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /a estação não tem casos de bancada no preset/);
  assert.equal(await run(['bench', 'refinar', '--runs', '0', '--dir', root], deps), EXIT.usage);
});

test('bench: the station project skills go to the case folder and to the prompt, after the machine skill', async (t) => {
  const seen: { input: string; copied: boolean }[] = [];
  const { runner } = fakeClaude([APPROVED]);
  const recording: Runner = async (cmd, args, cwd, input, env) => {
    seen.push({ input: input!, copied: (await stat(join(cwd!, 'skills/rules/SKILL.md')).catch(() => undefined)) !== undefined });
    return runner(cmd, args, cwd, input, env);
  };
  const { root, io, deps } = await project(t, recording, {
    'factory/factory.yaml': `${PROJECT_CONFIG_V3}stations:\n  refinar: { projectSkills: [skills/rules] }\n`,
    'skills/rules/SKILL.md': '---\nname: rules\ndescription: rules\n---\n\nRules.\n',
  });
  assert.equal(await run(['bench', 'refinar', '--runs', '1', '--dir', root], deps), EXIT.ok, io.err);
  const machine = seen[0]!;
  assert.ok(machine.copied, 'a project skill outside .claude/skills reaches the case folder');
  const at = machine.input.indexOf('leia .claude/skills/entrevista/SKILL.md');
  assert.ok(at >= 0 && at < machine.input.indexOf('skills do projeto, nesta ordem'), machine.input);
  assert.match(machine.input, /do mesmo jeito\. Depois leia as skills do projeto, nesta ordem, e siga-as também: .* skills\/rules\/SKILL\.md\. As regras do tracker/);
  assert.doesNotMatch(machine.input, / {2}/, 'no double spaces in the prompt');
});
