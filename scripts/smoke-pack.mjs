// Teste de fumaça do pacote publicado: gera o .tgz como o npm publish geraria, confere a lista de
// arquivos, instala numa pasta vazia e roda o comando instalado. Pega o que os testes de dist/ não
// pegam: arquivo faltando no "files", bin quebrado ou dependência de execução esquecida no bundle.
// Rode depois do npm run build.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const EXPECTED = ['CHANGELOG.md', 'LICENSE', 'README.md', 'README.pt-BR.md', 'bin/board.mjs', 'bin/hooks.mjs', 'bin/repo.mjs', 'bin/workcell.js', 'package.json'];

// Pelo npm run, o npm_execpath aponta o npm-cli.js e o Node roda ele direto. Fora dele, no Windows o
// npm é um .cmd, que só roda pelo shell; os argumentos aqui não vêm de fora.
const npm = (args, cwd) => {
  const cli = process.env.npm_execpath;
  if (cli?.endsWith('.js')) return execFileSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  if (process.platform !== 'win32') return execFileSync('npm', args, { cwd, encoding: 'utf8' });
  return execFileSync(`npm ${args.map((a) => `"${a}"`).join(' ')}`, { cwd, encoding: 'utf8', shell: true });
};
/** O limite `>=` da faixa `motor` do preset, ou undefined sem ele. */
const minimumEngine = (presetYaml) => /^motor:\s*["']?[^"'\n]*?>=\s*(\d+\.\d+\.\d+)/m.exec(presetYaml)?.[1];
const older = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};
const fail = (message) => {
  console.error(`smoke-pack: ${message}`);
  process.exit(1);
};

const work = mkdtempSync(join(tmpdir(), 'workcell-smoke-'));
try {
  const [packed] = JSON.parse(npm(['pack', '--json', '--pack-destination', work], root));
  const files = packed.files.map((f) => f.path.replaceAll('\\', '/')).sort();
  if (JSON.stringify(files) !== JSON.stringify(EXPECTED)) fail(`arquivos do pacote: ${files.join(', ')}; esperado: ${EXPECTED.join(', ')}`);

  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'package.json'), '{ "name": "smoke", "private": true }\n');
  npm(['install', '--no-audit', '--no-fund', join(work, packed.filename)], app);

  const installed = join(app, 'node_modules', name);
  const shim = join(app, 'node_modules', '.bin', process.platform === 'win32' ? 'workcell.cmd' : 'workcell');
  if (!existsSync(shim)) fail(`o npm não criou o comando ${shim}`);
  const run = (...args) => execFileSync(process.execPath, [join(installed, 'bin', 'workcell.js'), ...args], { cwd: app, encoding: 'utf8' });
  const runFailing = (...args) => {
    try {
      return `saiu com 0: ${run(...args)}`;
    } catch (e) {
      return `${e.stdout ?? ''}${e.stderr ?? ''}`;
    }
  };
  const reported = run('--version').trim();
  if (reported !== version) fail(`--version diz ${reported}; o package.json diz ${version}`);
  for (const preset of ['example', 'sdlc']) {
    const dir = join(root, 'presets', preset);
    const needs = minimumEngine(readFileSync(join(dir, 'preset.yaml'), 'utf8'));
    // Um preset que pede o motor da próxima versão (o 1.3.0 do exemplo pede o 0.43.0) entra antes do
    // release que sobe o package.json: até lá, o pacote tem de recusá-lo pela faixa do motor, e só por ela.
    if (needs && older(version, needs)) {
      const refused = runFailing('preset-check', '--dir', dir);
      if (!refused.includes(`requires motor >=${needs}`)) fail(`preset-check de presets/${preset} no ${version}, que o preset não aceita: ${refused}`);
      console.log(`smoke-pack: presets/${preset} pede o motor ${needs}; o ${version} o recusa pela faixa, como deve`);
      continue;
    }
    const check = run('preset-check', '--dir', dir);
    if (!check.includes('workcell preset-check: ok')) fail(`preset-check de presets/${preset}: ${check}`);
  }
  console.log(`smoke-pack: ok (${packed.filename}, ${files.length} arquivos, ${(packed.size / 1024).toFixed(0)} kB)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
