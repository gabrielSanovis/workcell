import type { ChecksRead, CheckState } from '../tracker/declarative/forge-reads.js';
import type { ReviewStep } from '../tracker/declarative/forge-spec.js';
import type { ManifestWriteTool } from './manifest.js';

/**
 * The types of a forge on the board and in the manifest (spec 009, data-model.md and contracts/board.md).
 * Only the shapes, shared by the parts that fill and read them.
 */

/** Who did it: `session` is the one the provider gives to the hook (009 FR-030). */
export interface ByStation {
  sha: string;
  at: string;
  station: string;
  session: string;
}

export interface ItemPullRequest {
  number: number;
  url: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  /** Where it goes; absent in one read by an engine before the merge conditions. */
  base?: string;
  headSha: string;
  title: string;
  body: string;
  updated?: string;
  readAt: string;
}

export interface ItemChecks {
  /** Only when it is known which commit they are of. */
  sha?: string;
  state: CheckState;
  failing: string[];
  readAt: string;
}

export type Severity = 'high' | 'medium' | 'low';

export interface ItemFinding {
  id: string;
  severity: Severity;
  path?: string;
  line?: number;
  comment?: string;
  url?: string;
}

/**
 * How a review was published: by the station that wrote its batch, in the same session; from a copy of a
 * conversation; by a subagent; or with a batch of another session. Only the first one counts for a merge.
 */
export type ReviewOrigin = 'station' | 'fork' | 'subagent' | 'other-batch';

/** A review the factory published; one only read in the forge never enters here. */
export interface ItemReview extends ByStation {
  /** Its number in the forge, when the board read it. */
  id?: string;
  route?: string;
  url?: string;
  /** Absent when it is not known. */
  origin?: ReviewOrigin;
  findings: ItemFinding[];
}

/** A report a station published as a comment of the pull request (#92), about the commit it read. */
export interface ItemReport extends ByStation {
  /** The way back it ends with. */
  route?: string;
}

/** A review being published by steps. */
export interface OpenReview {
  /** The identity of the write it belongs to. */
  write: string;
  sha: string;
  /** The number of the pending review in the forge, from a read after `open`. */
  id?: string;
  /** `open`, `comment:<finding>` and `submit`, as each one goes through. */
  done: string[];
  /** The owner of the pending review, which is the token's: a comment of theirs may enter it. */
  author?: string;
  openedAt: string;
  /** The last step tried: a read that has to come after it is later than this. */
  at: string;
  /** The comments the pull request had before `open`; absent when the board did not have all of them. */
  before?: string[];
  /** The last step failed, and may have gone through all the same: its key, and the text that was sent. */
  unsure?: { key: string; text: string };
}

/**
 * A read of a list of the pull request, of one page or of several in a row; `at` is the first one.
 * `usable`: all the pages were read. `complete`: and everything in them could be read, so that what is not
 * there does not exist.
 */
export interface ListReadInfo {
  at: string;
  complete: boolean;
  usable: boolean;
  /** Until the last page comes: what the ones before it had. */
  pages?: { number: number; keys: string[]; items: string[]; total?: number; readable: boolean };
}

/** A pending review the forge showed: it only shows one to its owner, so it is the token's. */
export interface PendingReview {
  id: string;
  url?: string;
  author?: string;
}

/** A read of checks, before it is known to be of the head: `head` is the one the board had then. */
export interface StoredChecks extends ChecksRead {
  at: string;
  head: string;
}

export interface ItemThread {
  comment: string;
  path?: string;
  line?: number;
  author?: string;
  resolved: boolean;
  url: string;
}

/** `item.code`: what the item has in the repository and in the forge. */
export interface ItemCode {
  target: string;
  branch: string;
  base: string;
  baseCommit: string;
  commits: (ByStation & { subject: string })[];
  deliveries: ByStation[];
  /** What the item's branch has on the remote. */
  remote?: {
    sha: string;
    at: string;
    /** The commits git said have this one in their history: they are ahead of the remote, whoever pushed it. */
    in?: string[];
  };
  pullRequest?: ItemPullRequest;
  checks?: ItemChecks;
  reviews: ItemReview[];
  /** Absent until the first one. */
  reports?: ItemReport[];
  openReview?: OpenReview;
  threads: ItemThread[];
  /** The last answer of the factory to a comment: the comments read before it do not have it. */
  repliedAt?: string;
  reviewsRead?: ListReadInfo & { pending?: PendingReview };
  threadsRead?: ListReadInfo;
  /** The last read of each role the state of the checks comes from. */
  checksRead?: Partial<Record<'checks' | 'statuses', StoredChecks>>;
}

/** Why an open write does not go out although its call is ready (contracts/board.md, contracts/review.md). */
export type HoldCode = 'stale-pull-request' | 'review-in-progress' | 'pending-review-exists' | 'pending-review-changed' | 'push-failed';

/** The pull request a write was built on: a later read that is not this one makes the write stale. */
export interface BasedOn {
  number: number;
  readAt: string;
  headSha: string;
  state: ItemPullRequest['state'];
  /** Hash of the body, with the line ends normalized. */
  body: string;
}

/** One call of a review published by steps, as `record_batch` built it. */
export interface StepCall {
  /** The key of `openReview.done`. */
  key: string;
  step: ReviewStep;
  finding?: string;
  tool: string;
  args: Record<string, unknown>;
}

/** A finding of a write on the board; `placed` when it is a comment on the diff. */
export interface WriteFinding extends BatchFinding {
  summary: string;
  placed: boolean;
}

/** The values of a product's place in a forge (`products.<p>.lives.<forge>.pullRequest`). */
export type ForgePlace = 'draft' | 'ready' | 'description' | 'review' | 'comment' | 'merged';

/** An enabled target of kind `forge` in the manifest (`targets.<name>`). */
export interface ManifestForgeTarget {
  kind: 'forge';
  type: string;
  displayName: string;
  mcpServer: string;
  mcpUrl?: string;
  /** The engine's server for git. */
  gitServer: string;
  repository: string;
  base: string;
  /** The variable with the key of the forge's server, never the value. */
  keyEnv?: string;
  /** The names of the key variables of every target: `factory-repo` keeps them from git, and looks for their values. */
  keyVariables: string[];
  /** `false`: the hook leaves the variables in the shell commands (the plant's `hideKeys`). git never gets them. */
  hideKeys?: false;
  /** The template of an item's branch, with `{key}`. */
  branch: string;
  remotes: string[];
  impact?: { low?: string[]; medium?: string[]; high?: string[] };
  pipelines: string[];
  ci: string[];
  shell?: { program: string; reads: string[] };
  /** The commands that write to the tracker by another path (its adapter's `shellDenied`): the hook reads the shell only in a plant with a forge. */
  shellDenied?: string[];
  otherServerPattern?: string;
  readToolPattern: string;
  /** Operation → tool (full name); a review by steps has one per step (`submit_review.open`). */
  ops: Record<string, string>;
  /** Tool (full name), of the forge's server and of `gitServer` → how the hook checks and stamps it. */
  writeTools: Record<string, ManifestWriteTool>;
  stampFormat: string;
  /** Preset product → how it lives in the pull request: the item's state moves by it. */
  places?: Record<string, ForgePlace>;
}

/** The place of a finding in a batch (`<finding>`), before the converters. */
export interface BatchFinding {
  id: string;
  severity: Severity;
  path?: string;
  line?: number;
  startLine?: number;
  side?: 'new' | 'old';
}

/** A key of `openReview.done`. */
export const stepDone = (step: ReviewStep, finding?: string): string => (finding === undefined ? step : `${step}:${finding}`);
