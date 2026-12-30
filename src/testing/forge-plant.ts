import { createHash } from 'node:crypto';
import { parseYamlText } from '../config/files.js';
import { type BatchResult, recordBatch } from '../board/batch.js';
import type { ItemCode, ManifestForgeTarget } from '../board/code.js';
import type { ContainsCommit, DiffReader } from '../board/diff.js';
import type { Item, TargetWrite } from '../board/items.js';
import { type Manifest, type ManifestStation, manifestWriteTool, type ManifestWriteTool } from '../board/manifest.js';
import { recordResult, type ResultOutcome } from '../board/result.js';
import { BoardStore } from '../board/store.js';
import { testManifest } from '../board/test-manifest.js';
import { stampBlock } from '../lote/blocks.js';
import { mcpToolName } from '../tracker/adapter.js';
import { builtinForges } from '../tracker/builtin.js';
import { type ForgeAdapter, forgeAdapter } from '../tracker/declarative/forge-adapter.js';
import { parseForgeAdapter } from '../tracker/declarative/forge-spec.js';
import { tempDir } from './fixtures.js';
import { ACME_FORGE, ACME_FORGE_DOC } from './forge.js';

/**
 * A plant with a forge for the board's tests (spec 009): the manifest, a forge and a git server that keep
 * their state in memory, and what the hook does between them. The forge follows the rule the reviews depend
 * on: one pending review per person on a pull request, seen only by its owner.
 */

export const REPO = 'example-org/app';
export const BRANCH = 'factory/demo-1';
const FORGE_SERVER = 'forge';
const GIT_SERVER = 'factory-repository';
export const git = (name: string): string => mcpToolName(GIT_SERVER, name);
export const forgeToolName = (name: string): string => mcpToolName(FORGE_SERVER, name);

export const githubForge = (): ForgeAdapter => builtinForges()['github-forge']!;
export const acmeForge = (): ForgeAdapter => forgeAdapter(parseForgeAdapter(parseYamlText(ACME_FORGE, 'adapter.yaml'), ACME_FORGE_DOC, 'preset'));

/** A commit's hash, from a name that says something in the test. */
export const sha = (name: string): string => createHash('sha1').update(name).digest('hex');

function forgeTargetOf(adapter: ForgeAdapter): ManifestForgeTarget {
  const ops: Record<string, string> = Object.fromEntries(['start_branch', 'commit', 'push_branch'].map((name) => [name, git(name)]));
  const writeTools: Record<string, ManifestWriteTool> = {};
  for (const write of adapter.writes) {
    for (const [step, tool] of Object.entries(adapter.writeTools(write))) {
      ops[step === 'call' ? write : `${write}.${step}`] = forgeToolName(tool.tool);
      writeTools[forgeToolName(tool.tool)] = manifestWriteTool(tool);
    }
  }
  return {
    kind: 'forge',
    type: adapter.type,
    displayName: adapter.displayName,
    mcpServer: FORGE_SERVER,
    gitServer: GIT_SERVER,
    repository: REPO,
    base: 'main',
    branch: 'factory/{key}',
    remotes: [`https://forge.example/${REPO}`],
    pipelines: [...adapter.pipelines],
    ci: [...adapter.ci],
    readToolPattern: adapter.readToolPattern,
    ops,
    writeTools,
    stampFormat: adapter.formatStamp('{stamp}'),
    places: { implemented: 'draft', reviewed: 'review', approved: 'ready' },
    // The key variables of a later part of the spec: here it only has to compile with or without them.
    ...{ keyVariables: [] as string[] },
  };
}

/** Jira for the issues, and the forge for the pull request. */
export function forgeManifest(adapter: ForgeAdapter): Manifest {
  const base = testManifest();
  const code = forgeTargetOf(adapter);
  const tools = [...base.stations.refinar!.tools, ...Object.values(code.ops)];
  const station = (produces: string, loops?: ManifestStation['loops']): ManifestStation => ({ ...base.stations.refinar!, produces, tools, ...(loops ? { loops } : {}) });
  return {
    ...base,
    locale: 'en',
    targets: { ...base.targets, code },
    forges: { [adapter.type]: adapter },
    stations: {
      ...base.stations,
      implement: station('implemented', [{ name: 'needs-spec', early: true }]),
      review: station('reviewed', [{ name: 'rework' }]),
      finish: station('approved'),
    },
  };
}

export class ForgeRefusal extends Error {}

interface Comment {
  id: number;
  path?: string | undefined;
  line?: number | undefined;
  author: string;
  body: string;
}
interface Review {
  id: number;
  author: string;
  state: 'PENDING' | 'COMMENTED';
  body: string;
  commit: string;
  comments: Comment[];
}
interface Pull {
  number: number;
  title: string;
  body: string;
  branch: string;
  draft: boolean;
  state: 'open' | 'closed' | 'merged';
  /** Where it goes, when a person changed it in the forge. */
  base?: string;
}
type Args = Record<string, unknown>;

/** The state both shapes of the forge answer from. */
export class FakeForge {
  /** The owner of the token, who is the one the calls run as. */
  me = 'octocat';
  heads = new Map<string, string>();
  pulls: Pull[] = [];
  reviews: Review[] = [];
  checks: { name: string; ok: boolean | undefined }[] = [];
  /** The comments of the conversation, in order. */
  conversation: string[] = [];
  /** Whether the read of the comments shows the ones of a pending review to its owner. */
  showsPending = true;
  /** The next write goes through, and its answer never arrives. */
  loseAnswer = false;
  private next = 100;

  get pull(): Pull {
    return this.pulls.at(-1)!;
  }

  head(): string {
    return this.heads.get(this.pull.branch)!;
  }

  id(): number {
    return this.next++;
  }

  /** Someone starts a review in the forge's page. */
  startReview(author = this.me): Review {
    if (this.pending(author)) throw new ForgeRefusal('User can only have one pending review per pull request');
    const review: Review = { id: this.id(), author, state: 'PENDING', body: '', commit: this.head(), comments: [] };
    this.reviews.push(review);
    return review;
  }

  pending(author = this.me): Review | undefined {
    return this.reviews.find((r) => r.author === author && r.state === 'PENDING');
  }

  /** A comment enters the author's pending review when there is one, as the forge does. */
  comment(author: string, at: { path?: string; line?: number; body: string }): Comment {
    const review = this.pending(author) ?? this.startReview(author);
    const comment: Comment = { id: this.id(), author, ...at };
    review.comments.push(comment);
    return comment;
  }

  reply(to: number, body: string): Comment {
    const answered = this.reviews.flatMap((r) => r.comments).find((c) => c.id === to);
    if (!answered) throw new ForgeRefusal('Not Found');
    const comment: Comment = { ...answered, id: this.id(), author: this.me, body };
    this.reviews.push({ id: this.id(), author: this.me, state: 'COMMENTED', body: '', commit: this.head(), comments: [comment] });
    return comment;
  }

  /** A comment in the conversation of the pull request, out of any review. */
  say(body: string): number {
    this.conversation.push(body);
    return this.id();
  }

  open(pull: Omit<Pull, 'number' | 'state'>): Pull {
    if (!this.heads.has(pull.branch)) throw new ForgeRefusal('head does not exist');
    if (this.pulls.some((p) => p.state === 'open' && p.branch === pull.branch)) throw new ForgeRefusal('A pull request already exists');
    this.pulls.push({ ...pull, number: 57 + this.pulls.length, state: 'open' });
    return this.pull;
  }

  merge(commit = this.head()): void {
    if (commit !== this.head()) throw new ForgeRefusal('Head branch was modified');
    if (this.pull.draft) throw new ForgeRefusal('Pull request is still a draft');
    this.pull.state = 'merged';
  }

  /** The reviews the owner of the token sees. */
  seen(): Review[] {
    return this.reviews.filter((r) => r.state !== 'PENDING' || r.author === this.me);
  }
}

const text = (value: unknown): string => String(value ?? '');
const number = (value: unknown): number | undefined => (value === undefined ? undefined : Number(value));

type Tool = (forge: FakeForge, args: Args) => unknown;

/** The part of a list a call asks for: by number, or after a cursor, which is the index of the last one seen. */
function page<T>(list: T[], { perPage, page: n, after }: Args): T[] {
  const size = Math.min(Number(perPage ?? 30), 100);
  const from = after === undefined ? (Number(n ?? 1) - 1) * size : Number(after);
  return list.slice(from, from + size);
}

const pullUrl = (n: number): string => `https://github.com/${REPO}/pull/${n}`;

const GITHUB_READS: Record<string, (forge: FakeForge, args: Args) => unknown> = {
  get: (f) => ({
    number: f.pull.number, title: f.pull.title, body: f.pull.body, draft: f.pull.draft,
    state: f.pull.state === 'open' ? 'open' : 'closed', merged: f.pull.state === 'merged', html_url: pullUrl(f.pull.number),
    head: { ref: f.pull.branch, sha: f.head(), repo: { full_name: REPO } }, base: { ref: f.pull.base ?? 'main' }, updated_at: 'then',
  }),
  get_check_runs: (f) => ({ total_count: f.checks.length, check_runs: f.checks.map((c) => ({ name: c.name, status: c.ok === undefined ? 'queued' : 'completed', ...(c.ok === undefined ? {} : { conclusion: c.ok ? 'success' : 'failure' }) })) }),
  get_status: (f) => ({ sha: f.head(), total_count: 0, statuses: [] }),
  get_reviews: (f, a) => page(f.seen(), a).map((r) => ({ id: r.id, state: r.state, body: r.body, html_url: `${pullUrl(f.pull.number)}#pullrequestreview-${r.id}`, user: { login: r.author }, commit_id: r.commit })),
  get_review_comments: (f, a) => {
    const threads = f.seen().filter((r) => f.showsPending || r.state !== 'PENDING').flatMap((r) => r.comments).map((c) => ({
      is_resolved: false,
      comments: [{ body: c.body, path: c.path, line: c.line, author: c.author, html_url: `${pullUrl(f.pull.number)}#discussion_r${c.id}` }],
    }));
    return { review_threads: page(threads, a), totalCount: threads.length };
  },
};

const GITHUB: Record<string, Tool> = {
  create_pull_request: (f, a) => {
    const { number: n } = f.open({ title: text(a.title), body: text(a.body), branch: text(a.head), draft: a.draft === true });
    return { id: '9001', url: pullUrl(n) };
  },
  update_pull_request_body: (f, a) => {
    f.pull.body = text(a.body);
    return { url: pullUrl(f.pull.number) };
  },
  create_pull_request_review: (f, a) => {
    f.startReview().commit = text(a.commitID);
    return 'pending pull request created';
  },
  add_pull_request_review_comment: (f, a) => {
    if (!f.pending()) throw new ForgeRefusal('No pending review found for the viewer');
    f.comment(f.me, { path: text(a.path), ...(a.line === undefined ? {} : { line: number(a.line)! }), body: text(a.body) });
    return 'pull request review comment successfully added to pending review';
  },
  submit_pending_pull_request_review: (f, a) => {
    const review = f.pending();
    if (!review) throw new ForgeRefusal('No pending review found for the viewer');
    Object.assign(review, { state: 'COMMENTED', body: text(a.body) });
    return 'pending pull request review successfully submitted';
  },
  // An answer is published at once, and is a comment of the token's owner like any other.
  add_issue_comment: (f, a) => ({ id: String(f.say(text(a.body))), html_url: `${pullUrl(f.pull.number)}#issuecomment` }),
  add_reply_to_pull_request_comment: (f, a) => ({ id: f.reply(Number(a.commentId), text(a.body)).id, in_reply_to: a.commentId }),
  merge_pull_request: (f, a) => {
    f.merge(text(a.expectedHeadSha));
    return { merged: true };
  },
  pull_request_read: (f, a) => GITHUB_READS[text(a.method)]!(f, a),
};

/** What GitHub's server answers to a call, as text. */
export function githubAnswer(forge: FakeForge, tool: string, args: Args): string {
  const value = GITHUB[tool]!(forge, args);
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** What the server of the Acme Forge answers to a call, as text. */
export const acmeAnswer = (forge: FakeForge, tool: string, args: Args): string => JSON.stringify(ACME[tool]!(forge, args));

const ACME: Record<string, Tool> = {
  new_change: (f, a) => ({ id: f.open({ title: text(a.name), body: text(a.text), branch: text(a.from), draft: a.is_draft === true }).number }),
  set_change_text: (f, a) => {
    f.pull.body = text(a.text);
    return { id: f.pull.number };
  },
  merge_change: (f, a) => {
    f.merge(text(a.commit));
    return { ok: true };
  },
  post_review: (f, a) => {
    const comments = ((a.notes ?? []) as Args[]).map((n): Comment => ({ id: f.id(), author: f.me, path: text(n.file), line: number(n.last), body: text(n.text) }));
    f.reviews.push({ id: f.id(), author: f.me, state: 'COMMENTED', body: text(a.summary), commit: text(a.commit), comments });
    return { ok: true };
  },
  get_change: (f) => ({
    id: f.pull.number, web_url: `https://forge.acme.example/c/${f.pull.number}`, title: f.pull.title, body: f.pull.body,
    state: f.pull.state === 'open' ? 'opened' : f.pull.state, is_draft: f.pull.draft, source: { branch: f.pull.branch, sha: f.head() }, target: { branch: f.pull.base ?? 'main' },
  }),
  get_change_builds: (f) => ({ count: f.checks.length, builds: f.checks.map((c) => ({ name: c.name, sha: f.head(), status: c.ok === undefined ? 'running' : c.ok ? 'ok' : 'failed' })) }),
  say_in_change: (f, a) => ({ id: f.say(text(a.text)) }),
  answer_note: (f, a) => ({ id: f.reply(Number(a.note), text(a.text)).id }),
  get_change_notes: (f) => {
    const notes = f.seen().flatMap((r) => r.comments);
    return { count: notes.length, notes: notes.map((c) => ({ id: c.id, link: `https://forge.acme.example/n/${c.id}`, file: c.path, line: c.line, by: c.author, text: c.body })) };
  },
  get_change_reviews: (f) => f.seen().map((r) => ({ id: `r${r.id}`, link: `https://forge.acme.example/r/${r.id}`, user: { name: r.author }, commit: r.commit, text: r.body })),
};

interface Options {
  adapter?: ForgeAdapter;
  session?: string;
}

export class ForgePlant {
  readonly forge = new FakeForge();
  /** The diff the board gets from git, or its error. */
  diff = 'diff --git a/src/login.ts b/src/login.ts\n--- a/src/login.ts\n+++ b/src/login.ts\n@@ -40,2 +40,4 @@\n const a = 1;\n+const b = 2;\n+const c = 3;\n const d = 4;\n';
  pushFails: string | undefined;
  /** The parent of each commit, and where the person's copy is. */
  private readonly parents = new Map<string, string>();
  private tip = sha('base');
  session: string;
  private clock = Date.parse('2026-12-24T12:00:00.000Z');

  private constructor(readonly store: BoardStore, readonly manifest: Manifest, readonly adapter: ForgeAdapter, options: Options) {
    this.session = options.session ?? 'session-1';
  }

  static async open(t: Parameters<typeof tempDir>[0], options: Options = {}): Promise<ForgePlant> {
    const adapter = options.adapter ?? githubForge();
    return new ForgePlant(await BoardStore.open(await tempDir(t), 'exemplo'), forgeManifest(adapter), adapter, options);
  }

  /** What git answers: a commit it does not have is in the history of none. */
  private readonly contains: ContainsCommit = async (commit, other) => {
    let at: string | undefined = commit;
    while (at !== undefined && at !== other) at = this.parents.get(at);
    return at === other;
  };

  /** Someone pushed a commit made on another one. */
  pushedOnTopOf(commit: string, parent: string): void {
    this.parents.set(commit, parent);
  }

  /** Each thing that happens is a second after the last one. */
  now(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  batch(station: string, lote: string, issue = 'DEMO-1'): Promise<BatchResult> {
    const diff: DiffReader = () => Promise.resolve(this.diff);
    return recordBatch(this.store, this.manifest, { station, issue, lote, at: this.now() }, { diff, contains: this.contains });
  }

  async item(id = 'jira-DEMO-1'): Promise<Item> {
    return (await this.store.readItem<Item>(id))!;
  }

  async code(): Promise<ItemCode> {
    return (await this.item()).code!;
  }

  /** The write of an operation in the forge: the last one, or the one at a position. */
  async write(op: string, target = 'code'): Promise<TargetWrite> {
    return (await this.item()).writes.filter((w) => w.op === op).at(-1)!.targets[target]!;
  }

  /** A commit goes on top of where the person's copy is. */
  private committed(commit: string): string {
    this.parents.set(commit, this.tip);
    this.tip = commit;
    return commit;
  }

  private git(tool: string, args: Args): unknown {
    const branch = BRANCH;
    if (tool === 'start_branch') {
      this.tip = this.forge.heads.get(branch) ?? sha('base');
      return { branch, base: 'main', baseCommit: sha('base'), resumed: false };
    }
    if (tool === 'commit') return { branch, commit: this.committed(sha(text(args.message))), subject: text(args.message), added: [], suspects: [] };
    if (tool === 'branch_status') return { branch, base: 'main', baseCommit: sha('base'), checkedOut: true, tip: this.forge.heads.get(branch) ?? null, ahead: 0, remote: this.forge.heads.get(branch) ?? null, clean: true };
    if (this.pushFails !== undefined) throw new ForgeRefusal(this.pushFails);
    const previous = this.forge.heads.get(branch) ?? null;
    this.forge.heads.set(branch, text(args.commit));
    return { branch, commit: args.commit, previous };
  }

  private answer(tool: string, args: Args): unknown {
    const [, server, name = ''] = /^mcp__(.+?)__(.+)$/.exec(tool)!;
    if (server === GIT_SERVER) return this.git(name, args);
    const tools = this.adapter.type === 'acme-forge' ? ACME : GITHUB;
    return tools[name]!(this.forge, args);
  }

  /** Runs a call and gives its result to the board, as the provider's hook does. */
  async call(tool: string, args: Args): Promise<ResultOutcome> {
    const base = { tool_name: tool, tool_input: args, session_id: this.session };
    try {
      const value = this.answer(tool, args);
      if (this.forge.loseAnswer) {
        this.forge.loseAnswer = false;
        throw new ForgeRefusal('Request timed out');
      }
      const response = [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }];
      return await recordResult(this.store, this.manifest, { hook_event_name: 'PostToolUse', ...base, tool_response: response }, this.now(), this.contains);
    } catch (e) {
      if (!(e instanceof ForgeRefusal)) throw e;
      return recordResult(this.store, this.manifest, { hook_event_name: 'PostToolUseFailure', ...base, error: e.message }, this.now(), this.contains);
    }
  }

  /** The stamp the hook puts in the call: in the station's block, or at the end of the text. */
  stamped(tool: string, args: Args, station: string): Args {
    const { textField, args: rules } = (this.manifest.targets.code as ManifestForgeTarget).writeTools[tool]!;
    if (textField === undefined) return args;
    const stamp = this.adapter.formatStamp(`fábrica exemplo · estação ${station} · aval: board`);
    const value = text(args[textField]);
    return { ...args, [textField]: rules[textField] === 'block' ? stampBlock(value, station, stamp) : `${value}${stamp}` };
  }

  /** The call the board has ready for the item's last write of an operation, stamped and made. */
  async send(call: { tool: string; args: Args }, station: string): Promise<ResultOutcome> {
    return this.call(call.tool, this.stamped(call.tool, call.args, station));
  }

  read(method: string, more: Args = {}): Promise<ResultOutcome> {
    const list = ['get_check_runs', 'get_reviews', 'get_review_comments'].includes(method) ? { perPage: 100 } : {};
    return this.call(forgeToolName('pull_request_read'), { method, owner: 'example-org', repo: 'app', pullNumber: this.forge.pull.number, ...list, ...more });
  }

  readAcme(tool: string): Promise<ResultOutcome> {
    return this.call(forgeToolName(tool), { repository: REPO, change: this.forge.pull.number });
  }

  /** The two reads a review waits for. */
  async readReviews(): Promise<void> {
    await this.read('get_reviews');
    await this.read('get_review_comments');
  }

  async commit(name: string, station = 'implement'): Promise<string> {
    await this.call(git('commit'), { issue: 'DEMO-1', station, message: name, paths: ['src/login.ts'] });
    return sha(name);
  }

  push(commit: string): Promise<ResultOutcome> {
    return this.call(git('push_branch'), { issue: 'DEMO-1', commit });
  }

  /** The branch, a commit and its pull request, all through the board. */
  async delivered(name = 'first'): Promise<string> {
    await this.call(git('start_branch'), { issue: 'DEMO-1' });
    const commit = await this.commit(name);
    const { calls } = await this.batch('implement', openLote(commit));
    await this.push(commit);
    await this.send(calls[0]!, 'implement');
    await this.call(...this.pullRead());
    return commit;
  }

  pullRead(): [string, Args] {
    if (this.adapter.type === 'acme-forge') return [forgeToolName('get_change'), { repository: REPO, change: this.forge.pull.number }];
    return [forgeToolName('pull_request_read'), { method: 'get', owner: 'example-org', repo: 'app', pullNumber: this.forge.pull.number }];
  }
}

export const openLote = (commit: string, words = 'Trims the value.'): string => `<write op="open_pull_request" issue="DEMO-1" commit="${commit}"><field name="summary">Accept a pasted email</field><field name="description"><p>${words}</p></field></write>`;
export const updateLote = (commit: string, words = 'Now with a test.'): string => `<write op="update_pull_request" issue="DEMO-1" commit="${commit}"><field name="description"><p>${words}</p></field></write>`;

export const finding = (id: string, severity: string, place = '', title = `Finding ${id}`): string => `<finding id="${id}" severity="${severity}" ${place}><field name="summary">${title}</field><field name="comment"><p>Text of ${id}.</p></field></finding>`;
export const reviewLote = (commit: string, findings: string[] = [], verdict = '<p>Read it all.</p>'): string => `<write op="submit_review" issue="DEMO-1" commit="${commit}"><field name="comment">${verdict}</field>${findings.join('')}</write>`;
