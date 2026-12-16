// A gate's checkpoints (verified-review-cycle 5.1, principle 3): each doer delivery of a gate
// that cycles, as the round that judged it saw it — the delivery record, a digest per part, the
// claims it states with their verdicts, and the verdict ledger as it stood: what that round's
// reviewers confirmed and disputed, per producer and obligation. Checkpoint N+1 is N plus edits;
// `checkpointDiff(N, N+1)` names the parts added, changed and removed, each with its value before
// and after, and the claims that changed — what the reviewer of N+1 reviews (5.5), what carries a
// verdict over an unchanged part (5.6), and the claims the one verifier reads again (5.8).
//
//   parts      the doer adapter's own vocabulary (`partsOf`, the parts a revise edits), each
//              digested over its value (`partValue`, canonical JSON — `payloadDigest`). A claim
//              the delivery states and no part names is a part of its own, `claim <id>` (the
//              detailed design's parts already name every claim so). An adapter without `partsOf`
//              or `partValue` — one whose doer revises by resubmitting whole — has ONE part, the
//              whole payload (`WHOLE_PAYLOAD_PART`): any change to it is a change to that part,
//              and nothing narrower is ever carried
//   claims     each claim by id with the digest of what the verifier reads of it: the claim
//              itself (`claimDigest` — kind, statement, subject, expected) and its
//              counter-evidence. A claim whose digest moved is one the verifier must read again;
//              the files a verdict read are the verifier's own input (`needsVerifying`) and are
//              not seen here
//   verdicts   the claim verdicts the delivery carries (its `claims` part), read loosely
//              entry by entry, and the verdicts the round's claim challenges got (3.5)
//   ledger     every attestation row the round's reviewers delivered, by (producer, obligation),
//              with the confirms a reviewer carried from an earlier round (`carriedConfirms`,
//              4.3) — a panel's consolidator's rows are its step's; a member's are not a verdict
//
// PURE: built from the gate's deliveries (`gateDeliveriesOf`) and their rounds (`roundsOf`).

import type { Claim, ClaimVerdict, DeliveredClaimChallenge } from '@rogo/api-schemas';
import {
  claimVerdictSchema,
  DESIGN_REVIEW_VERDICT,
  deliveredClaimChallengeSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import {
  claimDigest,
  normalisedCounterEvidence,
} from '../../../shared/core/domain/citation/index.js';
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import type { DesignReviewerVerdict } from '../doer-reviewer/contract.js';
import {
  readDoerDelivery,
  readReviewerVerdict,
  savedPayloadDigestOf,
} from '../doer-reviewer/delivery.js';
import type { AdaptedDelivery, DoerProtocolAdapter } from './adapter.js';
import type { ReviewerRef } from './deliveries.js';
import { roundsOf } from './deliveries.js';

// The output key a reviewer's carried confirms are stamped under (`recheck.ts`
// `carriedConfirmsField`, 4.3) — here, so the re-check can read parts through this module.
export const CARRIED_CONFIRMS_KEY = 'carriedConfirms';

// The one part of a delivery whose doer names none: its whole payload.
export const WHOLE_PAYLOAD_PART = '(payload)';

// How a claim no part names is named as a part — the detailed design's own vocabulary.
const CLAIM_PART_PREFIX = 'claim ';

/** A claim's part name (`claim k3`). */
export function claimPartOf(claimId: string): string {
  return `${CLAIM_PART_PREFIX}${claimId}`;
}

/** The claim id a claim's part names (`claim k3` → `k3`); null for any other part. */
export function claimOfPart(part: string): string | null {
  return part.startsWith(CLAIM_PART_PREFIX) && part.length > CLAIM_PART_PREFIX.length
    ? part.slice(CLAIM_PART_PREFIX.length)
    : null;
}

// What the parts of a delivery are read through: its doer adapter.
export type PartReader = Pick<
  DoerProtocolAdapter<unknown, unknown>,
  'side' | 'partsOf' | 'partValue' | 'claimsOf'
>;

export interface DeliveredPart {
  part: string;
  value: unknown;
}

export interface DeliveredParts {
  parts: DeliveredPart[];
  // True when the adapter names no parts: the one part is the whole payload.
  wholePayload: boolean;
}

/**
 * Every part of a delivered payload with its value, in the adapter's order, each once: its
 * `partsOf`, then a part per stated claim no part names. Without `partsOf` and `partValue`: the
 * whole payload as one part.
 */
export function deliveredPartsOf(reader: PartReader, payload: unknown): DeliveredParts {
  if (reader.partsOf === undefined || reader.partValue === undefined) {
    return { parts: [{ part: WHOLE_PAYLOAD_PART, value: payload }], wholePayload: true };
  }
  const seen = new Set<string>();
  const parts: DeliveredPart[] = [];
  for (const part of reader.partsOf(payload)) {
    if (seen.has(part)) continue;
    seen.add(part);
    parts.push({ part, value: reader.partValue(payload, part) });
  }
  for (const claim of reader.claimsOf?.(payload) ?? []) {
    const part = claimPartOf(claim.id);
    if (seen.has(part)) continue;
    seen.add(part);
    parts.push({ part, value: claim });
  }
  return { parts, wholePayload: false };
}

// ── the checkpoint ───────────────────────────────────────────────────────────

export interface PartState {
  digest: string;
  value: unknown;
}

export interface CheckpointPart extends PartState {
  part: string;
}

export interface CheckpointClaim {
  id: string;
  // What the verifier reads of the claim: the claim itself and its counter-evidence.
  digest: string;
}

// One reviewer's word on one obligation in the checkpoint's round.
export interface LedgerAssessment {
  reviewer: ReviewerRef;
  // The reviewer's delivery.
  recordId: string;
  assessment: 'confirmed' | 'disputed';
  // A confirm the reviewer carried from an earlier round instead of attesting again (4.3): the
  // record that made it.
  carriedFrom?: string;
}

// The round's verdict on one obligation: `split` when its reviewers disagree.
export interface VerdictLedgerRow {
  producer: string;
  obligationId: string;
  standing: 'confirmed' | 'disputed' | 'split';
  assessments: LedgerAssessment[];
}

// A claim challenge the round filed (3.5), with the verdict the verifier gave on it.
export interface CheckpointChallenge {
  // The challenging reviewer's activity type, and its delivery.
  by: string;
  recordId: string;
  claimId: string;
  verdict: ClaimVerdict | null;
}

export interface Checkpoint {
  // The round the delivery opened (1-based, `roundsOf`).
  round: number;
  recordId: string;
  // The producer.
  activityType: string;
  // The whole payload's digest (`payloadDigest`, as a revise base's).
  payloadDigest: string;
  wholePayload: boolean;
  parts: CheckpointPart[];
  claims: CheckpointClaim[];
  // The claims that are new or changed since the previous checkpoint — every claim on the first:
  // the ones the verifier reads again (5.8).
  changedClaims: string[];
  claimVerdicts: ClaimVerdict[];
  challenges: CheckpointChallenge[];
  ledger: VerdictLedgerRow[];
}

export interface CheckpointInput {
  // The round the delivery opened.
  round: number;
  // The reviewers' deliveries of that round, in the order they finished.
  reviews?: readonly AdaptedDelivery[];
  // The checkpoint before it; absent: this is the first, and every claim is new.
  previous?: Checkpoint | null;
}

/** One doer delivery as a checkpoint. Throws when the delivery is a reviewer's. */
export function checkpointOf(delivery: AdaptedDelivery, input: CheckpointInput): Checkpoint {
  const reader = delivery.contract.reviewProtocol;
  if (reader.side !== 'doer' || delivery.entry.side !== 'doer') {
    throw new Error(`checkpointOf: ${delivery.record.id} is no doer delivery`);
  }
  const { parts, wholePayload } = deliveredPartsOf(reader, delivery.payload);
  const claims = (reader.claimsOf?.(delivery.payload) ?? []).map((claim) =>
    checkpointClaimOf(claim),
  );
  const reviews = (input.reviews ?? []).filter((review) => review.entry.side === 'reviewer');
  const producer = delivery.record.activityType;
  return {
    round: input.round,
    recordId: delivery.record.id,
    activityType: producer,
    // The doer's saved fingerprint; computed from the payload for a record written before it.
    payloadDigest:
      savedPayloadDigestOf(delivery.record.outputData) ?? payloadDigest(delivery.payload),
    wholePayload,
    parts: parts.map(({ part, value }) => ({ part, value, digest: partDigest(value) })),
    claims,
    changedClaims: changedClaimsSince(input.previous ?? null, claims),
    claimVerdicts: claimVerdictsOf(delivery.record.outputData).flatMap((entry) => {
      const parsed = claimVerdictSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    }),
    challenges: reviews.flatMap((review) => challengesOf(review, producer)),
    ledger: ledgerOf(reviews),
  };
}

/**
 * The gate's checkpoints, one per doer delivery in finish order, each with the reviews of the
 * round it opened and the claims changed since the one before.
 */
export function checkpointsOf(deliveries: readonly AdaptedDelivery[]): Checkpoint[] {
  const rounds = roundsOf(deliveries.map((delivery) => delivery.entry));
  const checkpoints: Checkpoint[] = [];
  for (const [index, delivery] of deliveries.entries()) {
    if (delivery.entry.side !== 'doer' || delivery.contract.reviewProtocol.side !== 'doer') {
      continue;
    }
    const round = rounds.at(index) ?? 1;
    const reviews = deliveries.filter(
      (other, at) => other.entry.side === 'reviewer' && rounds.at(at) === round,
    );
    checkpoints.push(
      checkpointOf(delivery, { round, reviews, previous: checkpoints.at(-1) ?? null }),
    );
  }
  return checkpoints;
}

// ── the diff ─────────────────────────────────────────────────────────────────

export interface PartChange {
  part: string;
  // Null: the part is not in that checkpoint.
  before: PartState | null;
  after: PartState | null;
}

export interface CheckpointRef {
  recordId: string;
  round: number;
}

export interface CheckpointDiff {
  from: CheckpointRef;
  to: CheckpointRef;
  // In the later checkpoint's order; removed parts in the earlier's.
  added: PartChange[];
  changed: PartChange[];
  removed: PartChange[];
  // The parts whose digest is the same in both.
  unchanged: string[];
  // The claims by id: stated only in the later, digest moved, stated only in the earlier.
  claims: { added: string[]; changed: string[]; removed: string[] };
}

/** What changed from one checkpoint to the next, part by part and claim by claim. */
export function checkpointDiff(prev: Checkpoint, next: Checkpoint): CheckpointDiff {
  const before = new Map(prev.parts.map((part) => [part.part, part]));
  const after = new Map(next.parts.map((part) => [part.part, part]));
  const added: PartChange[] = [];
  const changed: PartChange[] = [];
  const unchanged: string[] = [];
  for (const part of next.parts) {
    const old = before.get(part.part);
    if (old === undefined) added.push({ part: part.part, before: null, after: stateOf(part) });
    else if (old.digest === part.digest) unchanged.push(part.part);
    else changed.push({ part: part.part, before: stateOf(old), after: stateOf(part) });
  }
  const removed = prev.parts
    .filter((part) => !after.has(part.part))
    .map((part) => ({ part: part.part, before: stateOf(part), after: null }));
  const claimsBefore = new Map(prev.claims.map((claim) => [claim.id, claim.digest]));
  const claimsAfter = new Set(next.claims.map((claim) => claim.id));
  return {
    from: { recordId: prev.recordId, round: prev.round },
    to: { recordId: next.recordId, round: next.round },
    added,
    changed,
    removed,
    unchanged,
    claims: {
      added: next.claims.filter((claim) => !claimsBefore.has(claim.id)).map((claim) => claim.id),
      changed: next.claims
        .filter((claim) => {
          const digest = claimsBefore.get(claim.id);
          return digest !== undefined && digest !== claim.digest;
        })
        .map((claim) => claim.id),
      removed: prev.claims.filter((claim) => !claimsAfter.has(claim.id)).map((claim) => claim.id),
    },
  };
}

/** The claims of a checkpoint that are new or changed since `prev`; every one when it is null. */
export function changedClaimsSince(
  prev: Pick<Checkpoint, 'claims'> | null,
  claims: readonly CheckpointClaim[],
): string[] {
  if (prev === null) return claims.map((claim) => claim.id);
  const before = new Map(prev.claims.map((claim) => [claim.id, claim.digest]));
  return claims.filter((claim) => before.get(claim.id) !== claim.digest).map((claim) => claim.id);
}

// ── readers ──────────────────────────────────────────────────────────────────

/** A part's digest: its value's canonical JSON (`payloadDigest`); a part with no value is null's. */
export function partDigest(value: unknown): string {
  return payloadDigest(value ?? null);
}

function checkpointClaimOf(claim: Claim): CheckpointClaim {
  return {
    id: claim.id,
    digest: payloadDigest({
      claim: claimDigest(claim),
      counterEvidence: normalisedCounterEvidence(claim.counterEvidence),
    }),
  };
}

function stateOf(part: CheckpointPart): PartState {
  return { digest: part.digest, value: part.value };
}

function challengesOf(review: AdaptedDelivery, producer: string): CheckpointChallenge[] {
  return claimChallengesOf(review.record.outputData).flatMap((entry) => {
    const parsed = deliveredClaimChallengeSchema.safeParse(entry);
    if (!parsed.success || parsed.data.activityType !== producer) return [];
    const challenge: DeliveredClaimChallenge = parsed.data;
    return [
      {
        by: review.record.activityType,
        recordId: review.record.id,
        claimId: challenge.claimId,
        verdict: challenge.verdict,
      },
    ];
  });
}

// Every row the round's reviewers delivered, and the confirms they carried, by (producer,
// obligation) in the order first seen.
function ledgerOf(reviews: readonly AdaptedDelivery[]): VerdictLedgerRow[] {
  const rows = new Map<string, VerdictLedgerRow>();
  const add = (producer: string, obligationId: string, assessment: LedgerAssessment): void => {
    const key = `${producer}\u0000${obligationId}`;
    const row = rows.get(key) ?? { producer, obligationId, standing: 'confirmed', assessments: [] };
    row.assessments.push(assessment);
    rows.set(key, row);
  };
  for (const review of reviews) {
    if (review.entry.side !== 'reviewer') continue;
    const reviewer = review.entry.author;
    const attested = new Set<string>();
    for (const row of review.entry.attestations) {
      attested.add(`${row.activityType}\u0000${row.obligationId}`);
      add(row.activityType, row.obligationId, {
        reviewer,
        recordId: review.record.id,
        assessment: row.assessment,
      });
    }
    for (const carried of carriedConfirmsOf(review.record.outputData)) {
      if (attested.has(`${carried.producer}\u0000${carried.obligationId}`)) continue;
      add(carried.producer, carried.obligationId, {
        reviewer,
        recordId: review.record.id,
        assessment: 'confirmed',
        carriedFrom: carried.fromRecordId,
      });
    }
  }
  return [...rows.values()].map((row) => ({ ...row, standing: standingOf(row.assessments) }));
}

function standingOf(assessments: readonly LedgerAssessment[]): VerdictLedgerRow['standing'] {
  const disputed = assessments.filter((entry) => entry.assessment === 'disputed').length;
  if (disputed === 0) return 'confirmed';
  return disputed === assessments.length ? 'disputed' : 'split';
}

function carriedConfirmsOf(
  output: Readonly<Record<string, unknown>> | null,
): { producer: string; obligationId: string; fromRecordId: string }[] {
  const carried = output === null ? [] : readReviewerVerdict(output).attestations.carriedConfirms;
  return listOf(carried).flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const { producer, obligationId, fromRecordId } = entry;
    return typeof producer === 'string' &&
      typeof obligationId === 'string' &&
      typeof fromRecordId === 'string'
      ? [{ producer, obligationId, fromRecordId }]
      : [];
  });
}

// The claim verdicts the doer's obligation step stamped (`claims`; `claimVerdicts` in the legacy
// layout), as stored.
function claimVerdictsOf(output: Readonly<Record<string, unknown>> | null): readonly unknown[] {
  return output === null ? [] : readDoerDelivery(output).claims;
}

// The claim challenges a design review's verifier answered (its extension part), as stored.
function claimChallengesOf(output: Readonly<Record<string, unknown>> | null): readonly unknown[] {
  if (output === null) return [];
  const verdict: Pick<DesignReviewerVerdict, 'claimChallenges'> = readReviewerVerdict(output, {
    extension: DESIGN_REVIEW_VERDICT,
    side: 'reviewer',
  });
  return listOf(verdict.claimChallenges);
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}
