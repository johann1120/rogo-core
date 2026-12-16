// A reviewer's claim challenges, sent to the one claim verifier (verified-review-cycle 3.5).
//
// A reviewer reads the verdict record; it does not re-derive what exists. A claim the verifier
// found to hold stands — unless the reviewer files a challenge (`claimChallenges`: the claim by its
// producer and id, and the `path:line` places that show it does not hold). At the reviewer's turn
// end this check sends each challenge of a `holds` claim to the SAME verifier the doer's claims went
// to (`claim-verifier-check.ts`, through the workspace's `verifyClaims`), with those places, and
// records its answer on the reviewer's validation record — a verdict entry like the doer's, marked
// with the producer it is on and the challenge it was decided on. That answer stands:
//
//   refuted / undeterminable   the claim no longer stands verified: the dispute resting on it
//                              stands, and the doer's revise is told the claim as refuted
//                              (`claim-challenges.ts`, `withChallengeVerdicts`)
//   holds                      the reviewer is told once, with the verifier's evidence: drop the
//                              challenge and the dispute resting on the claim; a submit that keeps
//                              them is refused by the attestation rule
//                              (`attestation_claim_challenge_answered`)
//
// The challenge is a new input — its places join the digest (`needsVerifying`) — so a challenge
// on the same places is answered once: a turn end that changed none of them asks nothing, and a
// reply or an argument is no input. A claim verified deterministically is checked again the same
// way, its challenge's files read for the digest: a deterministic check has one answer.
//
// Its failures are the doer check's (`ClaimVerifierUnavailableError`, `ClaimVerifierNoWorkspaceError`):
// a challenge is never passed over as if answered. A panel member's run has no verifier on
// purpose (`claimVerification: 'panel_member'`): its consolidator's challenges are answered.

import type { Claim, ClaimChallenge, ClaimVerdict } from '@rogo/api-schemas';
import { andMore, countOf, errorMessage, oneLine, quoted } from '@rogo/api-schemas/primitives';

import type { AttestedProducer } from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import type {
  ClaimVerifierItem,
  ClaimVerifierResult,
} from '../../../../governance/core/ports/ClaimVerifier.port.js';
import { getLogger } from '../../../../logger.js';
import {
  type ClaimCheck,
  checkClaim,
  latestVerdictOf,
  needsVerifying,
  normalisedCounterEvidence,
  pathsToVerify,
} from '../../../../shared/core/domain/citation/index.js';
import { challengeVerdictOf, latestChallengeEntryOf } from '../claim-challenges.js';
import type { ClaimFacts } from '../claim-facts.js';
import { checkClaims, claimDispositionOf } from '../claim-rule.js';
import type { AttestsObligations } from '../obligations.js';
import {
  type ClaimVerdictEntry,
  createValidationRecordStore,
  nextClaimRound,
  type ValidationRecordStore,
  withClaimVerdicts,
} from '../validation-record.js';
import type { WorktreeFileRead } from '../worktree-read.js';
import { readingAdmitted } from './claim-reading-admission.js';
import {
  CLAIM_VERIFIER_MAX_ITEMS_PER_CALL,
  ClaimVerifierNoWorkspaceError,
  type ClaimVerifierRun,
  ClaimVerifierUnavailableError,
  claimFilesOf,
  contentsOf,
  deterministicEntry,
  factPathsOf,
  notAdmittedEntry,
  readAll,
  readingEntry,
  type Verified,
  withChallengeInput,
} from './claim-verifier-check.js';
import type {
  AsyncCompletionCheck,
  CompletionContext,
  CompletionFinding,
  CompletionWorkspace,
} from './completion-check.js';
import {
  CompletionCheckBlockedError,
  completionLimits,
  fixUpFollowUpBound,
} from './completion-check.js';

export const CLAIM_CHALLENGE_CHECK_ID = 'claim-challenge';

// The slice of a reviewer contract the check reads.
export interface ClaimChallengingContract<TPayload, TGateCtx> {
  attestsObligations?: Pick<
    AttestsObligations<TPayload, TGateCtx>,
    'claimChallengesOf' | 'contextOf'
  >;
}

/** The challenge check for this contract; null for one whose reviewers cannot challenge. */
export function claimChallengeCheckOf<TPayload, TGateCtx>(
  contract: ClaimChallengingContract<TPayload, TGateCtx>,
  run: Pick<ClaimVerifierRun, 'validation'> = {},
): AsyncCompletionCheck<TPayload, TGateCtx> | null {
  const reviewing = contract.attestsObligations;
  const challengesOf = reviewing?.claimChallengesOf;
  if (reviewing === undefined || challengesOf === undefined) return null;
  return new ClaimChallengeCheck<TPayload, TGateCtx>(
    (payload) => challengesOf(payload),
    (gateContext) => reviewing.contextOf(gateContext).attestation.producers,
    run.validation ?? createValidationRecordStore({ activityRecordId: null, state: {} }),
  );
}

// One challenge as a turn end sees it: the claim it names, the producer's verdict on it, and the
// verdict it stands on now — the reviewer's own latest on that claim, else the producer's.
interface Target {
  challenge: ClaimChallenge;
  claim: Claim;
  produced: ClaimVerdict;
  held: Pick<
    ClaimVerdict,
    'claimDigest' | 'inputsDigest' | 'reads' | 'counterEvidence' | 'challenge' | 'method'
  > &
    Partial<Pick<ClaimVerdict, 'reason' | 'evidence'>>;
}

class ClaimChallengeCheck<TPayload, TGateCtx> implements AsyncCompletionCheck<TPayload, TGateCtx> {
  readonly id = CLAIM_CHALLENGE_CHECK_ID;
  readonly followUpBound = fixUpFollowUpBound;
  // Every accepted submit's challenges are answered, the last one included.
  readonly askedAtBound = true;
  // The verifier's per-claim budget and the step's are the bounds; never passed over.
  readonly timeoutMs = null;

  constructor(
    private readonly challengesOf: (payload: TPayload) => readonly ClaimChallenge[],
    private readonly producersOf: (gateContext: TGateCtx) => readonly AttestedProducer[],
    private readonly store: ValidationRecordStore,
  ) {}

  async check(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    signal?: AbortSignal,
  ): Promise<CompletionFinding | null> {
    if (ctx.submitted === undefined) return null;
    try {
      return await this.answer(ctx, ctx.submitted, workspace, signal);
    } catch (error) {
      if (error instanceof CompletionCheckBlockedError) throw error;
      getLogger().error(
        { activityType: ctx.activityType, checkId: this.id, err: error },
        'claim_challenge.check_failed',
      );
      throw new ClaimVerifierUnavailableError(ctx.activityType, 'failed', [], 0, {
        detail: errorMessage(error),
      });
    }
  }

  private async answer(
    ctx: CompletionContext<TPayload, TGateCtx>,
    payload: TPayload,
    workspace: CompletionWorkspace,
    signal: AbortSignal | undefined,
  ): Promise<CompletionFinding | null> {
    const targets = this.targetsOf(ctx, payload);
    if (targets.length === 0) return null;
    if (workspace.readFiles === undefined) {
      throw new ClaimVerifierNoWorkspaceError(
        ctx.activityType,
        'reads',
        targets.map((one) => nameOf(one)),
      );
    }
    const by = ctx.activityType;
    const paths = targets.flatMap(({ challenge, claim, held }) =>
      pathsToVerify(held, claim, [
        ...normalisedCounterEvidence(claim.counterEvidence),
        ...challenge.locators,
      ]),
    );
    const reads = await readAll(workspace, paths);
    // The producer's own verdict was decided on no challenge, so a first challenge is always due.
    const due = targets.filter(({ challenge, claim, held }) =>
      needsVerifying(held, {
        claim,
        counterEvidence: claim.counterEvidence,
        challenge: { by, locators: [...challenge.locators] },
        contents: contentsOf(reads),
      }),
    );
    const round = nextClaimRound(this.store.read());
    const at = new Date().toISOString();
    if (due.length > 0) {
      const decided = await this.decide(ctx, workspace, due, reads, signal, { round, at });
      await this.store.update((current) => withClaimVerdicts(current, decided));
      getLogger().info(
        {
          activityType: ctx.activityType,
          checkId: this.id,
          round,
          challenges: decided.length,
          refuted: decided.filter((entry) => entry.verdict === 'refuted').length,
          holds: decided.filter((entry) => entry.verdict === 'holds').length,
        },
        'claim_challenge.answered',
      );
    }
    return await this.findingOf(ctx, targets, round);
  }

  // Each challenge of a claim the verifier found to hold, with what it stands on now. A challenge
  // naming a claim no producer states is the attestation rule's to refuse; one of a claim that does
  // not hold is answered already — neither is asked.
  private targetsOf(ctx: CompletionContext<TPayload, TGateCtx>, payload: TPayload): Target[] {
    const producers = this.producersOf(ctx.gateContext);
    const record = this.store.read();
    const seen = new Set<string>();
    return this.challengesOf(payload).flatMap((challenge): Target[] => {
      const key = `${challenge.activityType}/${challenge.claimId.toLowerCase()}`;
      if (seen.has(key)) return [];
      seen.add(key);
      const producer = producers.find((one) => one.activityType === challenge.activityType);
      const id = challenge.claimId.toLowerCase();
      const claim = producer?.claims?.find((one) => one.id.toLowerCase() === id);
      const produced = latestVerdictOf(producer?.claimVerdicts ?? [], id);
      if (claim === undefined || produced?.verdict !== 'holds') return [];
      const own = latestChallengeEntryOf(record, challenge.activityType, id);
      return [{ challenge, claim, produced, held: own ?? produced }];
    });
  }

  // The due challenges answered: a deterministically verified claim checked again the same way, the
  // rest read by the verifier with the challenge's places, in batches.
  private async decide(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    due: readonly Target[],
    reads: Map<string, WorktreeFileRead>,
    signal: AbortSignal | undefined,
    at: { round: number; at: string },
  ): Promise<ClaimVerdictEntry[]> {
    const by = ctx.activityType;
    const deterministic = due.filter((one) => one.produced.method === 'deterministic');
    const facts = await factsFor(ctx.activityType, workspace, deterministic);
    const decided: ClaimVerdictEntry[] = [];
    const left: { one: Target; outcome: ClaimCheck | null }[] = due
      .filter((one) => one.produced.method !== 'deterministic')
      .map((one) => ({ one, outcome: null }));
    const paths = (claim: Claim): string[] =>
      facts === undefined ? [] : factPathsOf(claim, facts);
    for (const one of deterministic) {
      const outcome = deterministicOutcome(ctx.activityType, one.claim, facts, reads);
      if (outcome === null || claimDispositionOf(outcome) === 'for_reading') {
        left.push({ one, outcome });
        continue;
      }
      decided.push(
        withChallenge(
          deterministicEntry(one.claim, outcome, paths(one.claim), reads, at),
          one,
          by,
          reads,
        ),
      );
    }
    // Only a kind the bench admitted is read (3.3): any other is answered `undeterminable`,
    // `not_admitted` — the claim no longer stands verified, and is never sent to reading.
    for (const { one, outcome } of left) {
      if (readingAdmitted(one.claim.kind)) continue;
      decided.push(
        withChallenge(
          notAdmittedEntry(one.claim, outcome, paths(one.claim), reads, at),
          one,
          by,
          reads,
        ),
      );
    }
    const toRead = left.flatMap(({ one }) => (readingAdmitted(one.claim.kind) ? [one] : []));
    if (toRead.length === 0) return decided;
    if (workspace.verifyClaims === undefined) {
      if (workspace.claimVerification === 'panel_member') return decided;
      throw new ClaimVerifierNoWorkspaceError(
        ctx.activityType,
        'verifier',
        toRead.map((one) => nameOf(one)),
      );
    }
    return await this.read(ctx, workspace, toRead, reads, signal, { ...at, decided });
  }

  // The challenges of claims verified by reading, read again with their places, in batches. A batch
  // the verifier cannot answer after every run fails the step — after what it did answer is kept.
  private async read(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    toRead: readonly Target[],
    reads: Map<string, WorktreeFileRead>,
    signal: AbortSignal | undefined,
    at: { round: number; at: string; decided: readonly ClaimVerdictEntry[] },
  ): Promise<ClaimVerdictEntry[]> {
    const limits = completionLimits(ctx);
    const budget = {
      turnsPerClaim: limits.claimVerifierTurnsPerClaim,
      msPerClaim: limits.claimVerifierMsPerClaim,
    };
    const decided = [...at.decided];
    for (let start = 0; start < toRead.length; start += CLAIM_VERIFIER_MAX_ITEMS_PER_CALL) {
      const batch = toRead.slice(start, start + CLAIM_VERIFIER_MAX_ITEMS_PER_CALL);
      const outcome = await askWithAttempts(
        workspace,
        batch,
        budget,
        limits.claimVerifierAttempts,
        signal,
      );
      for (const done of outcome.verified) {
        const one = batch.find((candidate) => candidate.claim.id === done.verification.claimId);
        if (one === undefined) continue;
        const entry = await readingEntry(one.claim, done, workspace, reads, at);
        decided.push(withChallenge(entry, one, ctx.activityType, reads));
      }
      if (outcome.failure !== undefined) {
        // What was answered stays answered; the rest is not, and the step fails on it.
        await this.store.update((current) => withClaimVerdicts(current, decided));
        throw unavailable(ctx.activityType, outcome.failure, limits.claimVerifierAttempts);
      }
    }
    return decided;
  }

  // What the reviewer is told: each challenge the verifier answered `holds` on its very places and
  // the reviewer was not told yet — once per answer. A refutation tells it nothing: its dispute
  // stands.
  private async findingOf(
    ctx: CompletionContext<TPayload, TGateCtx>,
    targets: readonly Target[],
    round: number,
  ): Promise<CompletionFinding | null> {
    const record = this.store.read();
    const untold = targets.flatMap((one) => {
      const answered = challengeVerdictOf(record, one.challenge);
      if (answered?.verdict !== 'holds' || answered.exchange !== undefined) return [];
      return [{ one, answered }];
    });
    if (untold.length === 0) return null;
    const at = new Date().toISOString();
    const told = untold.map(({ one, answered }) => ({
      one,
      entry: answered.round === round ? answered : { ...answered, round, at },
    }));
    await this.store.update((current) =>
      withClaimVerdicts(
        current,
        told.flatMap(({ entry, one }) =>
          challengeVerdictOf(current, one.challenge)?.round === entry.round ? [] : [entry],
        ),
      ),
    );
    return {
      checkId: this.id,
      message: heldMessage(ctx.submitTool, told),
      claimRound: round,
    };
  }
}

// A verdict entry as decided on the challenge: the challenge recorded, the producer named, its
// places' files among the reads, and the digest taken over them all.
function withChallenge(
  entry: ClaimVerdictEntry,
  one: Target,
  by: string,
  reads: ReadonlyMap<string, WorktreeFileRead>,
): ClaimVerdictEntry {
  return {
    ...withChallengeInput(entry, one.claim, { by, locators: [...one.challenge.locators] }, reads),
    producer: one.challenge.activityType,
  };
}

// The facts the deterministic claims are checked on, resolved through the workspace as the submit
// gate resolves them; undefined when there are none to resolve, or the resolution fails (logged) —
// then the claims' files alone.
async function factsFor(
  activityType: string,
  workspace: CompletionWorkspace,
  targets: readonly Target[],
): Promise<ClaimFacts | undefined> {
  if (targets.length === 0 || workspace.resolveClaimFacts === undefined) return undefined;
  try {
    return await workspace.resolveClaimFacts(targets.map((one) => one.claim));
  } catch (error) {
    getLogger().warn(
      { activityType, checkId: CLAIM_CHALLENGE_CHECK_ID, err: error },
      'claim_challenge.claim_facts_unread',
    );
    return undefined;
  }
}

function deterministicOutcome(
  activityType: string,
  claim: Claim,
  facts: ClaimFacts | undefined,
  reads: ReadonlyMap<string, WorktreeFileRead>,
): ClaimCheck | null {
  try {
    if (facts !== undefined) return checkClaims([claim], facts, activityType).at(0)?.check ?? null;
    return checkClaim(claim, { files: claimFilesOf(reads) });
  } catch (error) {
    getLogger().warn(
      { activityType, checkId: CLAIM_CHALLENGE_CHECK_ID, claimId: claim.id, err: error },
      'claim_challenge.deterministic_failed',
    );
    return null;
  }
}

// ── reading ──────────────────────────────────────────────────────────────────

interface BatchFailure {
  reason: string;
  detail?: string;
  evidence?: string;
  pending: string[];
}

// One batch asked until each challenge in it has an answer, up to `attempts` runs in all — as the
// doer's claims are.
async function askWithAttempts(
  workspace: CompletionWorkspace,
  batch: readonly Target[],
  budget: { turnsPerClaim: number; msPerClaim: number },
  attempts: number,
  signal: AbortSignal | undefined,
): Promise<{ verified: Verified[]; failure?: BatchFailure }> {
  const verified: Verified[] = [];
  let pending = [...batch];
  let last: Omit<BatchFailure, 'pending'> = { reason: 'omitted' };
  for (let attempt = 1; attempt <= attempts && pending.length > 0; attempt += 1) {
    const result = await askOnce(workspace, pending, budget, signal);
    if (result.ok) {
      const asked = new Set(pending.map((one) => one.claim.id));
      const answered = result.verifications
        .filter((verification) => asked.has(verification.claimId))
        .map((verification) => ({ verification, verifier: result.verifier }));
      verified.push(...answered);
      const done = new Set(answered.map(({ verification }) => verification.claimId));
      pending = pending.filter((one) => !done.has(one.claim.id));
      last = {
        reason: 'omitted',
        detail: `the verifier left ${countOf(pending.length, 'claim')} out`,
      };
    } else {
      last = {
        reason: result.reason,
        ...(result.detail !== undefined && { detail: result.detail }),
        ...(result.evidence !== undefined && { evidence: result.evidence }),
      };
    }
    if (signal?.aborted === true) break;
  }
  if (pending.length === 0) return { verified };
  return { verified, failure: { ...last, pending: pending.map((one) => nameOf(one)) } };
}

// A batch the verifier could not answer: logged with its evidence, and the step's failure.
function unavailable(
  activityType: string,
  failure: BatchFailure,
  attempts: number,
): ClaimVerifierUnavailableError {
  getLogger().error(
    {
      activityType,
      checkId: CLAIM_CHALLENGE_CHECK_ID,
      reason: failure.reason,
      claims: failure.pending,
      ...(failure.detail !== undefined && { detail: failure.detail }),
      ...(failure.evidence !== undefined && { evidence: failure.evidence }),
    },
    'claim_challenge.unavailable',
  );
  return new ClaimVerifierUnavailableError(
    activityType,
    failure.reason,
    failure.pending,
    attempts,
    {
      ...(failure.detail !== undefined && { detail: failure.detail }),
      ...(failure.evidence !== undefined && { evidence: failure.evidence }),
    },
  );
}

async function askOnce(
  workspace: CompletionWorkspace,
  batch: readonly Target[],
  budget: { turnsPerClaim: number; msPerClaim: number },
  signal: AbortSignal | undefined,
): Promise<ClaimVerifierResult> {
  if (workspace.verifyClaims === undefined) {
    return { ok: false, reason: 'failed', detail: 'the workspace has no verifier to ask' };
  }
  try {
    return await workspace.verifyClaims({
      items: batch.map((one) => itemOf(one)),
      budget,
      ...(signal !== undefined && { signal }),
    });
  } catch (error) {
    return { ok: false, reason: 'failed', detail: errorMessage(error) };
  }
}

// What the verifier is asked of one challenged claim: its kind, subject and expected (compared by
// the adapter, never shown), the challenge's places, and what it answered before.
function itemOf(one: Target): ClaimVerifierItem {
  const { claim, challenge, held } = one;
  return {
    claimId: claim.id,
    kind: claim.kind,
    subject: claim.subject,
    expected: claim.expected,
    challenge: {
      locators: normalisedCounterEvidence(challenge.locators),
      ...(held.method === 'reading' && {
        previous: {
          ...(held.reason !== undefined && { answer: held.reason }),
          evidence: held.evidence ?? [],
        },
      }),
    },
  };
}

// ── what the reviewer is told ────────────────────────────────────────────────

const QUOTE_MAX = 240;
const SPANS_SHOWN = 6;

function heldMessage(
  submitTool: string,
  told: readonly { one: Target; entry: ClaimVerdictEntry }[],
): string {
  const lines = told.map(({ one, entry }) => {
    const spans = andMore(
      entry.evidence.map((span) => {
        const at = span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
        const found = span.found === undefined ? '' : ` (${oneLine(span.found, 120)})`;
        return `\`${at}\`${found}`;
      }),
      SPANS_SHOWN,
    );
    const found =
      entry.reason === undefined ? '' : ` It found: ${quoted(entry.reason, QUOTE_MAX)}.`;
    const rests = spans.length === 0 ? '' : ` It rests on: ${spans.join(', ')}.`;
    return `- \`${nameOf(one)}\` ${quoted(one.claim.statement, QUOTE_MAX)}.${found}${rests}`;
  });
  const which = told.length === 1 ? 'the claim you challenged' : 'the claims you challenged';
  return [
    `The verifier read the places you gave and finds ${which} ${told.length === 1 ? 'holds' : 'hold'}:`,
    '',
    ...lines,
    '',
    `Its answer stands. Drop ${told.length === 1 ? 'that challenge' : 'those challenges'}, and confirm each obligation resting on ${told.length === 1 ? 'the claim' : 'them'} — or dispute it on a ground that does not rest on ${told.length === 1 ? 'it' : 'them'} — then call \`${submitTool}\` again. Kept as it is, the dispute is refused.`,
  ].join('\n');
}

function nameOf(one: Pick<Target, 'challenge'>): string {
  return `claim:${one.challenge.activityType}/${one.challenge.claimId.toLowerCase()}`;
}
