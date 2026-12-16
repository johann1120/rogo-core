// The single, tested read of "what does this record's own delivery say" —
// the raw fact every step/gate/panel presentation layer (StepRail,
// ActivityDetailPanel, the plan-progress strip, the gate summary chip) maps
// to its own vocabulary. Before this file existed, five call sites each
// re-read `outputData.deliverable` / `record.status` from scratch and each
// independently decided whether an open ticket outranks an invalid delivery
// — CR-10 shipped with a delivery rejected three times still rendering as
// plain "waiting", identical to an untouched step, because that ordering
// went the wrong way in two of the five. See `_plans/cr-step-state-consolidation.md`.
//
// The rule this file enforces once, for everyone: `deliverable.state` is the
// reconciler's own git-derived projection — authoritative, and an open
// ticket must never hide it. Everything else (`record.status` alone) is
// comparatively weak signal that an open ticket legitimately outranks.

import { isRecord } from '@rogo/api-schemas/primitives';
import { levelRecordOf, verdictPartsOf } from './delivery';
import type { ActivityRecordRow } from './snapshotTypes';

export type RecordOutcome =
  | 'none'
  | 'running'
  | 'waiting'
  | 'blocked'
  // A person stepped into the run and it stopped for them (04-join-any-session): nothing failed,
  // nothing was delivered; it waits on their carry-on.
  | 'stepped_in'
  | 'delivered-valid'
  | 'delivered-invalid'
  | 'ended'
  | 'failed';

export interface RecordOutcomeMarker {
  status: string | null;
  reason: string | null;
  by: string | null;
  at: string | null;
}

export interface RecordOutcomeDetail {
  outcome: RecordOutcome;
  reasons: string[];
  sha: string | null;
  marker: RecordOutcomeMarker | null;
}

function rec(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function strOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

const NONE: RecordOutcomeDetail = { outcome: 'none', reasons: [], sha: null, marker: null };

function reasonsOf(message: string | null): string[] {
  return message === null || message === '' ? [] : [message];
}

// The record's own outcome, with NO knowledge of tickets — a delivered,
// git-projected `invalid`/`ended` state always wins here, because it comes
// from `outputData.deliverable`, not the free-form `status` string.
export function deriveRecordOutcomeDetail(record: ActivityRecordRow | null): RecordOutcomeDetail {
  if (record === null) return NONE;
  // The reconciler's projection and the envelope, through the delivery reader.
  const read = levelRecordOf(record);
  const deliverable = rec(read?.record['deliverable']);
  const state = strOrNull(deliverable?.['state']);
  if (state === 'invalid') {
    const reasons = Array.isArray(deliverable?.['reasons'])
      ? deliverable['reasons'].filter((r): r is string => typeof r === 'string')
      : [];
    return {
      outcome: 'delivered-invalid',
      reasons,
      sha: strOrNull(deliverable?.['sha']),
      marker: null,
    };
  }
  if (state === 'ended') {
    const marker = rec(deliverable?.['marker']);
    const reason = strOrNull(marker?.['reason']);
    return {
      outcome: 'ended',
      reasons: reason === null ? [] : [reason],
      sha: strOrNull(deliverable?.['sha']),
      marker: {
        status: strOrNull(marker?.['status']),
        reason,
        by: strOrNull(marker?.['by']),
        at: strOrNull(marker?.['at']),
      },
    };
  }
  if (record.status === 'failed') {
    return { outcome: 'failed', reasons: reasonsOf(record.errorMessage), sha: null, marker: null };
  }
  if (record.status === 'stepped_in') {
    return { outcome: 'stepped_in', reasons: [], sha: null, marker: null };
  }
  if (record.status === 'blocked') {
    return { outcome: 'blocked', reasons: reasonsOf(record.errorMessage), sha: null, marker: null };
  }
  // The agent's result was kept, then its delivery (the step commit, the
  // push) failed and parked the step (failures-always-visible 3.1): blocked,
  // never done, whatever `status` the agent left.
  const deliveryError = record.deliveryError ?? null;
  if (deliveryError !== null) {
    return { outcome: 'blocked', reasons: [deliveryError], sha: null, marker: null };
  }
  const sha = record.deliveredSha ?? null;
  if (sha !== null) return { outcome: 'delivered-valid', reasons: [], sha, marker: null };
  // Announced-and-not-yet-delivered: checked before the `success` fallback
  // below, because an old pre-receipt record can carry `status: 'success'`
  // alongside `shape: 'human_task'` and the announce always wins.
  if (record.status === 'waiting' || read?.shape === 'human_task') {
    return { outcome: 'waiting', reasons: [], sha: null, marker: null };
  }
  if (record.status === 'success' || record.status === 'completed') {
    return { outcome: 'delivered-valid', reasons: [], sha: null, marker: null };
  }
  if (
    record.status === 'in_progress' ||
    record.status === 'running' ||
    record.status === 'pending'
  ) {
    return { outcome: 'running', reasons: [], sha: null, marker: null };
  }
  // An unrecognized status is not confidently "running" — falls in with "no
  // record at all" (`none`), which every presentation layer already renders
  // as pending/not-started.
  return NONE;
}

// The record's outcome ANDed with "is there an open ticket for it right
// now" — the one place that combination is decided. An open ticket can only
// promote a weak, status-only outcome (`none`/`running`/`delivered-valid`
// from a stale status/`blocked`/`failed`) up to `waiting`; it can never
// override `delivered-invalid` or `ended`, because those already came from
// the authoritative git projection. This is the fix for CR-10: a rejected
// delivery whose ticket stays open (by design, so the producer can retry)
// must keep reading as rejected, not revert to indistinguishable-from-untouched.
export function deriveOutcome(
  record: ActivityRecordRow | null,
  ticketOpen: boolean,
): RecordOutcomeDetail {
  const detail = deriveRecordOutcomeDetail(record);
  if (ticketOpen && detail.outcome !== 'delivered-invalid' && detail.outcome !== 'ended') {
    return { ...detail, outcome: 'waiting' };
  }
  return detail;
}

// The OTHER "rejected": a reviewer/validator's verdict ON someone else's
// work, hoisted onto `outputData['decision']` by the workflow / system
// verifier / output parser — distinct from THIS record's own delivery
// failing its contract (`deliverable.state`, above). Named so a reader
// reaching for "is this rejected" finds both and picks the right one,
// instead of reusing whichever one happens to be in scope.
export function deriveGateVerdict(record: ActivityRecordRow): 'approved' | 'rejected' | null {
  return verdictPartsOf(record)?.decision ?? null;
}
