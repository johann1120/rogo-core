// Lands a CR's feature branch on its target branch. `cr_closer` is
// host-agnostic (P8-D5): it depends only on this port and never imports
// Octokit or branches on the repo host. A single IIntegratorResolver arm
// decides the host (OCP — a new host is a new adapter + one resolver arm,
// no cr_closer change). Substitutable adapters (LSP): LocalGitIntegrator,
// GitHubIntegrator.

import type { GitPushRetryPolicy } from '../../../shared/core/ports/GitService.port.js';

import type { IPullRequestReader } from './PullRequestReader.port.js';

export interface GitIntegrationLimits {
  push: GitPushRetryPolicy;
  mergeAttempts: number;
  mergeBackoffMs: number;
}

export interface IntegrateParams {
  // The change request being landed: the integrator's lines run in its frame.
  changeRequestId: string;
  repoId: string;
  repoUrl: string;
  featureBranch: string;
  targetBranch: string;
  // The pull request's title and body (`landingTitle`, the requester's words).
  title: string;
  body: string;
  // What the one landing commit says (`landingCommitMessage`): the change request's number and
  // title, and one line per phase that changed something (`landingPhaseSummaries`) — none when no
  // phase committed. The integrator adds the pull request, when its host has one.
  crNumber: number;
  crTitle: string;
  phaseSummaries: readonly string[];
  // Whether landing the branch is this CR's job. `true` is the real-world
  // path: integration was approved, so the change lands on the target branch.
  // `false` stops at the deliverable — the branch is pushed and (on hosts
  // with PRs) a PR is opened, but nothing is merged. A cr:test run sets it
  // false so the same scenario can be run over and over against a repository
  // it never mutates. Required, never defaulted: whether a run writes to the
  // target branch is stated by the caller, not inferred.
  merge: boolean;
  // The owning CR's frozen policy, forwarded to every push and merge retry.
  limits: GitIntegrationLimits;
}

export interface IntegrateResult {
  // false when nothing was merged (no changes, or auto-merge blocked).
  merged: boolean;
  // null for hosts without a PR concept (local file repos).
  prUrl: string | null;
  // The one commit the change request landed as (a squash), when a merge happened.
  mergeSha: string | null;
  // Human-readable note for non-fatal outcomes (e.g. 'no changes to
  // integrate', 'PR left open — branch protection').
  note?: string;
}

export interface IChangeIntegrator {
  integrate(params: IntegrateParams): Promise<IntegrateResult>;
}

// The ONLY place the host is decided: what lands a branch, and what reads its pull request and
// checks (_plans/cr-assist-tool-limits.md, 5.3).
export interface IIntegratorResolver {
  forRepo(repoUrl: string): IChangeIntegrator;
  pullRequestsFor(repoUrl: string): IPullRequestReader;
}

let _impl: IIntegratorResolver | undefined;

export function registerIntegratorResolver(impl: IIntegratorResolver): void {
  _impl = impl;
}

export function getIntegratorResolver(): IIntegratorResolver {
  if (!_impl) {
    throw new Error('IIntegratorResolver not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetIntegratorResolver(): void {
  _impl = undefined;
}
