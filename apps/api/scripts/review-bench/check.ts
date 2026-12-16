// What a candidate check is to the review bench (_plans/design-review-rework/verified-review-cycle.md
// 0.3): one module that exports a `BenchCheck`, registered by name in `registry.ts`. The runner
// hands it one design at a time — the delivered files, the base SHA checked out, and, for a check
// of claims, the claims of the mode being scored — and it answers with a verdict per item it
// judged. Scoring is the bench's (`score.ts`), never the check's: a check only says what it
// flagged, so every check is scored by the same rule.
//
//   targets 'obligations'  it judges the delivery's obligation answers (`<documentId>#<n>`);
//                          a finding is caught when its `obligation` is flagged
//   targets 'claims'       it judges claims (`claim.id`), run once per claim source: the labelled
//                          claims of 0.2, and the claims the doer actually wrote (Phase 1 on) —
//                          and, for a check that `readsEvery`, once more on the labelled claims
//                          with every one sent to reading (`read_all`), whatever the deterministic
//                          check says of it: what gives each claim kind a reading score of its own
//
// A later phase adds a check by writing its module and one registry line: `claims-deterministic`
// (2.4), `claims-verified` (3.7).

import type { BenchClaim, CorpusDesign } from './corpus.js';
import type { RepoHistory } from './worktrees.js';

// flagged      the check refuses or disputes the item (what "caught" is read from)
// clear        the check passed it
// not_checked  the check could not judge it (a read that failed, a judge that could not answer)
export type ItemVerdict = 'flagged' | 'clear' | 'not_checked';

export interface CheckedItem {
  kind: 'obligation' | 'claim';
  // `<documentId>#<n>` for an obligation, the claim's id for a claim.
  id: string;
  verdict: ItemVerdict;
  // The check's own finer word, where it has one (a judge's `supports | contradicts |
  // unsupported`, a gate's rule codes): what the flip rate compares when present.
  call?: string;
  // Why, in a line: the rule's codes, the judge's sentence.
  detail?: string;
}

export interface CheckUsage {
  inputTokens: number;
  outputTokens: number;
  // Null: no call reported a cost.
  costUsd: number | null;
  // Model calls made.
  calls: number;
}

export interface DesignCheckResult {
  items: CheckedItem[];
  // Refusals that name no item (a structural rule of the doer's gate): reported, not scored.
  refusals: { code: string; reason: string }[];
  // Null: the check made no model call.
  usage: CheckUsage | null;
  notes: string[];
}

// Where the claims a run judges come from: the hand-checked claims of 0.2, or the ones the doer
// wrote on its delivery. A check of obligations runs once, with neither.
export type ClaimSource = 'labelled' | 'doer';

export interface DesignInput {
  design: CorpusDesign;
  // The design's base SHA, checked out: what its claims are checked against.
  worktree: string;
  designMarkdown: string;
  result: Record<string, unknown>;
  // The claims of this run's source; `[]` for a check of obligations.
  claims: readonly BenchClaim[];
  claimSource: ClaimSource | null;
  // The `read_all` mode: every claim is sent to reading, whatever the deterministic check says of
  // it. False in every other mode (a check that reads routes as the submit does).
  readEvery: boolean;
  // A file as it stood at the commit the delivered files were taken from (`design.commit`), or
  // null when it is not there — what the CR folder held then (its `documents-profile.json`).
  readAtCommit(relPath: string): Promise<string | null>;
  // The repository's history, for what the change request held before this delivery (its
  // high-level design, its area list, the review round a revise answers).
  history: RepoHistory;
  signal?: AbortSignal;
}

// One check, opened for a bench run: what it needs set up once (ports, a model's wiring) is set
// up by `open` and taken down by `close`.
export interface OpenCheck {
  run: (input: DesignInput) => Promise<DesignCheckResult>;
  close: () => Promise<void>;
}

export interface BenchCheck {
  name: string;
  description: string;
  targets: 'obligations' | 'claims';
  // A check of claims that reads them: also run in the `read_all` mode (head comment).
  readsEvery?: boolean;
  open: () => Promise<OpenCheck>;
}

/** An opened check with nothing to set up or take down. */
export function stateless(run: OpenCheck['run']): OpenCheck {
  return {
    run,
    close: () => Promise.resolve(),
  };
}
