// Deploys a CR's worktree somewhere testable — a repo-configured command run
// against the slot `derivePreviewSlot` already resolved (preview-deploy plan,
// Phase 1). A new infrastructure concern (arbitrary subprocess/network
// execution), so it lives behind a port — the `preview_deploy` system handler
// calls it; the concrete `ChildProcessPreviewDeployer` owns the ssh/execFile
// work. Mirrors `VerificationRunner.port.ts`.
//
// Narrow on purpose: `deploy()` returns deploy FACTS only, never a decision —
// `integration_review` and the closer read this record, but the port itself
// has nothing to say about whether the change should integrate.

import type { PreviewSlot } from '../domain/preview-slot.js';

export interface PreviewDeployOptions {
  // Resolved by `derivePreviewSlot` before this is ever built — the port
  // never computes its own naming.
  slot: PreviewSlot;
  // Argv (execFile, no shell). Never empty.
  command: string[];
  // Clamped by the caller to the activity's attempt timeout.
  timeoutMs?: number;
  // Repo-configured overrides from `_rogo/deploy.yaml`'s `env` key
  // (e.g. PREVIEW_SSH_HOST, PREVIEW_URL_HOST).
  env?: Record<string, string>;
  // CR facts every deploy command receives as env, told rather than sniffed:
  // ROGO_CR_NUMBER, ROGO_CR_SLUG, ROGO_BRANCH, ROGO_REPO_NAME — plus the slot
  // (ROGO_PREVIEW_PORT, ROGO_PREVIEW_CONTAINER) and the ownership values a
  // preview labels its Docker objects with: ROGO_STACK (this stack's compose
  // project), ROGO_CR_ID and ROGO_REPO_ID (the CR's and repository's UUIDs,
  // resolved by the adapter; absent when it cannot prove the owner).
  // ROGO_STACK, ROGO_CR_NUMBER, ROGO_CR_ID and ROGO_REPO_ID are set after
  // `env`, so a repo cannot override them — and so is ROGO_PREVIEW_REPO_ENV,
  // the space-separated keys of `env` (the names a deploy script may hand
  // into its container).
  crFacts: {
    crNumber: number;
    crSlug: string;
    branch: string;
    repoName: string;
  };
}

export interface PreviewDeployResult {
  // Parsed from the command's last `PREVIEW_URL=<url>` stdout line. null when
  // the command printed no such line — a failure the handler reports with a
  // reason, never guessed at.
  previewUrl: string | null;
  // Set when this deployer chose not to run the command at all. Absent for
  // `ChildProcessPreviewDeployer` today (the handler skips before calling the
  // port when `_rogo/deploy.yaml` is absent) — reserved for a future deployer
  // with its own skip condition.
  skipped?: string;
  command: string;
  exitCode: number;
  outputTail: string;
}

// What a `stop` run did — facts only, like a deploy's.
export interface PreviewStopResult {
  command: string;
  exitCode: number;
  outputTail: string;
}

export interface AfterMergeResult {
  command: string;
  exitCode: number;
  outputTail: string;
}

export interface IPreviewDeployer {
  deploy(worktreePath: string, opts: PreviewDeployOptions): Promise<PreviewDeployResult>;
  // Runs the repo's `stop` (`opts.command`) with the same cwd, slot and env a
  // deploy gets, so it can find what the deploy started (repo-targets-and-
  // rogo-preview plan, Phase 3). A non-zero exit is a result, not a throw.
  stop(worktreePath: string, opts: PreviewDeployOptions): Promise<PreviewStopResult>;
  afterMerge(worktreePath: string, opts: PreviewDeployOptions): Promise<AfterMergeResult>;
}

let _impl: IPreviewDeployer | undefined;

export function registerPreviewDeployer(impl: IPreviewDeployer): void {
  _impl = impl;
}

export function getPreviewDeployer(): IPreviewDeployer {
  if (!_impl) {
    throw new Error('IPreviewDeployer not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPreviewDeployer(): void {
  _impl = undefined;
}
