import type { CheckState } from '../tracker/declarative/forge-reads.js';
import type { ReviewStep } from '../tracker/declarative/forge-spec.js';
import type { ManifestWriteTool } from './manifest.js';

/**
 * The types of a forge on the board and in the manifest (spec 009, data-model.md and contracts/board.md).
 * Only the shapes, shared by the parts that fill and read them: nothing writes them yet.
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

/** A review the factory published; one only read in the forge never enters here. */
export interface ItemReview extends ByStation {
  route?: string;
  url?: string;
  findings: ItemFinding[];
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
  remote?: { sha: string; at: string };
  pullRequest?: ItemPullRequest;
  checks?: ItemChecks;
  reviews: ItemReview[];
  openReview?: OpenReview;
  threads: ItemThread[];
}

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
  /** The names of the key variables of every target: `factory-repo` keeps them from git, and looks for their values. */
  keyVariables: string[];
  /** The template of an item's branch, with `{key}`. */
  branch: string;
  remotes: string[];
  impact?: { low?: string[]; medium?: string[]; high?: string[] };
  pipelines: string[];
  ci: string[];
  shell?: { program: string; reads: string[] };
  otherServerPattern?: string;
  readToolPattern: string;
  /** Operation → tool (full name); a review by steps has one per step (`submit_review.open`). */
  ops: Record<string, string>;
  /** Tool (full name), of the forge's server and of `gitServer` → how the hook checks and stamps it. */
  writeTools: Record<string, ManifestWriteTool>;
  stampFormat: string;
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
