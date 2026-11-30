import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { looksLikeSecret } from '../config/check.js';
import { PROJECT_CONFIG_V2, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { powershellSkip } from '../testing/powershell.js';
import { powershell } from '../util/powershell.js';
import type { CommandDeps } from './context.js';
import { publicRepoUrl } from './installer.js';

const REMOTE = 'https://usuario@github.com/acme/projeto';

async function project(t: Parameters<typeof tempDir>[0], remote = REMOTE) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG_V2));
  const io = { out: '', err: '' };
  const git = async (args: string[]) => {
    assert.deepEqual(args, ['remote', 'get-url', 'origin']);
    return `${remote}\n`;
  };
  const deps: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git, cacheDir: '', motorVersion: '0.1.0' };
  return { root, io, deps };
}

test('endereço público: só https, sem usuário nem senha', () => {
  assert.equal(publicRepoUrl(`${REMOTE}\n`), 'https://github.com/acme/projeto');
  // Montado em tempo de execução para o secretlint não ver uma credencial no fonte.
  const withPassword = ['https://user', 'senha@github.com/a/c'].join(':');
  assert.equal(publicRepoUrl(withPassword), 'https://github.com/a/c');
  assert.equal(publicRepoUrl('git@github.com:acme/projeto.git'), undefined);
  assert.equal(publicRepoUrl('http://exemplo/x'), undefined);
});

test('instalador gerado: endereço fixo, pasta padrão, winget, role reader, sem segredo', async (t) => {
  const { root, io, deps } = await project(t);
  assert.equal(await run(['installer', '--dir', root], deps), EXIT.ok, io.err);
  const file = join(root, 'instalar-exemplo.ps1');
  assert.match(io.out, /^workcell installer: .*instalar-exemplo\.ps1\nCompartilhe o arquivo com produto e QA/);
  const text = await readFile(file, 'utf8');
  assert.ok(text.startsWith('﻿# gerado pelo workcell installer'), 'BOM para o PowerShell 5.1');
  assert.match(text, /\$RepoUrl = 'https:\/\/github\.com\/acme\/projeto'/);
  assert.doesNotMatch(text, /usuario@/);
  assert.match(text, /\$Folder = Join-Path \$env:USERPROFILE 'Projetos\\projeto'/);
  assert.match(text, /winget install --id Git\.Git/);
  assert.match(text, /https:\/\/git-scm\.com\/download\/win/);
  assert.match(text, /role: reader/);
  assert.match(text, /\$ApimKeyEnv = 'TRACKER_APIM_KEY'/);
  assert.match(text, /permissão de leitura no repositório/);
  assert.match(text, /\/factory-refinar DEMO-123/);
  assert.doesNotMatch(text, /__[A-Z_]+__/);
  // Node 24 por usuário (spec 005, R7): só instala se faltar, confere o sha256 e não pede administrador.
  assert.match(text, /& node --version/);
  assert.match(text, /\$NodeDist = 'https:\/\/nodejs\.org\/dist\/latest-v24\.x\/'/);
  assert.match(text, /SHASUMS256\.txt/);
  assert.match(text, /Get-FileHash -Algorithm SHA256/);
  assert.match(text, /\$NodeDir = Join-Path \$env:LOCALAPPDATA 'Programs\\nodejs'/);
  assert.match(text, /SetEnvironmentVariable\('Path', .*'User'\)/);
  assert.doesNotMatch(text, /RunAs|Start-Process[^\n]*-Verb/);
  assert.match(text, /winget install --id OpenJS\.NodeJS\.24 -e/);
  assert.ok(text.indexOf('\nInstall-Node\n') > text.indexOf('\nInstall-Git\n'), 'o Node vem depois do Git e antes do projeto');
  assert.ok(!text.split(/[\s"'`,;()<>{}[\]|]+/).some(looksLikeSecret));
});

test('instalador gerado é PowerShell válido', { skip: powershellSkip() }, async (t) => {
  const { root, deps } = await project(t);
  assert.equal(await run(['installer', '--dir', root], deps), EXIT.ok);
  const file = join(root, 'instalar-exemplo.ps1');
  const check = `$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$e); $e.Count`;
  const r = spawnSync(powershell()!, ['-NoProfile', '-NonInteractive', '-Command', check], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), '0', r.stdout + r.stderr);
});

test('--out escolhe o arquivo; --out em outro comando é erro de uso', async (t) => {
  const { root, io, deps } = await project(t);
  assert.equal(await run(['installer', '--dir', root, '--out', 'meu.ps1', '--json'], deps, root), EXIT.ok, io.err);
  assert.equal(JSON.parse(io.out).file, join(root, 'meu.ps1'));
  assert.equal(await run(['plan', '--out', 'x.ps1'], deps, root), EXIT.usage);
});

test('remoto em ssh: o instalador precisa do endereço https', async (t) => {
  const { root, io, deps } = await project(t, 'git@github.com:acme/projeto.git');
  assert.equal(await run(['installer', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /git: origin: o instalador precisa do endereço https/);
});
