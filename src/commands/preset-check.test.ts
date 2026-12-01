import assert from 'node:assert/strict';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { fakeGit, miniPreset, tempDir, writeTree } from '../testing/fixtures.js';
import type { CommandDeps } from './context.js';

const COMPAT = 'schemaVersion: 1\nname: antiga\npreset:\n  uses: ./x\ntracker:\n  type: jira\n  mcpServer: mcp-atlassian\n  project: DEMO\n  states: { refined: "Refinada", ready: "Pronta" }\n';

async function presetRepo(t: Parameters<typeof tempDir>[0], files: Record<string, string>) {
  const dir = await tempDir(t);
  await writeTree(dir, files);
  const io = { out: '', err: '' };
  const deps: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git: fakeGit().git, cacheDir: join(await tempDir(t), 'packs'), motorVersion: '0.1.0' };
  return { dir, io, deps };
}

test('preset-check: compat/ válido, versão do package.json igual à do preset.yaml', async (t) => {
  const { dir, io, deps } = await presetRepo(t, { ...miniPreset(), 'compat/1.2.0.yaml': COMPAT, 'package.json': '{"version":"1.2.0"}' });
  assert.equal(await run(['preset-check', '--dir', dir], deps), EXIT.ok, io.err);
  assert.match(io.out, /^workcell preset-check: ok \(preset-exemplo@1\.2\.0, 1 configuração\(ões\) de exemplo válidas\)\n$/);
});

test('preset-check --previous: compara com a versão anterior (aqui, uma pasta)', async (t) => {
  const previous = await tempDir(t);
  await writeTree(previous, miniPreset());
  const next = miniPreset();
  next['preset.yaml'] = next['preset.yaml']!.replace('version: 1.2.0', 'version: 1.3.0');
  const { dir, io, deps } = await presetRepo(t, { ...next, 'compat/1.2.0.yaml': COMPAT });
  // A origem anterior é como em preset.uses: aqui, uma pasta relativa à do preset.
  const fromDir = relative(dir, previous).replaceAll('\\', '/');
  assert.equal(await run(['preset-check', '--dir', dir, '--previous', fromDir], deps), EXIT.ok, io.err);
  assert.match(io.out, /compatível com a 1\.2\.0\)\n$/);
  assert.equal(await run(['preset-check', '--dir', dir, '--previous', './'], deps), EXIT.failed, 'contra ela mesma, a versão não subiu');
  assert.match(io.err, /a versão 1\.3\.0 não é maior que a anterior 1\.3\.0/);
  io.err = '';
  assert.equal(await run(['preset-check', '--dir', dir, '--previous', previous], deps), EXIT.failed, 'caminho absoluto não é uma origem do preset.uses');
  assert.match(io.err, /--previous: .*origem-invalida|a origem .* não é um pacote do feed/);
});

test('preset-check: package.json e preset.yaml com versões diferentes, e sem compat/', async (t) => {
  const { dir, io, deps } = await presetRepo(t, { ...miniPreset(), 'package.json': '{"version":"1.3.0"}' });
  assert.equal(await run(['preset-check', '--dir', dir], deps), EXIT.failed);
  assert.match(io.err, /package\.json: version: o package\.json diz 1\.3\.0 e o preset\.yaml diz 1\.2\.0; suba as duas juntas/);
  assert.match(io.err, /o preset não tem configurações de exemplo em compat\//);
});
