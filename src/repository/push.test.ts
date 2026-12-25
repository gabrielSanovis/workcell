import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setLocale } from '../i18n/locale.js';
import type { RepoMessageKey } from '../i18n/repository.js';
import { BRANCH, KEY, KEY_VALUE, scenario, refused, commitArgs, push, oneCommit, hook, TOKEN, type Made } from '../testing/repository.js';

/** `factory-repo` against a bare repository in a folder: push. After each test the remote has only the item's branch (SC-004). */

setLocale('en');

scenario('push refuses a commit that is not on the record, or not of the branch', async (p) => {
  const commit = await oneCommit(p);
  await refused(p, 'repo.notRecorded', 'push_branch', push(p.first));
  for (const other of [commit.slice(0, 12), commit.toUpperCase(), 'HEAD', `${commit}:refs/heads/main`]) await refused(p, 'repo.notRecorded', 'push_branch', push(other));
  p.git(['checkout', '--quiet', '-b', 'mine', 'main']);
  p.git(['commit', '--quiet', '--allow-empty', '-m', `x\n\nFactory-Item: ${KEY}`]);
  const other = p.git(['rev-parse', 'HEAD']);
  await p.record(other, 'f'.repeat(40));
  await refused(p, 'repo.notInBranch', 'push_branch', push(other));
  await refused(p, 'repo.notInBranch', 'push_branch', push('f'.repeat(40)));
});

scenario('push checks each commit it would send: whose it is, guard files and secrets, even taken out later', async (p) => {
  await oneCommit(p);
  const start = p.git(['rev-parse', 'HEAD']);
  const inShell = async (files: Record<string, string>, message: string): Promise<void> => {
    await p.write(files);
    p.git(['add', '-A']);
    p.git(['commit', '--quiet', '-m', message]);
  };
  const last = async (): Promise<string> => {
    await p.write({ 'src/b.ts': `${Math.random()}\n` });
    const { commit } = await p.ok<Made>('commit', commitArgs(['src/b.ts']));
    await p.record(commit);
    return commit;
  };
  const mine = `x\n\nFactory-Item: ${KEY}`;
  await inShell({ 'src/c.ts': 'x\n' }, 'by hand');
  await refused(p, 'repo.foreignCommit', 'push_branch', push(await last()));
  p.git(['reset', '--quiet', '--hard', start]);
  await inShell({ 'src/c.ts': 'x\n' }, `x\n\nFactory-Item: SHOP-13`);
  await refused(p, 'repo.foreignCommit', 'push_branch', push(await last()));
  p.git(['reset', '--quiet', '--hard', start]);
  await inShell({ '.mcp.json': '{}' }, mine);
  p.git(['rm', '--quiet', '.mcp.json']);
  await inShell({}, mine);
  await refused(p, 'repo.guardFile', 'push_branch', push(await last()));
  p.git(['reset', '--quiet', '--hard', start]);
  await inShell({ 'src/c.ts': `${TOKEN}\n` }, mine);
  await inShell({ 'src/c.ts': 'x\n' }, mine);
  const commit = await last();
  await refused(p, 'repo.secret', 'push_branch', push(commit));
  // `git replace` hides the content from who does not ask for the real one.
  const bad = p.git(['rev-parse', 'HEAD~2']);
  p.git(['replace', bad, start]);
  await refused(p, 'repo.secret', 'push_branch', push(commit));
  assert.equal(p.remoteRefs()[`refs/heads/${BRANCH}`], undefined);
});

scenario('push refuses a pull request that is over', async (p) => {
  const commit = await oneCommit(p);
  for (const state of ['closed', 'merged']) {
    await p.addItem(KEY, { branch: BRANCH, commits: [{ sha: commit, at: '', station: '', session: '', subject: '' }], pullRequest: { state } as never });
    await refused(p, 'repo.pullRequestClosed', 'push_branch', push(commit));
  }
});

scenario('the address of origin: another repository, two, none, or one with a credential in it', async (p) => {
  const commit = await oneCommit(p);
  const other = p.remote.replace('shop.git', 'other.git');
  const both = async (key: RepoMessageKey): Promise<string> => `${await refused(p, key, 'push_branch', push(commit))}${await refused(p, key, 'branch_status')}`;
  p.git(['remote', 'set-url', '--push', 'origin', other]);
  await refused(p, 'repo.remoteMismatch', 'push_branch', push(commit));
  await p.ok('branch_status');
  p.git(['config', '--unset', 'remote.origin.pushurl']);
  p.git(['remote', 'set-url', '--add', 'origin', other]);
  await both('repo.remoteMismatch');
  p.git(['config', '--unset-all', 'remote.origin.url']);
  p.git(['remote', 'set-url', '--add', 'origin', `${p.remote}/../other.git`]);
  await both('repo.remoteMismatch');
  for (const user of ['ana:s3cret', 's3cret']) {
    p.git(['config', '--replace-all', 'remote.origin.url', `https://${user}@forge.example/acme/shop.git`]);
    assert.ok(!(await both('repo.credentialInRemote')).includes('s3cret'));
  }
  p.git(['remote', 'remove', 'origin']);
  await both('repo.remoteMismatch');
});

scenario('an address git would send elsewhere is refused; a rule already applied is not', async (p) => {
  const commit = await oneCommit(p);
  const other = p.remote.replace('shop.git', 'other.git');
  p.git(['init', '--quiet', '--bare', other]);
  const rewritten = async (...config: string[]): Promise<void> => {
    p.git(['config', '--global', ...config]);
    await refused(p, 'repo.addressRewritten', 'push_branch', push(commit));
    await refused(p, 'repo.addressRewritten', 'start_branch');
    p.git(['config', '--global', '--unset', config[0]!]);
  };
  // origin has a short name, which the first rule turns into the address, and the second one would take from there.
  p.git(['remote', 'set-url', 'origin', 'short:shop.git']);
  p.git(['config', '--global', `url.${p.remote.replace('shop.git', '')}.insteadOf`, 'short:']);
  await rewritten(`url.${other}.insteadOf`, p.remote);
  await rewritten(`url.${other}.pushInsteadOf`, p.remote);
  await rewritten(`remote.${p.remote}.url`, other);
  await p.ok('push_branch', push(commit));
  assert.equal(p.git(['for-each-ref'], other), '');
});

scenario('no force, no tag, no option of the person reaches the push, and the pre-push hook runs without the keys', async (p) => {
  const commit = await oneCommit(p);
  p.git(['tag', '-a', 'v1', '-m', 'x']);
  for (const [name, value] of [['push.followTags', 'true'], ['push.pushOption', 'merge'], ['push.default', 'matching'], ['remote.origin.mirror', 'true']] as const) p.git(['config', name, value]);
  hook(p, 'pre-push', 'env > "$(git rev-parse --git-dir)/seen.txt"');
  await p.ok('push_branch', push(commit));
  const seen = readFileSync(join(p.top, '.git/seen.txt'), 'utf8');
  assert.ok(!seen.includes(KEY_VALUE) && !seen.includes('FORGE_MCP_TOKEN'));
  assert.match(seen, /^GIT_TERMINAL_PROMPT=0$/m);
  hook(p, 'pre-push', 'exit 1');
  await p.write({ 'src/a.ts': 'more\n' });
  const { commit: next } = await p.ok<Made>('commit', commitArgs(['src/a.ts']));
  await p.record(next);
  await refused(p, 'repo.git', 'push_branch', push(next));
  assert.equal(p.remoteRefs()[`refs/heads/${BRANCH}`], commit);
});
