// The one claim verifier, inside the doer's session (verified-review-cycle 3.1, 3.2, 3.4).
//
// Every claim a doer's accepted submission states about EXISTING code gets a verdict on the run's
// validation record (`claimVerdicts`), and the delivery carries the standing one per claim
// (`deliveredClaimVerdicts`): truth is decided once, here, and everyone after reads that record.
//
//   deterministic  the pure checks (`claimOutcomeOf`, `claim-facts.ts`) over the facts the submit
//                  read — the judged gate context's (`claimFactsOf`), else resolved here the same
//                  way through the workspace (`CompletionWorkspace.resolveClaimFacts`), else on the
//                  claims' files alone: `holds`, `refuted`, or `undeterminable` with the check's
//                  reason — method `deterministic`, no verifier.
//   reading        a claim the checks leave to reading (`CLAIMS_FOR_READING`, the claim rule's
//                  `for_reading`: mainly `order`, which passes the submit gate) goes
//                  to the reading verifier (`IClaimVerifier`, through the workspace): one open
//                  question per claim, built from its subject and never from its answer, answered
//                  with a certificate from the repository's read tools, compared to the claim's
//                  `expected` by the adapter — method `reading`, the verifier's agent, model and
//                  prompt version recorded. Batched: at most `CLAIM_VERIFIER_MAX_ITEMS_PER_CALL`
//                  claims a run, each with its turn and wall-clock budget
//                  (`harnesses.headless.claimVerifier.*`). Only a kind the bench admitted
//                  (`readingAdmitted`, `claim-reading-admission.ts`, 3.3) is sent.
//   not admitted   a claim left for reading whose kind is not admitted is not read: recorded
//                  `undeterminable`, method `deterministic`, its reason `not_admitted: …` — the
//                  doer's assumption, not a truth claim, and not citable as a `must`'s evidence
//                  (the conformance rule, from its catalogue entry's `admitted`/`settled`).
//
// A verdict stands while its inputs are unchanged (`needsVerifying`): the claim, and the content of
// every file the verification read — subject, traced files, counter-evidence. A turn end that
// changed none of them asks nothing; a reply, an argument or a reworded narrative is no input.
//
// A refuted claim (3.4) is told to the doer once per verdict (`exchange`): it changes the claim and
// what relies on it, removes it, or keeps it and adds `counterEvidence` — the `path:line` places
// that show it holds, no argument — which is a new input, so the verifier runs again and sees the
// claim, the subject and those places. A refutation that stands after counter-evidence stands: the
// doer is told so once more, and — where its run can ask (`canAskPerson`) — that it may ask the
// person with both evidence sets. That finding is the ask's opening: the verdict is marked
// `askOffered`, and while it stands on the claim the accepted submission is HELD for the dispute
// (`claimDisputeHeld`) — the run may ask though it submitted, and an ask it makes is the attempt's
// end, not a delivery (`ask_person`'s `heldForDispute`, the host's `overSubmission`). A refutation
// the doer never acts on is delivered `refuted`, with the verifier's evidence, for the reviewers.
//
// No silent skip (the invariant: every delivered claim has a current verdict). The completion
// verifier passes over an I/O check that throws or times out (`completion/verifier.ts`); this one
// never lets that happen — it declares no `available`, no time limit of its own (the verifier's
// budget and the step's are its bounds), and every way it can fail has its stated outcome:
//
//   verifier timeout, turn budget spent, malformed answer, failed run, a claim left out
//                              asked again, up to `claimVerifierAttempts` runs; then the step fails
//                              (`ClaimVerifierUnavailableError`), the verdicts it did get recorded
//   no verifier in the workspace (none wired), no worktree reads
//                              the step fails (`ClaimVerifierNoWorkspaceError`) — a panel member's
//                              run alone has none on purpose (`claimVerification: 'panel_member'`):
//                              its delivery is not the one read, and says `not_verified`
//   the claims cannot be read  the step fails (`ClaimVerifierClaimsUnreadError`)
//   anything of ours throws    the step fails (`ClaimVerifierUnavailableError`, `failed`)
//   no completion workspace at all (a host that runs no I/O checks)
//                              nothing runs; the delivery says `not_verified` for every claim
//   the doer's follow-ups exhausted
//                              the finding is dropped by the host and its verdicts marked
//                              `dropped`; asked at the runner's bound too (`askedAtBound`), so the
//                              last submission is verified; delivered with those verdicts

import type { Claim, ClaimChallengeInput, ClaimEvidenceSpan } from '@rogo/api-schemas';
import { andMore, countOf, errorMessage, oneLine, quoted } from '@rogo/api-schemas/primitives';
import type {
  ClaimVerification,
  ClaimVerifierItem,
  ClaimVerifierResult,
} from '../../../../governance/core/ports/ClaimVerifier.port.js';
import { getLogger } from '../../../../logger.js';
import {
  type ClaimCheck,
  type ClaimFileRead,
  type ClaimReadFailure,
  checkClaim,
  claimDigest,
  claimInputsDigest,
  counterEvidencePaths,
  needsVerifying,
  normalisedChallenge,
  normalisedCounterEvidence,
  pathsToVerify,
  readsOf,
} from '../../../../shared/core/domain/citation/index.js';
import type { IClaimDisputes } from '../../ports/ClaimDisputes.port.js';
import { statedClaimsOf, statesClaimsFor } from '../../review-protocol/adapter.js';
import type { ClaimingContract } from '../claim-catalogue.js';
import { type ClaimFacts, claimFactsOf } from '../claim-facts.js';
import { checkClaims, claimDispositionOf } from '../claim-rule.js';
import {
  type ClaimVerdictEntry,
  createValidationRecordStore,
  nextClaimRound,
  standingClaimVerdict,
  type ValidationRecord,
  type ValidationRecordStore,
  wireClaimVerdict,
  withClaimVerdicts,
} from '../validation-record.js';
import type { WorktreeFileRead } from '../worktree-read.js';
import { CLAIM_NOT_ADMITTED, readingAdmitted } from './claim-reading-admission.js';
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

export const CLAIM_VERIFIER_CHECK_ID = 'claim-verifier';

// Claims per verifier run: how the work is split, never a cap — every claim is asked.
export const CLAIM_VERIFIER_MAX_ITEMS_PER_CALL = 8;

// ── failures that fail the step ──────────────────────────────────────────────

// The verifier gave no verdict on a batch after every run: the step fails, and nothing is
// delivered unverified. `evidence`: the verifier's reply it was decided on, beside the message.
export class ClaimVerifierUnavailableError extends CompletionCheckBlockedError {
  readonly detail: string | undefined;
  readonly evidence: string | undefined;

  constructor(
    readonly activityType: string,
    readonly reason: string,
    readonly claimIds: readonly string[],
    readonly attempts: number,
    last: { detail?: string; evidence?: string } = {},
  ) {
    const tail = last.detail === undefined ? '' : ` Last: ${oneLine(last.detail, 400)}`;
    super(
      `The claim verifier could not verify ${andMore([...claimIds], 5).join(', ')} for ${activityType} after ${countOf(attempts, 'run')} (${reason}); the step stops rather than deliver unverified claims.${tail}`,
    );
    this.name = 'ClaimVerifierUnavailableError';
    this.detail = last.detail;
    this.evidence = last.evidence;
  }
}

// Claims need reading and the workspace offers no verifier (none wired) or cannot read the
// worktree: the step fails — never delivered as if verified.
export class ClaimVerifierNoWorkspaceError extends CompletionCheckBlockedError {
  constructor(
    readonly activityType: string,
    readonly missing: 'verifier' | 'reads',
    readonly claimIds: readonly string[],
  ) {
    super(
      `The claim verifier has no ${missing === 'verifier' ? 'verifier to ask' : 'worktree to read'} for ${activityType} (${andMore([...claimIds], 5).join(', ')}); the step stops rather than deliver unverified claims.`,
    );
    this.name = 'ClaimVerifierNoWorkspaceError';
  }
}

// The claims the delivery states could not be read — the contract's adapter threw.
export class ClaimVerifierClaimsUnreadError extends CompletionCheckBlockedError {
  constructor(
    readonly activityType: string,
    cause: unknown,
  ) {
    super(
      `The claim verifier could not read the claims ${activityType} states (${errorMessage(cause)}); the step stops rather than deliver unverified claims.`,
    );
    this.name = 'ClaimVerifierClaimsUnreadError';
    this.cause = cause;
  }
}

// ── the check ────────────────────────────────────────────────────────────────

// What one run's verifier check is built with.
export interface ClaimVerifierRun {
  // The run's validation record, where the verdicts are kept. Absent: one of its own, in memory.
  validation?: ValidationRecordStore;
  // The run has `ask_person` (05-asking-the-person): a refutation standing after counter-evidence
  // offers the ask.
  canAskPerson?: boolean;
}

/** Whether a contract states claims: a doer whose review-protocol adapter reads them. */
export function statesClaims<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
): boolean {
  const adapter = contract.reviewProtocol;
  return adapter?.side === 'doer' && typeof adapter.claimsOf === 'function';
}

/**
 * Whether the one verifier checks a contract's submissions: a doer that states claims, or a
 * reviewer whose findings state claims about the code (verified-review-cycle 11.3, the code
 * review's `findingClaimsOf`).
 */
export function verifiesClaimsOf<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
): boolean {
  return statesClaimsFor(contract.reviewProtocol);
}

/** The verifier as an I/O completion check for this contract; null for one that states no claims. */
export function claimVerifierCheckOf<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
  run: ClaimVerifierRun = {},
): AsyncCompletionCheck<TPayload, TGateCtx> | null {
  if (!verifiesClaimsOf(contract)) return null;
  const reviewer = contract.reviewProtocol?.side === 'reviewer';
  return new ClaimVerifierCheck(contract, {
    store: run.validation ?? createValidationRecordStore({ activityRecordId: null, state: {} }),
    // A reviewer's refuted finding claim is changed or dropped, never taken to the person: the
    // developer is not sent a finding the code contradicts.
    canAskPerson: !reviewer && run.canAskPerson === true,
    side: reviewer ? 'reviewer' : 'doer',
  });
}

interface CheckSetup {
  store: ValidationRecordStore;
  canAskPerson: boolean;
  // Whose claims: a doer's own, or a reviewer's findings' (11.3) — what it is told differs.
  side: 'doer' | 'reviewer';
}

// One claim as a turn end sees it: what the deterministic check said, and its standing verdict.
interface Seen {
  claim: Claim;
  outcome: ClaimCheck | null;
  standing: ClaimVerdictEntry | undefined;
}

class ClaimVerifierCheck<TPayload, TGateCtx> implements AsyncCompletionCheck<TPayload, TGateCtx> {
  readonly id = CLAIM_VERIFIER_CHECK_ID;
  // As every fix-up check: `maxFollowUps` of its findings are sent; one past it is dropped by the
  // host, and its verdicts marked `dropped`.
  readonly followUpBound = fixUpFollowUpBound;
  // Every accepted submit is verified, the last one included — at the runner's ceiling too.
  readonly askedAtBound = true;
  // No time limit of its own: the verifier's per-claim budget and the step's are the bounds. And no
  // `available`: never passed over — a workspace that cannot verify fails the step.
  readonly timeoutMs = null;

  constructor(
    private readonly contract: ClaimingContract<TPayload, TGateCtx>,
    private readonly setup: CheckSetup,
  ) {}

  async check(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    signal?: AbortSignal,
  ): Promise<CompletionFinding | null> {
    if (ctx.submitted === undefined) return null;
    try {
      return await this.verify(ctx, ctx.submitted, workspace, signal);
    } catch (error) {
      if (error instanceof CompletionCheckBlockedError) throw error;
      // Not the verifier's answer: something of ours threw. Never passed over.
      getLogger().error(
        { activityType: ctx.activityType, checkId: this.id, err: error },
        'claim_verifier.check_failed',
      );
      throw new ClaimVerifierUnavailableError(ctx.activityType, 'failed', [], 0, {
        detail: errorMessage(error),
      });
    }
  }

  private async verify(
    ctx: CompletionContext<TPayload, TGateCtx>,
    payload: TPayload,
    workspace: CompletionWorkspace,
    signal: AbortSignal | undefined,
  ): Promise<CompletionFinding | null> {
    const claims = this.claimsOrThrow(ctx.activityType, payload);
    if (claims.length === 0) return null;
    if (workspace.readFiles === undefined) {
      throw new ClaimVerifierNoWorkspaceError(
        ctx.activityType,
        'reads',
        claims.map((claim) => claim.id),
      );
    }
    const { store } = this.setup;
    const before = store.read();
    const standingOf = (claim: Claim) => standingClaimVerdict(before, claim.id);
    const facts = await this.factsFor(ctx, claims, workspace);
    const factPaths = (claim: Claim): string[] =>
      facts === undefined ? [] : factPathsOf(claim, facts);
    const paths = claims.flatMap((claim) => [
      ...pathsToVerify(standingOf(claim), claim, claim.counterEvidence),
      ...factPaths(claim),
    ]);
    const reads = await readAll(workspace, paths);
    const outcomes = this.deterministicOf(ctx.activityType, claims, facts, reads);
    const seen: Seen[] = claims.map((claim) => ({
      claim,
      outcome: outcomes.get(claim.id) ?? null,
      standing: standingOf(claim),
    }));
    const round = nextClaimRound(before);
    const at = new Date().toISOString();
    // The deterministic verdicts that changed, and the claims due for reading.
    const decided: ClaimVerdictEntry[] = [];
    const due: Seen[] = [];
    for (const one of seen) {
      const now = {
        claim: one.claim,
        counterEvidence: one.claim.counterEvidence,
        contents: contentsOf(reads),
      };
      const forReading = one.outcome === null || claimDispositionOf(one.outcome) === 'for_reading';
      // Only a kind the bench admitted is read (3.3); any other is the doer's assumption.
      const toRead = forReading && readingAdmitted(one.claim.kind);
      // A verdict a reviewer's challenge decided (3.5) stands whatever its method while its inputs
      // are unchanged: the claim changed, or counter-evidence given, re-opens it — the routing of
      // the moment never overwrites it.
      const challenge = challengeHeld(one);
      const stands =
        (challenge !== undefined ||
          one.standing?.method === (toRead ? 'reading' : 'deterministic')) &&
        !needsVerifying(one.standing, now);
      if (stands) continue;
      if (toRead) due.push(one);
      else if (forReading) {
        decided.push(
          withChallengeInput(
            notAdmittedEntry(one.claim, one.outcome, factPaths(one.claim), reads, { round, at }),
            one.claim,
            challenge,
            reads,
          ),
        );
      } else if (one.outcome !== null) {
        decided.push(
          withChallengeInput(
            deterministicEntry(one.claim, one.outcome, factPaths(one.claim), reads, { round, at }),
            one.claim,
            challenge,
            reads,
          ),
        );
      }
    }
    const read = await this.read(ctx, workspace, due, reads, signal, { round, at, decided });
    await store.update((current) => withClaimVerdicts(current, [...decided, ...read]));
    return await this.findingOf(ctx, claims, round);
  }

  private claimsOrThrow(activityType: string, payload: TPayload): readonly Claim[] {
    try {
      return statedClaimsOf(this.contract.reviewProtocol, payload);
    } catch (error) {
      getLogger().error(
        { activityType, checkId: this.id, err: error },
        'claim_verifier.claims_unread',
      );
      throw new ClaimVerifierClaimsUnreadError(activityType, error);
    }
  }

  // The facts the claims are checked on, as the submit gate checked them: the judged gate
  // context's when the run's context carries them, else resolved here the same way through the
  // workspace (the base context a run starts with carries none). Undefined: neither — the claims
  // are checked on their files alone. A resolution that fails is logged, and the files alone it is.
  private async factsFor(
    ctx: CompletionContext<TPayload, TGateCtx>,
    claims: readonly Claim[],
    workspace: CompletionWorkspace,
  ): Promise<ClaimFacts | undefined> {
    const onContext = claimFactsOf(ctx.gateContext);
    if (onContext !== undefined || workspace.resolveClaimFacts === undefined) return onContext;
    try {
      return await workspace.resolveClaimFacts(claims);
    } catch (error) {
      getLogger().warn(
        { activityType: ctx.activityType, checkId: this.id, err: error },
        'claim_verifier.claim_facts_unread',
      );
      return undefined;
    }
  }

  // Each claim's deterministic outcome: on the facts (`checkClaims`, the claim rule's own), else
  // on its files alone. Null for a check that threw — then reading settles it (logged).
  private deterministicOf(
    activityType: string,
    claims: readonly Claim[],
    facts: ClaimFacts | undefined,
    reads: ReadonlyMap<string, WorktreeFileRead>,
  ): Map<string, ClaimCheck | null> {
    if (facts !== undefined) {
      return new Map(
        checkClaims(claims, facts, activityType).map(({ claim, check }) => [claim.id, check]),
      );
    }
    const files = claimFilesOf(reads);
    return new Map(
      claims.map((claim): [string, ClaimCheck | null] => {
        try {
          return [claim.id, checkClaim(claim, { files })];
        } catch (error) {
          getLogger().warn(
            { activityType, checkId: this.id, claimId: claim.id, err: error },
            'claim_verifier.deterministic_failed',
          );
          return [claim.id, null];
        }
      }),
    );
  }

  // The claims due for reading, verified in batches; each verified one as its verdict. A batch the
  // verifier cannot answer after every run fails the step — after what it did answer is recorded.
  private async read(
    ctx: CompletionContext<TPayload, TGateCtx>,
    workspace: CompletionWorkspace,
    due: readonly Seen[],
    reads: Map<string, WorktreeFileRead>,
    signal: AbortSignal | undefined,
    at: { round: number; at: string; decided: readonly ClaimVerdictEntry[] },
  ): Promise<ClaimVerdictEntry[]> {
    if (due.length === 0) return [];
    const ids = due.map((one) => one.claim.id);
    if (workspace.verifyClaims === undefined) {
      if (workspace.claimVerification === 'panel_member') {
        getLogger().debug({ checkId: this.id, claims: ids.length }, 'claim_verifier.panel_member');
        return [];
      }
      throw new ClaimVerifierNoWorkspaceError(ctx.activityType, 'verifier', ids);
    }
    const limits = completionLimits(ctx);
    const budget = {
      turnsPerClaim: limits.claimVerifierTurnsPerClaim,
      msPerClaim: limits.claimVerifierMsPerClaim,
    };
    const entries: ClaimVerdictEntry[] = [];
    for (let start = 0; start < due.length; start += CLAIM_VERIFIER_MAX_ITEMS_PER_CALL) {
      const batch = due.slice(start, start + CLAIM_VERIFIER_MAX_ITEMS_PER_CALL);
      const outcome = await verifyWithAttempts(
        workspace,
        batch,
        budget,
        limits.claimVerifierAttempts,
        signal,
      );
      for (const done of outcome.verified) {
        const one = batch.find((candidate) => candidate.claim.id === done.verification.claimId);
        if (one === undefined) continue;
        entries.push(
          withChallengeInput(
            await readingEntry(one.claim, done, workspace, reads, at),
            one.claim,
            challengeHeld(one),
            reads,
          ),
        );
      }
      if (outcome.failure !== undefined) {
        // What was verified stays verified; the rest is not, and the step fails on it.
        await this.setup.store.update((current) =>
          withClaimVerdicts(current, [...at.decided, ...entries]),
        );
        logUnavailable(ctx.activityType, outcome.failure, true);
        throw new ClaimVerifierUnavailableError(
          ctx.activityType,
          outcome.failure.reason,
          outcome.failure.pending,
          limits.claimVerifierAttempts,
          {
            ...(outcome.failure.detail !== undefined && { detail: outcome.failure.detail }),
            ...(outcome.failure.evidence !== undefined && { evidence: outcome.failure.evidence }),
          },
        );
      }
    }
    getLogger().info(
      {
        checkId: this.id,
        round: at.round,
        claims: entries.length,
        refuted: entries.filter((entry) => entry.verdict === 'refuted').length,
        undeterminable: entries.filter((entry) => entry.verdict === 'undeterminable').length,
      },
      'claim_verifier.verified',
    );
    return entries;
  }

  // What the doer is told: every claim of the submission whose standing verdict is `refuted` and
  // was not told yet — newly decided, carried from a revise's base, or decided before the doer's
  // last change of something else. A told one is re-recorded in this round when it was decided in
  // an earlier one, so the host marks it with this finding (`claimRound`).
  private async findingOf(
    ctx: CompletionContext<TPayload, TGateCtx>,
    claims: readonly Claim[],
    round: number,
  ): Promise<CompletionFinding | null> {
    const record = this.setup.store.read();
    const untold = claims.flatMap((claim) => {
      const standing = standingClaimVerdict(record, claim.id);
      if (standing === undefined || !isCurrent(standing, claim)) return [];
      if (standing.verdict !== 'refuted' || standing.exchange !== undefined) return [];
      return [{ claim, standing }];
    });
    if (untold.length === 0) return null;
    const at = new Date().toISOString();
    const told = untold.map(({ claim, standing }) => {
      const afterCounter = (standing.counterEvidence?.length ?? 0) > 0;
      const entry: ClaimVerdictEntry = {
        ...standing,
        round,
        at: standing.round === round ? standing.at : at,
        ...(afterCounter && this.setup.canAskPerson && { askOffered: true }),
      };
      return { claim, entry, afterCounter };
    });
    await this.setup.store.update((current) =>
      withClaimVerdicts(
        current,
        told.flatMap(({ entry, claim }) =>
          sameEntry(standingClaimVerdict(current, claim.id), entry) ? [] : [entry],
        ),
      ),
    );
    return {
      checkId: this.id,
      message:
        this.setup.side === 'reviewer'
          ? findingRefutedMessage(ctx.submitTool, told)
          : refutedMessage(ctx.submitTool, told, this.setup.canAskPerson),
      claimRound: round,
    };
  }
}

// ── reading ──────────────────────────────────────────────────────────────────

// One claim's verification and the verifier that gave it. Exported, with the reads and the two
// entry builders below, for the reviewer's challenge check (`claim-challenge-check.ts`, 3.5): the
// same verifier, the same verdicts.
export interface Verified {
  verification: ClaimVerification;
  verifier: Extract<ClaimVerifierResult, { ok: true }>['verifier'];
}

interface BatchFailure {
  reason: string;
  detail?: string;
  evidence?: string;
  pending: string[];
}

// One batch asked until every claim in it has a verification: what is still unanswered — a run
// that failed, timed out, spent its turns, answered out of shape or left a claim out — is asked
// again, up to `attempts` runs in all.
async function verifyWithAttempts(
  workspace: CompletionWorkspace,
  batch: readonly Seen[],
  budget: { turnsPerClaim: number; msPerClaim: number },
  attempts: number,
  signal: AbortSignal | undefined,
): Promise<{ verified: Verified[]; failure?: BatchFailure }> {
  const verified: Verified[] = [];
  let pending = [...batch];
  let last: Omit<BatchFailure, 'pending'> = { reason: 'omitted' };
  for (let attempt = 1; attempt <= attempts && pending.length > 0; attempt += 1) {
    const result = await askOnce(workspace, pending, budget, signal);
    const answered = answeredOf(result, pending);
    verified.push(...answered.verified);
    pending = answered.pending;
    last = answered.last;
    if (pending.length > 0 && attempt < attempts) {
      logUnavailable('', { ...last, pending: pending.map((one) => one.claim.id) }, false);
    }
    if (signal?.aborted === true) break;
  }
  if (pending.length === 0) return { verified };
  return { verified, failure: { ...last, pending: pending.map((one) => one.claim.id) } };
}

// What one run answered of the claims still pending: the verifications of those it was asked, what
// is still pending, and why (`omitted`, or the run's own failure).
function answeredOf(
  result: ClaimVerifierResult,
  pending: readonly Seen[],
): { verified: Verified[]; pending: Seen[]; last: Omit<BatchFailure, 'pending'> } {
  if (!result.ok) {
    return {
      verified: [],
      pending: [...pending],
      last: {
        reason: result.reason,
        ...(result.detail !== undefined && { detail: result.detail }),
        ...(result.evidence !== undefined && { evidence: result.evidence }),
      },
    };
  }
  const asked = new Set(pending.map((one) => one.claim.id));
  const verified = result.verifications
    .filter((verification) => asked.has(verification.claimId))
    .map((verification) => ({ verification, verifier: result.verifier }));
  const done = new Set(verified.map(({ verification }) => verification.claimId));
  const left = pending.filter((one) => !done.has(one.claim.id));
  return {
    verified,
    pending: left,
    last: { reason: 'omitted', detail: `the verifier left ${countOf(left.length, 'claim')} out` },
  };
}

async function askOnce(
  workspace: CompletionWorkspace,
  batch: readonly Seen[],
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
    // The port never throws; a call that does is a failed call.
    return { ok: false, reason: 'failed', detail: errorMessage(error) };
  }
}

// What the verifier is asked of one claim: its kind, subject and expected (never shown to the
// model — the adapter compares) and, with counter-evidence, the doer's statement, its places and
// what the verifier answered before. A claim a reviewer's challenge decided (3.5) is asked with
// that challenge's places too: both evidence sets, the reviewer's and the doer's.
function itemOf(one: Seen): ClaimVerifierItem {
  const { claim, standing } = one;
  const counter = normalisedCounterEvidence(claim.counterEvidence);
  const challenge = challengeHeld(one);
  return {
    claimId: claim.id,
    kind: claim.kind,
    subject: claim.subject,
    expected: claim.expected,
    ...(challenge !== undefined && {
      challenge: {
        locators: challenge.locators,
        ...(standing?.method === 'reading' && {
          previous: {
            ...(standing.reason !== undefined && { answer: standing.reason }),
            evidence: standing.evidence,
          },
        }),
      },
    }),
    ...(counter.length > 0 && {
      counterEvidence: {
        statement: claim.statement,
        locators: counter,
        ...(standing?.method === 'reading' && {
          previous: {
            ...(standing.reason !== undefined && { answer: standing.reason }),
            evidence: standing.evidence,
          },
        }),
      },
    }),
  };
}

// A reading verdict: the verification, and the digest of every file it read — the subject, what the
// verifier read and traced, the counter-evidence's files — read now for those not read yet.
export async function readingEntry(
  claim: Claim,
  done: Verified,
  workspace: CompletionWorkspace,
  reads: Map<string, WorktreeFileRead>,
  at: { round: number; at: string },
): Promise<ClaimVerdictEntry> {
  const { verification, verifier } = done;
  const counter = normalisedCounterEvidence(claim.counterEvidence);
  const paths = [
    ...new Set([
      claim.subject.path,
      ...verification.filesRead,
      ...verification.evidence.map((span) => span.path),
      ...counterEvidencePaths(counter),
    ]),
  ];
  const missing = paths.filter((path) => !reads.has(path));
  if (missing.length > 0) {
    for (const [path, read] of await readAll(workspace, missing)) reads.set(path, read);
  }
  const inputReads = readsOf(paths, contentsOf(reads));
  const reason =
    verification.verdict === 'undeterminable'
      ? (verification.cannotTell ?? `the verifier answered ${quoted(verification.answer, 200)}`)
      : verification.answer;
  return {
    claimId: claim.id,
    verdict: verification.verdict,
    evidence: verification.evidence,
    method: 'reading',
    verifier,
    inputsDigest: claimInputsDigest({ claim, reads: inputReads, counterEvidence: counter }),
    claimDigest: claimDigest(claim),
    reads: inputReads,
    ...(counter.length > 0 && { counterEvidence: counter }),
    reason: oneLine(reason, 500),
    round: at.round,
    at: at.at,
  };
}

// The reviewer's challenge the claim's standing verdict was decided on (3.5), while the claim is
// the one it was decided on; undefined otherwise. A challenge stays an input of every verdict after
// it on that claim — the doer cannot verify it away.
function challengeHeld(one: Pick<Seen, 'claim' | 'standing'>): ClaimChallengeInput | undefined {
  const { standing } = one;
  if (standing?.challenge === undefined) return undefined;
  return standing.claimDigest === claimDigest(one.claim)
    ? normalisedChallenge(standing.challenge)
    : undefined;
}

/**
 * A verdict entry as decided on a reviewer's challenge (3.5): the challenge recorded, its places'
 * files among the reads, and the digest taken over them all. No challenge: the entry as it is.
 */
export function withChallengeInput(
  entry: ClaimVerdictEntry,
  claim: Claim,
  challenge: ClaimChallengeInput | undefined,
  reads: ReadonlyMap<string, WorktreeFileRead>,
): ClaimVerdictEntry {
  const held = normalisedChallenge(challenge);
  if (held === undefined) return entry;
  const inputReads = readsOf(
    [...entry.reads.map((read) => read.path), ...counterEvidencePaths(held.locators)],
    contentsOf(reads),
  );
  return {
    ...entry,
    reads: inputReads,
    challenge: held,
    inputsDigest: claimInputsDigest({
      claim,
      reads: inputReads,
      counterEvidence: entry.counterEvidence,
      challenge: held,
    }),
  };
}

// ── deterministic ────────────────────────────────────────────────────────────

// A deterministic verdict: the check's outcome, and the digest of every file it read — the
// subject and the facts' files (`factPathsOf`).
export function deterministicEntry(
  claim: Claim,
  outcome: ClaimCheck,
  factPaths: readonly string[],
  reads: ReadonlyMap<string, WorktreeFileRead>,
  { round, at }: { round: number; at: string },
): ClaimVerdictEntry {
  const counter = normalisedCounterEvidence(claim.counterEvidence);
  const inputReads = readsOf(
    [...pathsToVerify(undefined, claim, counter), ...factPaths],
    contentsOf(reads),
  );
  const base = {
    claimId: claim.id,
    method: 'deterministic' as const,
    verifier: null,
    inputsDigest: claimInputsDigest({ claim, reads: inputReads, counterEvidence: counter }),
    claimDigest: claimDigest(claim),
    reads: inputReads,
    ...(counter.length > 0 && { counterEvidence: counter }),
    round,
    at,
  };
  switch (outcome.outcome) {
    case 'holds': {
      return {
        ...base,
        verdict: 'holds',
        evidence: outcome.evidence === undefined ? [] : [spanOf(outcome.evidence)],
      };
    }
    case 'refuted': {
      return {
        ...base,
        verdict: 'refuted',
        evidence: [spanOf(outcome.evidence)],
        reason: oneLine(outcome.evidence.found, 500),
      };
    }
    case 'undeterminable': {
      return {
        ...base,
        verdict: 'undeterminable',
        evidence: outcome.evidence === undefined ? [] : [spanOf(outcome.evidence)],
        reason: oneLine(`${outcome.why}: ${outcome.reason}`, 500),
      };
    }
    case 'unreadable': {
      return {
        ...base,
        verdict: 'undeterminable',
        evidence: [],
        reason: `unreadable: ${outcome.path} (${outcome.why})`,
      };
    }
  }
}

// A claim left for reading whose kind is not admitted to it (3.3): not read, `undeterminable`, its
// reason saying it is the doer's assumption — on the inputs the deterministic check read, so it is
// recorded again only when one of them, or the claim, changes.
export function notAdmittedEntry(
  claim: Claim,
  outcome: ClaimCheck | null,
  factPaths: readonly string[],
  reads: ReadonlyMap<string, WorktreeFileRead>,
  at: { round: number; at: string },
): ClaimVerdictEntry {
  const left: Extract<ClaimCheck, { outcome: 'undeterminable' }> =
    outcome?.outcome === 'undeterminable'
      ? outcome
      : { outcome: 'undeterminable', why: 'needs_reading', reason: 'the check failed' };
  return {
    ...deterministicEntry(claim, left, factPaths, reads, at),
    reason: oneLine(
      `${CLAIM_NOT_ADMITTED}: \`${claim.kind}\` claims are not verified by reading, and the deterministic check left this one undecided (${left.why}) — an assumption, not evidence for a must`,
      500,
    ),
  };
}

// Every file a claim's deterministic check stood on (`claim-facts.ts`): the reads it needed — the
// subject, a setting's places, a command's package.json chain and script entry — the file declaring
// a setting found in the registry, and the policy file that gives an area.
export function factPathsOf(claim: Claim, facts: ClaimFacts): string[] {
  const paths = [...(facts.needs.get(claim.id) ?? [])];
  if (claim.kind === 'setting' && claim.subject.symbol !== undefined) {
    const setting = facts.inputs.settings?.get(claim.subject.symbol);
    if (typeof setting === 'object' && 'default' in setting && setting.at !== undefined) {
      paths.push(setting.at.path);
    }
  }
  if (claim.kind === 'area') {
    const area = facts.inputs.areas?.get(claim.subject.path);
    if (typeof area === 'object' && area.policy !== undefined) paths.push(area.policy);
  }
  return [...new Set(paths)];
}

function spanOf(evidence: {
  path: string;
  line?: number;
  read?: string;
  found: string;
}): ClaimEvidenceSpan {
  return {
    path: evidence.path,
    ...(evidence.line !== undefined && { line: evidence.line }),
    ...(evidence.read !== undefined && { text: oneLine(evidence.read, 500) }),
    found: oneLine(evidence.found, 500),
  };
}

// ── the worktree ─────────────────────────────────────────────────────────────

// Every path read through the workspace (in batches under its per-call cap), by repo path; a read
// that throws leaves its paths unreadable.
export async function readAll(
  workspace: CompletionWorkspace,
  paths: readonly string[],
): Promise<Map<string, WorktreeFileRead>> {
  const unique = [...new Set(paths)];
  const reads = new Map<string, WorktreeFileRead>();
  if (unique.length === 0 || workspace.readFiles === undefined) return reads;
  let got: readonly WorktreeFileRead[] = [];
  try {
    got = await workspace.readFiles(unique);
  } catch (error) {
    getLogger().warn(
      { checkId: CLAIM_VERIFIER_CHECK_ID, paths: unique.length, err: error },
      'claim_verifier.worktree_read_failed',
    );
  }
  const byPath = new Map(got.map((read) => [read.path, read]));
  for (const path of unique) {
    reads.set(path, byPath.get(path) ?? { path, content: null, notChecked: 'unreadable' });
  }
  return reads;
}

export function contentsOf(
  reads: ReadonlyMap<string, WorktreeFileRead>,
): Map<string, string | null> {
  return new Map([...reads].map(([path, read]) => [path, read.content]));
}

// The reads as the deterministic checks take them: text, nothing at the path, or why not read.
export function claimFilesOf(
  reads: ReadonlyMap<string, WorktreeFileRead>,
): Map<string, ClaimFileRead> {
  return new Map(
    [...reads].map(([path, read]): [string, ClaimFileRead] => {
      if (read.content !== null) return [path, { read: 'ok', content: read.content }];
      if (read.notChecked === 'absent') return [path, { read: 'absent' }];
      const why: ClaimReadFailure = read.notChecked ?? 'unreadable';
      return [path, { read: why }];
    }),
  );
}

// ── the record ───────────────────────────────────────────────────────────────

// A verdict on this very claim, with this very counter-evidence.
function isCurrent(entry: ClaimVerdictEntry, claim: Claim): boolean {
  const counter = normalisedCounterEvidence(claim.counterEvidence);
  const held = normalisedCounterEvidence(entry.counterEvidence);
  return (
    entry.claimDigest === claimDigest(claim) &&
    held.length === counter.length &&
    held.every((locator, index) => locator === counter.at(index))
  );
}

function sameEntry(a: ClaimVerdictEntry | undefined, b: ClaimVerdictEntry): boolean {
  return a?.round === b.round && a.inputsDigest === b.inputsDigest && a.askOffered === b.askOffered;
}

/**
 * The claims whose standing refutation holds the accepted submission for a dispute (3.4): refuted
 * after counter-evidence, the ask offered and the finding sent, on the very claim the submission
 * states. While one is, the run may ask the person though it submitted, and its ask ends the
 * attempt instead of the submission delivering.
 */
export function claimDisputeHeld(
  record: ValidationRecord | undefined,
  claims: readonly Claim[],
): { claim: Claim; verdict: ClaimVerdictEntry }[] {
  if (record === undefined) return [];
  return claims.flatMap((claim) => {
    const standing = standingClaimVerdict(record, claim.id);
    if (
      standing?.verdict !== 'refuted' ||
      standing.askOffered !== true ||
      standing.exchange !== 'sent' ||
      !isCurrent(standing, claim)
    ) {
      return [];
    }
    return [{ claim, verdict: standing }];
  });
}

/**
 * One ask on a claim dispute (3.4): the log line `claim_verifier.dispute_asked`, with both evidence
 * sets — the doer's counter-evidence and the verifier's — and the run's ids from its frame; and the
 * bench entry (`IClaimDisputes`), where one is wired. Best-effort: never throws.
 */
export async function recordClaimDispute(
  disputes: IClaimDisputes | undefined,
  run: { changeRequestId: string; activityRecordId: string; activityType: string; stepKey: string },
  askId: string,
  held: readonly { claim: Claim; verdict: ClaimVerdictEntry }[],
): Promise<void> {
  const claims = held.map(({ claim, verdict }) => ({ claim, verdict: wireClaimVerdict(verdict) }));
  getLogger().info(
    {
      askId,
      activityType: run.activityType,
      claims: claims.map(({ claim, verdict }) => ({
        claimId: claim.id,
        kind: claim.kind,
        counterEvidence: claim.counterEvidence ?? [],
        verifierEvidence: verdict.evidence,
        verifierAnswer: verdict.reason,
        verifier: verdict.verifier,
      })),
    },
    'claim_verifier.dispute_asked',
  );
  try {
    await disputes?.record({
      at: new Date().toISOString(),
      askId,
      changeRequestId: run.changeRequestId,
      activityRecordId: run.activityRecordId,
      activityType: run.activityType,
      stepKey: run.stepKey,
      claims,
    });
  } catch (error) {
    // The port never throws; one that does costs the bench an entry, never the ask.
    getLogger().warn({ askId, err: error }, 'claim_verifier.dispute_unrecorded');
  }
}

// ── what the doer is told ────────────────────────────────────────────────────

const QUOTE_MAX = 240;
const SPANS_SHOWN = 6;

function refutedMessage(
  submitTool: string,
  told: readonly { claim: Claim; entry: ClaimVerdictEntry; afterCounter: boolean }[],
  canAsk: boolean,
): string {
  const fresh = told.filter((one) => !one.afterCounter);
  const standing = told.filter((one) => one.afterCounter);
  const parts: string[] = [];
  if (fresh.length > 0) {
    const which = fresh.length === 1 ? 'a claim' : countOf(fresh.length, 'claim');
    parts.push(
      `The verifier checked ${which} you state about the existing code and found ${fresh.length === 1 ? 'it does' : 'they do'} not hold:`,
      '',
      ...fresh.map(({ claim, entry }) => claimLine(claim, entry)),
      '',
      `For each: change the claim — and what in your work relies on it — or remove it, then call \`${submitTool}\` again with the whole payload. If you hold a claim is right as stated, keep it and add \`counterEvidence\` to it: the \`path:line\` places that show it holds, no argument. The verifier reads them and answers again; that answer stands.`,
    );
  }
  if (standing.length > 0) {
    if (parts.length > 0) parts.push('');
    parts.push(
      `The verifier read the places you gave and still finds ${standing.length === 1 ? 'this claim does' : 'these claims do'} not hold:`,
      '',
      ...standing.map(({ claim, entry }) => claimLine(claim, entry)),
      '',
      canAsk
        ? `Change or remove each, then call \`${submitTool}\` again. If you still hold one is right, ask the person with \`ask_person\` before anything else: one question per claim, stating the claim, your places and the verifier’s, with your recommendation — the person decides. Asking ends this attempt; the session resumes with the answer.`
        : `Change or remove each, then call \`${submitTool}\` again. Kept as it is, it is delivered refuted, with the verifier’s evidence, for the reviewers.`,
    );
  }
  return parts.join('\n');
}

// What a code reviewer is told (11.3): its findings' claims the verifier found do not hold. A
// blocking finding resting on one is refused at its next submit (`finding-claim-rule.ts`).
function findingRefutedMessage(
  submitTool: string,
  told: readonly { claim: Claim; entry: ClaimVerdictEntry; afterCounter: boolean }[],
): string {
  const standing = told.some((one) => one.afterCounter);
  return [
    `The verifier read the code your ${told.length === 1 ? 'finding states a claim' : 'findings state claims'} about and found ${told.length === 1 ? 'it does' : 'they do'} not hold:`,
    '',
    ...told.map(({ claim, entry }) => claimLine(claim, entry)),
    '',
    `For each: change the claim to what the code does and the finding with it, or drop the finding${standing ? '' : ' — or, if you hold the claim is right as stated, keep it and add `counterEvidence` to it: the `path:line` places that show it holds, no argument; the verifier reads them and answers again, and that answer stands'}. Then call \`${submitTool}\` again with the whole payload. A submit that keeps a blocking finding on a refuted claim is refused; a finding left as it is reaches the developer marked refuted, with the verifier’s evidence.`,
  ].join('\n');
}

function claimLine(claim: Claim, entry: ClaimVerdictEntry): string {
  const spans = andMore(
    entry.evidence.map(
      (span) =>
        `\`${spanLocator(span)}\`` +
        (span.found === undefined ? '' : ` (${oneLine(span.found, 120)})`),
    ),
    SPANS_SHOWN,
  );
  const found = entry.reason === undefined ? '' : ` It found: ${quoted(entry.reason, QUOTE_MAX)}.`;
  const traced = spans.length === 0 ? '' : ` It rests on: ${spans.join(', ')}.`;
  return `- \`${claim.id}\` (${claim.kind}) ${quoted(claim.statement, QUOTE_MAX)}.${found}${traced}`;
}

function spanLocator(span: ClaimEvidenceSpan): string {
  return span.line === undefined ? span.path : `${span.path}:${String(span.line)}`;
}

function logUnavailable(activityType: string, failure: BatchFailure, final: boolean): void {
  const fields = {
    ...(activityType !== '' && { activityType }),
    checkId: CLAIM_VERIFIER_CHECK_ID,
    reason: failure.reason,
    claims: failure.pending,
    ...(failure.detail !== undefined && { detail: failure.detail }),
    ...(failure.evidence !== undefined && { evidence: failure.evidence }),
  };
  if (final) getLogger().error(fields, 'claim_verifier.unavailable');
  else getLogger().warn(fields, 'claim_verifier.unavailable');
}
