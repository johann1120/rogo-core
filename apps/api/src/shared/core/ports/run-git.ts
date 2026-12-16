// A run's git reads (model-step-tools 4.1): one repository's refs and paths, bound to a change
// request's clone and worktree — what the git tools (`shared/features/agent-tools/git.ts`) answer
// from, in place of a model's own `git diff`, `git show` and `git log`. Refs and paths only: what
// a scope means (the change request's base, the running phase's start, the tree last reviewed) is
// the change request's (`change-requests/core/scope/cr-changes.ts`), never this.

import type { ChangedFile, CommitRange, FileDiff, IGitService } from './GitService.port.js';

export interface RunGitReads {
  // The files changed between `from` and `to`; `to === null` is the working tree, untracked
  // files included.
  readonly changedFiles: (from: string, to: string | null) => Promise<ChangedFile[]>;
  // One file's unified diff over the same range.
  readonly fileDiff: (from: string, to: string | null, path: string) => Promise<FileDiff>;
  // One file's content at `ref`; null when it is not there.
  readonly fileAt: (ref: string, path: string) => Promise<string | null>;
  // The commits after `from` up to `to`, newest first, at most `limit`.
  readonly history: (from: string, to: string, limit: number) => Promise<CommitRange>;
  // One commit's parent; null for a root commit or a sha the clone does not have.
  readonly parentOf: (sha: string) => Promise<string | null>;
  // One file of the working tree; null when it is not there.
  readonly readWorking: (path: string) => Promise<string | null>;
}

/** The git service bound to one change request's repository and worktree. */
export function runGitReadsOf(
  git: Pick<
    IGitService,
    'changedFiles' | 'fileDiff' | 'readFileAtSha' | 'logRange' | 'commitParent' | 'readFile'
  >,
  repositoryId: string,
  changeRequestId: string,
): RunGitReads {
  return {
    changedFiles: (from, to) => git.changedFiles(repositoryId, changeRequestId, from, to),
    fileDiff: (from, to, path) => git.fileDiff(repositoryId, changeRequestId, from, to, path),
    fileAt: (ref, path) => git.readFileAtSha(repositoryId, ref, path),
    history: (from, to, limit) => git.logRange(repositoryId, from, to, limit),
    parentOf: (sha) => git.commitParent(repositoryId, sha),
    readWorking: (path) => git.readFile(repositoryId, changeRequestId, path),
  };
}

// The ranges a git tool can be asked for by name (4.2), each resolved by the change request:
//   cr                 the whole change, against its base (`changeBaseOf`)
//   phase              the running phase, against its start
//   since_review       since the tree the last review judged
//   target_since_base  what landed on the target branch since the change's base
export const RUN_SCOPES = ['cr', 'phase', 'since_review', 'target_since_base'] as const;
export type RunScope = (typeof RUN_SCOPES)[number];

export interface ScopeRange {
  readonly from: string;
  // Null: the working tree.
  readonly to: string | null;
}

// What a run hands the git tools: its reads, and its scopes resolved to refs.
export interface GitRunFacts {
  readonly git?: RunGitReads;
  // One file of the run's working tree — a change request's worktree, or a feature run's
  // workspace (an intake's checkouts) — null when it is not there.
  readonly readWorking?: (path: string) => Promise<string | null>;
  // The working tree's files, repo-relative, `.gitignore` honoured (model-step-tools 5.6).
  readonly listWorking?: () => Promise<readonly string[]>;
  readonly resolveScope?: (scope: RunScope) => Promise<ScopeRange>;
  readonly responseLimit?: import('../../../agent-execution/core/ports/session-tools.js').SessionToolResponseLimit;
}
