import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { BoardConfigError, projectRoot, readBoardLocale } from '../board/config.js';
import { setLocale } from '../i18n/locale.js';
import { tRepo } from '../i18n/repository.js';
import { VERSION } from '../version.js';
import { branchStatus, startBranch } from './branch.js';
import { commit } from './commit.js';
import { type RepoContext, repoContext } from './context.js';
import { branchDiff } from './diff.js';
import { RepoError } from './error.js';
import { mergeRecordedAt, mergeReport } from './merge-conditions.js';
import { MERGE_CHECK, REPO_SERVER } from './names.js';
import { pushBranch } from './push.js';

/**
 * `factory-repo`, the engine's MCP server for git (spec 009, contracts/repository-server.md): it has no
 * client of any forge, and no argument for a branch, a remote or an option of git.
 */

export interface RepoServerDeps {
  root: string;
  env?: NodeJS.ProcessEnv;
}

const refusal = (e: Error): CallToolResult => ({ content: [{ type: 'text', text: e.message }], isError: true });

export function createRepoServer({ root, env = process.env }: RepoServerDeps): McpServer {
  const locale = readBoardLocale(root);
  setLocale(locale);
  const server = new McpServer({ name: REPO_SERVER, version: VERSION });

  // One at a time: two commands of git over the same files would find each other's half-done work.
  let last: Promise<unknown> = Promise.resolve();
  const answer = (issue: string, run: (ctx: RepoContext) => Promise<object>): Promise<CallToolResult> => {
    const next = last.then(async (): Promise<CallToolResult> => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await run(await repoContext(root, env, issue))) }] };
      } catch (e) {
        if (e instanceof RepoError || e instanceof BoardConfigError) return refusal(e);
        throw e;
      }
    });
    last = next.catch(() => undefined);
    return next;
  };

  const issue = z.string().min(1).describe(tRepo('repo.tool.issue'));
  server.registerTool(
    'branch_status',
    { title: tRepo('repo.tool.branchStatus.title'), description: tRepo('repo.tool.branchStatus.description'), inputSchema: { issue }, annotations: { readOnlyHint: true } },
    (args) => answer(args.issue, branchStatus),
  );
  server.registerTool(
    'branch_diff',
    {
      title: tRepo('repo.tool.branchDiff.title'),
      description: tRepo('repo.tool.branchDiff.description'),
      inputSchema: {
        issue,
        commit: z.string().describe(tRepo('repo.tool.branchDiff.commit')),
        path: z.string().min(1).optional().describe(tRepo('repo.tool.branchDiff.path')),
        from: z.number().int().min(0).optional().describe(tRepo('repo.tool.branchDiff.from')),
      },
      annotations: { readOnlyHint: true },
    },
    ({ issue: key, ...input }) => answer(key, (ctx) => branchDiff(ctx, input)),
  );
  server.registerTool(
    MERGE_CHECK,
    {
      title: tRepo('repo.tool.mergeCheck.title'),
      description: tRepo('repo.tool.mergeCheck.description'),
      inputSchema: { issue, commit: z.string().describe(tRepo('repo.tool.mergeCheck.commit')) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    ({ issue: key, commit: sha }) => answer(key, (ctx) => mergeReport({ ...ctx, code: ctx.item.code, commit: sha, recordedAt: mergeRecordedAt(ctx.item.writes, sha) })),
  );
  server.registerTool(
    'start_branch',
    { title: tRepo('repo.tool.startBranch.title'), description: tRepo('repo.tool.startBranch.description'), inputSchema: { issue }, annotations: { destructiveHint: false, idempotentHint: true } },
    (args) => answer(args.issue, startBranch),
  );
  server.registerTool(
    'commit',
    {
      title: tRepo('repo.tool.commit.title'),
      description: tRepo('repo.tool.commit.description'),
      inputSchema: {
        issue,
        station: z.string().min(1).describe(tRepo('repo.tool.commit.station')),
        message: z.string().describe(tRepo('repo.tool.commit.message')),
        paths: z.array(z.string()).describe(tRepo('repo.tool.commit.paths')),
      },
      annotations: { destructiveHint: false },
    },
    ({ issue: key, ...input }) => answer(key, (ctx) => commit(ctx, input)),
  );
  server.registerTool(
    'push_branch',
    {
      title: tRepo('repo.tool.pushBranch.title'),
      description: tRepo('repo.tool.pushBranch.description'),
      inputSchema: { issue, commit: z.string().describe(tRepo('repo.tool.pushBranch.commit')) },
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    (args) => answer(args.issue, (ctx) => pushBranch(ctx, args.commit)),
  );
  return server;
}

export async function serve(): Promise<void> {
  await createRepoServer({ root: projectRoot() }).connect(new StdioServerTransport());
}
