// Which change request a merge made on the host is
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, "Merge seen"): a pull request a
// person merged on GitHub is recorded by no closer, so the merge commit is named by what it says
// of itself — the pull request its subject names, matched to the CR's `pr_url`, or else the
// branch its second parent heads, matched to the CR's feature branch. Pure; the batch readers
// (`PrismaPipelineFacts`, the fakes) hand it the candidate change requests they read.

import type { HostMerge } from './facts.js';

export interface MergeableChangeRequest {
  id: string;
  prUrl: string | null;
  featureBranchName: string | null;
}

const PULL = /\/pull\/(\d+)\/?$/;

// The number of the pull request a URL names; null for none.
export function pullRequestOf(prUrl: string | null): number | null {
  const match = prUrl === null ? null : PULL.exec(prUrl);
  return match?.[1] === undefined ? null : Number(match[1]);
}

// Sha to change request id, each merge named once: by its pull request first, else by the
// first of its branches a change request is on.
export function nameHostMerges(
  merges: readonly HostMerge[],
  changeRequests: readonly MergeableChangeRequest[],
): Map<string, string> {
  const byPull = new Map<number, string>();
  const byBranch = new Map<string, string>();
  for (const cr of changeRequests) {
    const pull = pullRequestOf(cr.prUrl);
    if (pull !== null && !byPull.has(pull)) byPull.set(pull, cr.id);
    if (cr.featureBranchName !== null && !byBranch.has(cr.featureBranchName)) {
      byBranch.set(cr.featureBranchName, cr.id);
    }
  }
  const out = new Map<string, string>();
  for (const merge of merges) {
    const id =
      (merge.pullRequest === null ? undefined : byPull.get(merge.pullRequest)) ??
      merge.branches.map((branch) => byBranch.get(branch)).find((found) => found !== undefined);
    if (id !== undefined) out.set(merge.sha, id);
  }
  return out;
}
