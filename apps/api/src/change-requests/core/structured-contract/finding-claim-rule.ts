import { relevanceProblem } from '../review-protocol/finding-relevance.js';
// A reviewer's findings' claims at its submit gate (verified-review-cycle 11.3).
//
// A code reviewer's finding states what the code does as a claim (`findingClaimsOf`, through its
// review-protocol adapter), and the one verifier checks it before the finding reaches the doer:
// deterministically at the gate (the claim rule, `claim-rule.ts`, on the facts the submit read)
// and by reading at its turn end (`completion/claim-verifier-check.ts`, the same check a doer's
// claims go through, for a kind the bench admitted). This rule holds a reviewer's submission to
// what that verifier answered:
//
//   finding_claim_missing    a finding that owes a claim (`FindingClaimRef.owed` — the code
//                            review's: a blocking correctness finding established by reading)
//                            states none
//   finding_claim_id_repeated  two findings' claims share an id: a verdict is kept per claim id
//   finding_claim_refuted    a blocking finding whose claim the verifier refuted by reading, the
//                            claim unchanged since (same `claimDigest`) and no new counter-evidence
//                            on it — the verifier's answer stands; the reviewer changes the claim
//                            and the finding, drops the finding, or adds counter-evidence (the
//                            verifier reads it at the next turn end)
//
// What it does NOT do: demote a finding. A claim the verifier confirms keeps the finding's blocking
// force; one it could not settle (`undeterminable` — a kind the bench has not admitted) leaves the
// finding standing on the reviewer's own evidence grade, as before claims — never turned into an
// assumption. A deterministic refutation is the claim rule's (`claim_refuted`) and is not repeated
// here.
//
// The verdicts ride on the gate context (`FINDING_CLAIM_VERDICTS_KEY`), put on by the submit's
// judgement from the run's validation record (`build-config.ts` `judgedGateContext`). PURE.

import type { Claim } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';

import {
  claimDigest,
  normalisedCounterEvidence,
} from '../../../shared/core/domain/citation/index.js';
import type { FindingClaimRef, ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import type { GateFinding } from './gate-findings.js';
import type { ClaimVerdictEntry, ValidationRecord } from './validation-record.js';
import { standingClaimVerdict } from './validation-record.js';

/** The gate context's key the run's verdicts on its findings' claims ride on. */
export const FINDING_CLAIM_VERDICTS_KEY = 'findingClaimVerdicts';

/** The standing verdict per claim id, as the rule reads it. */
export type FindingClaimVerdicts = ReadonlyMap<string, ClaimVerdictEntry>;

/**
 * The gate context with the run's standing verdicts on its findings' claims on it: the context as it
 * was for a contract whose findings state none, a record holding none, or a context that is not an
 * object.
 */
export function withFindingClaimVerdicts<TGateCtx>(
  adapter: ReviewProtocolAdapter<unknown, unknown> | undefined,
  ctx: TGateCtx,
  record: ValidationRecord | undefined,
): TGateCtx {
  if (adapter?.side !== 'reviewer' || adapter.findingClaimsOf === undefined) return ctx;
  if (record === undefined || ctx === null || typeof ctx !== 'object') return ctx;
  const verdicts = new Map<string, ClaimVerdictEntry>();
  for (const entry of record.claimVerdicts ?? []) {
    // A challenge's answer is on a producer's claim, never on this reviewer's own.
    if (entry.producer !== undefined) continue;
    const standing = standingClaimVerdict(record, entry.claimId);
    if (standing !== undefined) verdicts.set(entry.claimId, standing);
  }
  if (verdicts.size === 0) return ctx;
  return { ...ctx, [FINDING_CLAIM_VERDICTS_KEY]: verdicts };
}

/** The verdicts the context carries; an empty map when it carries none. */
export function findingClaimVerdictsOf(ctx: unknown): FindingClaimVerdicts {
  if (ctx === null || typeof ctx !== 'object') return new Map();
  const value: unknown = new Map(Object.entries(ctx)).get(FINDING_CLAIM_VERDICTS_KEY);
  return value instanceof Map ? (value as FindingClaimVerdicts) : new Map();
}

/** The rule's findings on a reviewer's payload; `[]` for a contract whose findings state none. */
export function findingClaimGateFindings<TPayload, TGateCtx>(
  contract: { reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx> },
  payload: TPayload,
  ctx: TGateCtx,
): GateFinding[] {
  const adapter = contract.reviewProtocol;
  if (adapter?.side !== 'reviewer') return [];
  // A person's verdict is theirs: the protocol context says who submits.
  const context = adapter.contextOf(ctx);
  if (context?.submittedBy === 'person') return [];
  const facts =
    adapter.findingClaimsOf === undefined
      ? []
      : findingClaimFindings(adapter.findingClaimsOf(payload), findingClaimVerdictsOf(ctx));
  if (context?.findingProtocol !== 2 || !adapter.findingTargets) return facts;
  return [
    ...facts,
    ...adapter.findingsOf(payload).flatMap((finding) => {
      const problem = relevanceProblem(finding, context);
      return problem === null
        ? []
        : [
            {
              code: 'finding_relevance_missing',
              reason: `Finding ${finding.id}: ${problem}. Otherwise report it as a nonblocking follow-up.`,
            },
          ];
    }),
  ];
}

/** The rule on a set of findings' claims and the standing verdicts on them (file header). */
export function findingClaimFindings(
  refs: readonly FindingClaimRef[],
  verdicts: FindingClaimVerdicts,
): GateFinding[] {
  const findings: GateFinding[] = [];
  const missing = refs.filter((ref) => ref.owed && ref.claim === null);
  if (missing.length > 0) {
    findings.push({ code: 'finding_claim_missing', reason: missingReason(missing) });
  }
  const repeated = repeatedIds(refs);
  if (repeated.length > 0) {
    findings.push({
      code: 'finding_claim_id_repeated',
      reason: `Claim ids are unique across your findings — ${ticked(repeated)} ${repeated.length === 1 ? 'is' : 'are'} used by more than one finding. Number them k1, k2, … once each, then re-submit.`,
    });
  }
  const refuted = refs.flatMap((ref) => {
    if (!ref.blocking || ref.claim === null) return [];
    const standing = verdicts.get(ref.claim.id);
    return standing !== undefined && refutedStill(ref.claim, standing)
      ? [{ ref, claim: ref.claim, standing }]
      : [];
  });
  if (refuted.length > 0) {
    findings.push({ code: 'finding_claim_refuted', reason: refutedReason(refuted) });
  }
  return findings;
}

// The verifier's refutation by reading still stands on this very claim: unchanged since, and no
// counter-evidence it has not read.
function refutedStill(claim: Claim, standing: ClaimVerdictEntry): boolean {
  if (standing.verdict !== 'refuted' || standing.method !== 'reading') return false;
  if (standing.claimDigest !== claimDigest(claim)) return false;
  const read = new Set(normalisedCounterEvidence(standing.counterEvidence));
  return normalisedCounterEvidence(claim.counterEvidence).every((locator) => read.has(locator));
}

function repeatedIds(refs: readonly FindingClaimRef[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const ref of refs) {
    if (ref.claim === null) continue;
    const id = ref.claim.id.toLowerCase();
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return [...repeated];
}

function missingReason(missing: readonly FindingClaimRef[]): string {
  const ids = ticked(missing.map((ref) => ref.findingId));
  return [
    `${missing.length === 1 ? 'A blocking finding' : 'Blocking findings'} established by reading the code (${ids}) state${missing.length === 1 ? 's' : ''} no \`claim\`. A blocking correctness finding says what the code does — state it as one claim, so the verifier can check it before the developer is sent it:`,
    '- `can_throw` — an error can escape the function to its caller (`expected`: true / false);',
    '- `reachable` — the code runs from an entry point (`expected`: `{ reachable, from? }`);',
    '- `failure` — what happens when a call fails (`expected`: `{ outcome: propagates | caught_logged | caught_silent | retried, within? }`);',
    '- `retention` — data is still kept after an event (`expected`: `{ retained, after }`);',
    '- or any other claim kind your finding rests on (`exists`, `fields`, `order`, `setting`, …).',
    'Or, if a check Rogo ran for you through `run_check` shows it, mark the finding `reproduced` or `test_fails` with its evidence. Then re-submit.',
  ].join('\n');
}

const QUOTE_MAX = 240;
const SPANS_SHOWN = 4;

function refutedReason(
  refuted: readonly { ref: FindingClaimRef; claim: Claim; standing: ClaimVerdictEntry }[],
): string {
  return [
    `The verifier read the code and found the claim ${refuted.length === 1 ? 'a blocking finding rests' : 'blocking findings rest'} on does not hold — its answer stands:`,
    ...refuted.map(({ ref, claim, standing }) => {
      const spans = ticked(standing.evidence.slice(0, SPANS_SHOWN).map((span) => placeOf(span)));
      const found =
        standing.reason === undefined ? '' : ` It found: “${oneLine(standing.reason, QUOTE_MAX)}”.`;
      const rests = spans === '' ? '' : ` It rests on: ${spans}.`;
      return `- \`${ref.findingId}\`, claim \`${claim.id}\` (${claim.kind}) “${oneLine(claim.statement, QUOTE_MAX)}”.${found}${rests}`;
    }),
    'Change the claim to what the code does and the finding with it, or drop the finding — or add `counterEvidence` to the claim (the `path:line` places that show it holds; the verifier reads them and answers again). Then re-submit.',
  ].join('\n');
}

// Words in backticks, comma-separated.
function ticked(words: readonly string[]): string {
  return words.map((word) => `\`${word}\``).join(', ');
}

function placeOf(span: { path: string; line?: number | undefined }): string {
  return span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
}
