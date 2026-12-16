// A reviewer's claim challenges (verified-review-cycle 3.5) — where the verifier's answer on them is
// kept, read and carried. A reviewer reads the verdict record; it does not re-derive what exists. A
// reviewer who holds a claim the verifier found to hold is false files a challenge with the places
// that show it (`claimChallenges`, the contract's `attestsObligations.claimChallengesOf`); the same
// verifier re-reads with them at the reviewer's turn end (`completion/claim-challenge-check.ts`) and
// its answer stands. Three readers of that answer, one record:
//
//   the reviewer's run   each answer is a verdict entry on the run's validation record, marked with
//                        the producer it is on (`producer`) and the challenge it was decided on
//                        (`challenge`); the submit gate puts them on the attestation context
//                        (`withClaimChallengeVerdicts`), so a dispute resting on a claim whose
//                        challenge was answered `holds` is refused — its answer stands
//   the delivery         the reviewer's output carries each challenge with its answer
//                        (`claimChallenges`, `deliveredClaimChallenges`)
//   the doer's revise    an answer that is not `holds` becomes the claim's standing verdict on the
//                        base the revise is seeded from (`withChallengeVerdicts`): the doer is told
//                        a refuted claim as it is told any, and since the challenge stays an input
//                        of that verdict (`needsVerifying`), it is not re-verified away. A `holds`
//                        changes nothing: the claim already held.
//
// PURE: records and outputs are handed in.

import type { ClaimChallenge, ClaimVerdict, DeliveredClaimChallenge } from '@rogo/api-schemas';
import {
  claimVerdictSchema,
  DESIGN_REVIEW_VERDICT,
  deliveredClaimChallengeSchema,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { ChallengeVerdict } from '../../../governance/core/obligation-ledger/attestation-rule.js';
import { normalisedCounterEvidence } from '../../../shared/core/domain/citation/index.js';
import type { DesignReviewerVerdict } from '../doer-reviewer/contract.js';
import { readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { ClaimVerdictEntry, ValidationRecord } from './validation-record.js';
import { nextClaimRound, parseValidationRecord, wireClaimVerdict } from './validation-record.js';

/** The verdict entries a reviewer's challenges got, in record order. */
export function challengeEntriesOf(record: ValidationRecord | undefined): ClaimVerdictEntry[] {
  return (record?.claimVerdicts ?? []).filter(
    (entry) => entry.producer !== undefined && entry.challenge !== undefined,
  );
}

/**
 * The verdict a challenge got, on the very places it names — the latest; undefined when none was
 * given on them.
 */
export function challengeVerdictOf(
  record: ValidationRecord | undefined,
  challenge: Pick<ClaimChallenge, 'activityType' | 'claimId' | 'locators'>,
): ClaimVerdictEntry | undefined {
  const locators = normalisedCounterEvidence(challenge.locators);
  return challengeEntriesOf(record).findLast(
    (entry) =>
      entry.producer === challenge.activityType &&
      entry.claimId === challenge.claimId.toLowerCase() &&
      sameList(normalisedCounterEvidence(entry.challenge?.locators), locators),
  );
}

/**
 * The latest verdict entry on one producer claim in a reviewer's record, whatever places it was
 * decided on — what a challenge naming other places is compared with (`needsVerifying`).
 */
export function latestChallengeEntryOf(
  record: ValidationRecord | undefined,
  producer: string,
  claimId: string,
): ClaimVerdictEntry | undefined {
  const id = claimId.toLowerCase();
  return challengeEntriesOf(record).findLast(
    (entry) => entry.producer === producer && entry.claimId === id,
  );
}

/** The answers on the run's challenges as the attestation rule reads them. */
export function challengeVerdictsOf(record: ValidationRecord | undefined): ChallengeVerdict[] {
  return challengeEntriesOf(record).flatMap((entry) =>
    entry.producer === undefined || entry.challenge === undefined
      ? []
      : [
          {
            producer: entry.producer,
            claimId: entry.claimId,
            locators: entry.challenge.locators,
            verdict: entry.verdict,
            ...(entry.reason !== undefined && { reason: entry.reason }),
            evidence: entry.evidence,
          },
        ],
  );
}

/**
 * The gate context with the run's challenge answers on its attestation context (3.5), read at every
 * submit; the context as it is when the contract takes no challenges or the record holds none.
 * Read STRUCTURALLY, as the ledger reads its gate fields (`attestation`).
 */
export function withClaimChallengeVerdicts<TGateCtx>(
  takesChallenges: boolean,
  ctx: TGateCtx,
  record: ValidationRecord | undefined,
): TGateCtx {
  if (!takesChallenges || !isRecord(ctx)) return ctx;
  const attestation = ctx['attestation'];
  if (!isRecord(attestation)) return ctx;
  const challengeVerdicts = challengeVerdictsOf(record);
  if (challengeVerdicts.length === 0) return ctx;
  return { ...ctx, attestation: { ...attestation, challengeVerdicts } };
}

/**
 * Each challenge a reviewer's delivery files, in its order, with the verdict the verifier gave on
 * its places — null when none was given (no verifier asked: a host without I/O checks).
 */
export function deliveredClaimChallenges(
  record: ValidationRecord | undefined,
  challenges: readonly ClaimChallenge[],
): DeliveredClaimChallenge[] {
  return challenges.map((challenge) => {
    const verdict = challengeVerdictOf(record, challenge);
    return {
      activityType: challenge.activityType,
      claimId: challenge.claimId.toLowerCase(),
      locators: normalisedCounterEvidence(challenge.locators),
      ...(challenge.toHold !== undefined && { toHold: challenge.toHold }),
      verdict: verdict === undefined ? null : wireClaimVerdict(verdict),
    };
  });
}

/** A stored reviewer output's challenges (`claimChallenges`), each that parses, in order. */
export function storedClaimChallengesOf(
  output: Readonly<Record<string, unknown>> | null | undefined,
): DeliveredClaimChallenge[] {
  // The design reviews' extension part, as the verifier stamped it.
  const verdict: Pick<DesignReviewerVerdict, 'claimChallenges'> | null =
    output == null
      ? null
      : readReviewerVerdict(output, { extension: DESIGN_REVIEW_VERDICT, side: 'reviewer' });
  const raw: unknown = verdict?.claimChallenges;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const parsed = deliveredClaimChallengeSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

// A challenge answer that moves a claim: refuted, or no longer verified either way. A `holds`
// leaves the claim as it stood.
function movesTheClaim(verdict: ClaimVerdict): boolean {
  return verdict.verdict !== 'holds';
}

/**
 * A doer's base validation record with the answers its reviewers' challenges got on its claims
 * folded in (3.5): per claim, the last answer that moved it — a refutation before an
 * undeterminable — as the claim's standing verdict, marked `carriedFrom` the reviewer's record. The
 * record as it was when none moved a claim, or when it does not parse (a revise seeds nothing
 * from it then anyway).
 */
export function withChallengeVerdicts(
  baseRecord: unknown,
  producer: string,
  // The reviewers' deliveries on that base, in the order they finished: each record's id, its
  // output and when it finished (the `at` its folded verdicts carry).
  reviews: readonly {
    recordId: string;
    outputData: Readonly<Record<string, unknown>> | null;
    at: string;
  }[],
): unknown {
  const record = parseValidationRecord(baseRecord);
  if (record === undefined) return baseRecord;
  const moved = new Map<string, { verdict: ClaimVerdict; from: string; at: string }>();
  for (const review of reviews) {
    for (const challenge of storedClaimChallengesOf(review.outputData)) {
      if (challenge.activityType !== producer || challenge.verdict === null) continue;
      const parsed = claimVerdictSchema.safeParse(challenge.verdict);
      if (!parsed.success || !movesTheClaim(parsed.data)) continue;
      const held = moved.get(parsed.data.claimId);
      // A refutation is the one the doer answers; an undeterminable never replaces it.
      if (held?.verdict.verdict === 'refuted' && parsed.data.verdict !== 'refuted') continue;
      moved.set(parsed.data.claimId, {
        verdict: parsed.data,
        from: review.recordId,
        at: review.at,
      });
    }
  }
  if (moved.size === 0) return baseRecord;
  const round = nextClaimRound(record);
  const entries: ClaimVerdictEntry[] = [...moved.values()].map(({ verdict, from, at }) => ({
    ...verdict,
    round,
    at,
    carriedFrom: from,
  }));
  return { ...record, claimVerdicts: [...(record.claimVerdicts ?? []), ...entries] };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b.at(index));
}
