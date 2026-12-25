import { projectRoot, readBoardLocale } from '../board/config.js';
import { setLocale } from '../i18n/locale.js';
import { tRepo } from '../i18n/repository.js';
import { serve } from './server.js';

/** The entry of the bundle (`.claude/factory/repo.mjs` in the project): `serve` is the MCP server, and there is no other command. */
export async function main([command]: string[]): Promise<number> {
  if (command !== 'serve') {
    setLocale(readBoardLocale(projectRoot()));
    process.stderr.write(tRepo('repo.main.usage', { command: command ?? '-' }));
    return 2;
  }
  await serve();
  return 0;
}

if (process.argv[1] && /repo\.(mjs|js)$/.test(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
