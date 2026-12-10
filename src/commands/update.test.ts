import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import type { Runner } from '../preset/remote.js';
import { miniPreset, packFixture, PROJECT_CONFIG_V3 as PROJECT_CONFIG, projectFixture, skill, tempDir, writeTree } from '../testing/fixtures.js';
import type { CommandDeps } from './context.js';
import { latest } from './update.js';

/** O pacote de skills em cada tag: a v1.1.0 muda a entrevista e traz uma dependência nova; a v2.0.0 renomeia a entrevista. */
const PACKS: Record<string, Record<string, string>> = {
  'v1.0.0': packFixture(),
  'v1.1.0': {
    ...packFixture(),
    'skills/produtividade/entrevista/SKILL.md': skill('entrevista', 'Call the Skill tool with "perguntas" and "roteiro".'),
    'skills/produtividade/roteiro/SKILL.md': skill('roteiro', 'Siga o roteiro.'),
  },
  'v2.0.0': Object.fromEntries(
    Object.entries({ ...packFixture(), 'skills/produtividade/conversa/SKILL.md': skill('conversa', 'Converse.') }).filter(([p]) => !p.includes('/entrevista/')),
  ),
};

function packGit() {
  const calls: string[][] = [];
  const git = async (args: string[], cwd?: string) => {
    calls.push(args);
    if (args[0] === 'clone') {
      const ref = args[args.indexOf('--branch') + 1]!;
      await writeTree(args.at(-1)!, { ...PACKS[ref]!, '.git/HEAD': 'ref\n' });
      return '';
    }
    if (args[0] === 'rev-parse') return `${(cwd ?? '').split(/[\\/]/).at(-1)!.replace(/\W/g, '').padEnd(40, '0').slice(0, 40)}\n`;
    if (args[0] === 'ls-remote') return ['v1.0.0', 'v1.1.0', 'v1.2.0-rc.1', 'latest'].map((t, i) => `${String(i).repeat(40)}\trefs/tags/${t}`).join('\n');
    throw new Error(`git ${args.join(' ')} não esperado`);
  };
  return { git, calls };
}

async function project(t: Parameters<typeof tempDir>[0], config = PROJECT_CONFIG, run?: Runner) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(config));
  const io = { out: '', err: '' };
  const { git, calls } = packGit();
  const deps: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git, cacheDir: join(await tempDir(t), 'packs'), motorVersion: '0.1.0', ...(run ? { run } : {}) };
  if (config === PROJECT_CONFIG) assert.equal(await run_(['apply', '--dir', root], deps), EXIT.ok, io.err);
  io.out = '';
  return { root, io, deps, calls };
}
const run_ = run;
const read = (root: string, path: string) => readFile(join(root, path), 'utf8');

test('maior versão: ignora pré-versão e tag sem versão, mantém o v', () => {
  assert.equal(latest(['v1.0.0', 'v1.10.0', 'v1.9.3', 'v2.0.0-rc.1', 'latest']), 'v1.10.0');
  assert.equal(latest(['1.2.0', '1.3.0']), '1.3.0');
  assert.equal(latest([]), undefined);
});

test('update de pacote: diferença por skill usada e dependência, e o lockfile só muda no arquivo (FR-027)', async (t) => {
  const { root, io, deps, calls } = await project(t);
  assert.equal(await run(['update', 'exemplo', '--to', 'v1.1.0', '--dir', root], deps), EXIT.ok, io.err);
  assert.match(io.out, /^workcell update: pacote exemplo v1\.0\.0 → v1\.1\.0\n/);
  assert.match(io.out, /\n {2}skill usada entrevista: alterada \(1 arquivo\(s\)\)\n/);
  assert.match(io.out, /\+ Call the Skill tool with "perguntas" and "roteiro"\./);
  assert.match(io.out, /\n {2}dependência roteiro: nova \(2 arquivo\(s\)\)\n/);
  assert.match(io.out, /abra o PR; nada foi enviado\.\n$/);
  assert.match(await read(root, 'factory/preset/preset.yaml'), /exemplo: \{ source: "https:\/\/example\.invalid\/skills", ref: v1\.1\.0, exclude: \[setup\] \}/);
  const lock = JSON.parse(await read(root, 'factory/factory.lock.json'));
  assert.equal(lock.packs.exemplo.ref, 'v1.1.0');
  assert.ok(lock.packs.exemplo.files['roteiro/SKILL.md']);
  assert.ok(!calls.some((c) => c[0] === 'push' || c[0] === 'commit'), 'nada vai para o remoto');
});

test('update de pacote sem --to: a maior tag com versão', async (t) => {
  const { root, io, deps } = await project(t);
  assert.equal(await run(['update', 'exemplo', '--dir', root], deps), EXIT.ok, io.err);
  assert.match(io.out, /pacote exemplo v1\.0\.0 → v1\.1\.0/);
  assert.equal(await run(['update', 'exemplo', '--dir', root], deps), EXIT.ok);
  assert.match(io.out, /o pacote exemplo já está em v1\.1\.0/);
});

test('skill usada renomeada na versão nova: erro aponta a máquina e nada muda', async (t) => {
  const { root, io, deps } = await project(t);
  const preset = await read(root, 'factory/preset/preset.yaml');
  const lock = await read(root, 'factory/factory.lock.json');
  assert.equal(await run(['update', 'exemplo', '--to', 'v2.0.0', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /factory\/preset\/machines\/entrevista\.md: tooling\.skill: o pacote exemplo v2\.0\.0 não tem a skill entrevista; ela foi renomeada ou removida/);
  assert.match(io.err, /a versão v2\.0\.0 não serve para esta configuração; factory\/preset\/preset\.yaml voltou para v1\.0\.0/);
  assert.equal(await read(root, 'factory/preset/preset.yaml'), preset);
  assert.equal(await read(root, 'factory/factory.lock.json'), lock);
});

test('pacote desconhecido; preset em pasta local não tem versão para subir', async (t) => {
  const { root, io, deps } = await project(t);
  assert.equal(await run(['update', 'outro', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /o preset não tem o pacote outro; os pacotes são exemplo/);
  assert.equal(await run(['update', 'preset', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /o preset está numa pasta local e não tem versão para subir/);
  assert.equal(await run(['update', '--dir', root], deps), EXIT.usage);
  assert.equal(await run(['update', 'exemplo', '--runs', '2', '--dir', root], deps), EXIT.usage);
});

test('update do preset do feed: a maior versão publicada, aspas mantidas no factory.yaml', async (t) => {
  const presets: Record<string, Record<string, string>> = {
    '1.2.0': miniPreset(),
    '1.3.0': miniPreset({ 'preset.yaml': miniPreset()['preset.yaml']!.replace('version: 1.2.0', 'version: 1.3.0') }),
  };
  const npm: Runner = async (cmd, args) => {
    if (cmd === 'npm' && args[0] === 'view') return JSON.stringify(['1.2.0', '1.3.0', '2.0.0-beta.1']);
    if (cmd === 'npm' && args[0] === 'pack') {
      const version = args[1]!.split('@').at(-1)!;
      await writeTree(args[args.indexOf('--pack-destination') + 1]!, { [`p-${version}.tgz`]: version });
      return '';
    }
    if (cmd === 'tar') {
      const dir = args[args.indexOf('-C') + 1]!;
      await writeTree(join(dir, 'package'), presets[dir.split(/[\\/]/).at(-1)!]!);
      return '';
    }
    throw new Error(`${cmd} ${args.join(' ')} não esperado`);
  };
  const config = PROJECT_CONFIG.replace('uses: ./factory/preset', 'uses: "@acme/preset-exemplo@1.2.0" # do feed');
  const { root, io, deps } = await project(t, config, npm);
  await writeTree(root, { 'factory/preset/preset.yaml': '' });
  assert.equal(await run(['apply', '--dir', root], deps), EXIT.ok, io.err);
  io.out = '';
  assert.equal(await run(['update', 'preset', '--dir', root], deps), EXIT.ok, io.err);
  assert.match(io.out, /workcell update: preset @acme\/preset-exemplo@1\.2\.0 → @acme\/preset-exemplo@1\.3\.0/);
  assert.match(await read(root, 'factory/factory.yaml'), /uses: "@acme\/preset-exemplo@1\.3\.0" # do feed/);
  assert.equal(JSON.parse(await read(root, 'factory/factory.lock.json')).preset.version, '1.3.0');
  assert.equal(await run(['update', 'exemplo', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /a versão do pacote exemplo é do preset @acme\/preset-exemplo@1\.3\.0/);
});

test('update na mesma tag baixa o pacote de novo e aceita outro commit (tag movida no upstream)', async (t) => {
  const { root, io, deps, calls } = await project(t);
  const before = JSON.parse(await read(root, 'factory/factory.lock.json')).packs.exemplo.commit;
  // O clone novo cai numa pasta com outro nome no cache falso, e o rev-parse devolve outro commit.
  const moved: CommandDeps = { ...deps, git: async (args, cwd) => (args[0] === 'rev-parse' ? `${'d'.repeat(40)}\n` : deps.git(args, cwd)) };
  assert.equal(await run(['apply', '--dir', root], moved), EXIT.failed, 'o apply recusa a tag movida');
  assert.match(io.err, /a tag v1\.0\.0 do pacote exemplo aponta para dddddddddddd, mas o lockfile travou/);
  io.out = '';
  assert.equal(await run(['update', 'exemplo', '--to', 'v1.0.0', '--dir', root], moved), EXIT.ok, io.err);
  assert.equal(calls.filter((c) => c[0] === 'clone').length, 2, 'baixou de novo, sem o cache');
  const after = JSON.parse(await read(root, 'factory/factory.lock.json')).packs.exemplo.commit;
  assert.notEqual(after, before);
  assert.equal(after, 'd'.repeat(40));
  assert.match(io.out, /workcell update: pacote exemplo v1\.0\.0 → v1\.0\.0|já está em v1\.0\.0/);
});
