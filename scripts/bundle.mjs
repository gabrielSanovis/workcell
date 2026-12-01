// O pacote publicado carrega tudo num arquivo só, sem dependências de execução.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const { version } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));

/** Limite do bundle do board: ele vai commitado em cada projeto (spec 005, plan.md). */
const BOARD_MAX_BYTES = 1.5 * 1024 * 1024;
export const BOARD_OUTFILE = fileURLToPath(new URL('bin/board.mjs', root));

/** Os .ps1 dos hooks vão dentro do bundle: o pacote publicado é um arquivo só. */
function hookSources() {
  const dir = new URL('src/templates/hooks/', root);
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.ps1'))
      .map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]),
  );
}

/**
 * A tela do board (MCP App): um HTML só, com o script e o estilo embutidos, porque o host bloqueia
 * script externo e conexões (R1). O script vai para o navegador; o resto do board, para o Node.
 */
export async function boardUi() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('src/board/ui/main.ts', root))],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'warning',
  });
  const script = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const page = readFileSync(new URL('src/board/ui/board.html', root), 'utf8');
  if (!page.includes('/*BOARD_SCRIPT*/')) throw new Error('board.html sem o marcador /*BOARD_SCRIPT*/');
  return page.replace('/*BOARD_SCRIPT*/', () => script);
}

/**
 * Bundle do servidor do board e do conversor: o `apply` o grava em `.claude/factory/board.mjs` no
 * projeto, para quem só usa a fábrica não precisar instalar o CLI (spec 005, R6).
 */
export async function bundleBoard(outfile = BOARD_OUTFILE) {
  await build({
    entryPoints: [fileURLToPath(new URL('src/board/main.ts', root))],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // Minificado: o SDK do MCP traz o zod inteiro (1 MB), e o bundle vai commitado em cada projeto.
    minify: true,
    legalComments: 'eof',
    banner: { js: "import { createRequire as __boardRequire } from 'node:module';\nconst require = __boardRequire(import.meta.url);" },
    define: { FACTORY_VERSION: JSON.stringify(version), FACTORY_BOARD_UI: JSON.stringify(await boardUi()) },
    logLevel: 'warning',
  });
  const size = statSync(outfile).size;
  if (size > BOARD_MAX_BYTES) throw new Error(`o bundle do board tem ${size} bytes; o limite é ${BOARD_MAX_BYTES}`);
  return outfile;
}

export async function bundle(outfile = fileURLToPath(new URL('bin/workcell.js', root))) {
  const board = readFileSync(await bundleBoard(), 'utf8');
  await build({
    entryPoints: [fileURLToPath(new URL('src/main.ts', root))],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    // A build CommonJS do `yaml` chama require("process"); num bundle ESM, require precisa existir.
    banner: { js: "#!/usr/bin/env node\nimport { createRequire as __factoryRequire } from 'node:module';\nconst require = __factoryRequire(import.meta.url);" },
    define: {
      FACTORY_VERSION: JSON.stringify(version),
      FACTORY_HOOK_SOURCES: JSON.stringify(hookSources()),
      FACTORY_INSTALLER_SOURCE: JSON.stringify(readFileSync(new URL('src/templates/instalar.ps1', root), 'utf8')),
      FACTORY_BOARD_SOURCE: JSON.stringify(board),
    },
    logLevel: 'warning',
  });
  return outfile;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await bundle();
