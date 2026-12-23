import type { FindingHistoryRow } from '@rogo/api-schemas';
// Each cycling gate's checkpoints, as the snapshot serves them (verified-review-cycle 5.9) —
// `cr-page`. Mirrors `GateCheckpoints` in `apps/api/src/change-requests/core/domain/snapshot.ts`,
// built by the api's `snapshot-checkpoints.ts` with the review protocol's own checkpoint, diff and
// concern keys: the page draws them and never re-derives them.

/** One cycling gate's checkpoints in one run, oldest first. */
export interface GateCheckpoints {
  findingHistory?: FindingHistoryRow[];
  reconciliation?: string[];
  // The run its records are placed in; null for records from before run history.
  readonly runId: string | null;
  // The gate's step id as step keys carry it (phase-prefixed at a phase gate).
  readonly gateStepId: string;
  readonly phaseId: string | null;
  readonly producer: string;
  readonly checkpoints: readonly SnapshotCheckpoint[];
}

/** A part's value as the page shows it: its digest, and its value as text, cut by the api. */
export interface SnapshotPartState {
  readonly digest: string;
  readonly text: string;
  readonly truncated: boolean;
}

export interface SnapshotPartChange {
  readonly part: string;
  // Null: the part is not in that checkpoint (added / removed).
  readonly before: SnapshotPartState | null;
  readonly after: SnapshotPartState | null;
}

/** What changed from the checkpoint before. */
export interface SnapshotCheckpointDiff {
  readonly fromRecordId: string;
  readonly fromRound: number;
  readonly added: readonly SnapshotPartChange[];
  readonly changed: readonly SnapshotPartChange[];
  readonly removed: readonly SnapshotPartChange[];
  readonly unchanged: readonly string[];
  readonly claims: {
    readonly added: readonly string[];
    readonly changed: readonly string[];
    readonly removed: readonly string[];
  };
}

/** One concern a round's reviewers disputed, by its concern key (producer + obligation + target). */
export interface SnapshotCheckpointFinding {
  originId?: string;
  readonly key: string;
  readonly producer: string;
  readonly obligationId: string;
  // The one part it targets (else the file a per-file entry is for); null when bound to none.
  readonly target: string | null;
  readonly reviewers: readonly string[];
  readonly reviewRecordIds: readonly string[];
  readonly findingId: string | null;
  readonly text: string | null;
  readonly reason: string;
  readonly toHold: string | null;
  readonly anchor: string | null;
  // Not among the round before's concerns (always true at the first checkpoint).
  readonly isNew: boolean;
}

/**
 * Where a concern of the round before stands at this checkpoint. `source: 'reviewer'` — the
 * reviewer answered it (5.5's closed row); `'derived'` — worked out from what the round raised
 * and attested; null while the round is `pending` (no review yet). `unchecked`: nobody in the
 * round raised it or attested its obligation.
 */
export interface SnapshotFindingClosure {
  readonly finding: SnapshotCheckpointFinding;
  readonly status: 'accepted_dispute' | 'closed' | 'not_closed' | 'unchecked' | 'pending';
  readonly source: 'reviewer' | 'derived' | null;
  readonly evidence: readonly string[];
  readonly note: string | null;
  readonly answeredBy: string | null;
}

export interface SnapshotCheckpoint {
  reconciliation?: string[];
  readonly round: number;
  // The doer delivery.
  readonly recordId: string;
  readonly producer: string;
  readonly payloadDigest: string;
  readonly wholePayload: boolean;
  readonly parts: readonly { readonly part: string; readonly digest: string }[];
  readonly changedClaims: readonly string[];
  // The round's reviewer deliveries (a panel's consolidator, not its members).
  readonly reviewRecordIds: readonly string[];
  readonly ledger: readonly {
    readonly producer: string;
    readonly obligationId: string;
    readonly standing: 'confirmed' | 'disputed' | 'split';
  }[];
  // Null on the first checkpoint.
  readonly diff: SnapshotCheckpointDiff | null;
  // Every review of this round and the round before stamped its failed list: `raised` and
  // `previous` are complete. False: an older record, or a person's verdict.
  readonly findingsRead: boolean;
  readonly raised: readonly SnapshotCheckpointFinding[];
  readonly previous: readonly SnapshotFindingClosure[];
}
