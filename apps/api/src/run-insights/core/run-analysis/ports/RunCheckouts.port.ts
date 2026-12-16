// Read-only checkouts of a record's code for a model analysis
// (_plans/cr-retro/run-analysis-service.md, 6.2): the record's bundles fetched into the
// repository's bare clone in attempt order, and a detached, read-only worktree at the CR's last
// head, under `$DATA_DIR/worktrees/run-analysis/<analysisId>/`. Released when the analysis ends;
// a sweep removes what a crash left.

import type { LookOnlyCopyAccess } from '../../../../models/core/domain/subscriptions/look-only-copy.js';

export interface CheckoutPlan {
  repositoryId: string;
  // The folder's name under the analysis's root.
  name: string;
  // The commit to check out; null fetches the bundles only.
  head: string | null;
  // The record's code bundles, in the order the attempts ran: each one's prerequisites are the
  // clone's or an earlier bundle's.
  bundles: Uint8Array[];
}

export interface PreparedCheckout {
  repositoryId: string;
  name: string;
  path: string;
  head: string | null;
  // Why the folder holds no code, when it does not (a bundle the clone could not take).
  problem: string | null;
}

export interface PreparedRunCheckouts {
  root: string;
  dirs: PreparedCheckout[];
}

export interface RunCheckouts {
  prepare(analysisId: string, plans: readonly CheckoutPlan[]): Promise<PreparedRunCheckouts>;
  release(analysisId: string): Promise<void>;
  // A throwaway, writable copy of the analysis's checkouts, for a `checked` link (Codex): the
  // gate opens one per link that runs and removes it after.
  lookOnlyCopy(analysisId: string): LookOnlyCopyAccess;
  // The files at a commit in the repository's clone; null when the commit is not there.
  files(repositoryId: string, sha: string): Promise<ReadonlySet<string> | null>;
  // `git diff from..to [-- path]`; `from` defaults to `to`'s first parent.
  diff(
    repositoryId: string,
    range: { fromSha?: string; toSha: string; path?: string },
  ): Promise<string>;
  // Removes every analysis's checkouts but the open ones'; returns the ids removed.
  sweep(openAnalysisIds: readonly string[]): Promise<string[]>;
}
