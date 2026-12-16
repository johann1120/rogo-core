// A claim the panel's members state differently is verified before the consolidator writes
// (verified-review-cycle 9.2): each member's version of every `disagreed` group (`member-claims.ts`,
// `disagreedClaimsOf`) is put to the one claim verifier, and the verdicts ride on the consolidator's
// panel context into its brief, beside the versions they settle (`renderMemberClaims`).
//
// The verifier is the one the doer's submit is checked by (`completion/claim-verifier-check.ts`), on
// the same terms and through the same workspace (`CompletionWorkspace`): the deterministic checks
// first, on the facts resolved as the submit gate resolves them (`resolveClaimFacts`) or on the
// claims' files alone; a claim they leave to reading goes to the reading verifier only for a kind
// the bench admitted (`readingAdmitted`, 3.3), any other is `undeterminable`, not admitted. Each
// version is asked on its own — the verifier asks the claim's open question, never its answer, and
// compares what it finds to that version's `expected` — so two versions of one claim are two items
// in one batch. A member's `counterEvidence` is not sent: no verdict of this verifier was answered
// by it, and the question stays open. A claim the members agree on, or one member alone states, is
// not asked here: nothing is disputed, and the consolidator's own claims are verified at its submit.
//
// No silent skip. What cannot be verified is `not_verified` with its reason, for every version it
// covers, and logged — never a pass, never a refutation:
//
//   no workspace, or one that reads no files   every version, `no workspace to read the claims in`
//   reading due, no verifier in the workspace  those versions, `no claim verifier`
//   the verifier fails, times out, spends its budget, answers out of shape or leaves one out
//                                              asked again up to `attempts` runs; then those
//                                              versions, with the verifier's reason
//   anything of ours throws                    every version not yet verified, with the error
//
// It does not fail the consolidator's step, unlike the submit's check: its verdicts are what the
// consolidator is told, not what is delivered. The consolidator states no version it was not given
// a verdict for (the lead block, `panel-consolidate-detailed-design.md`), and whatever claim it does
// state is verified at its own submit by the check that fails the step when it cannot verify.
//
// No port getter: the caller hands the workspace (structured-contract-not-to-port-getters).

import type { Claim, ClaimVerdictMethod } from '@rogo/api-schemas';
import { countOf, errorMessage, oneLine } from '@rogo/api-schemas/primitives';
import type { ClaimVerifierResult } from '../../../../governance/core/ports/ClaimVerifier.port.js';
import { getLogger } from '../../../../logger.js';
import {
  type ClaimCheck,
  checkClaim,
  pathsToVerify,
} from '../../../../shared/core/domain/citation/index.js';
import type { PanelClaimVerdict } from '../../domain/activity-panel.js';
import type { ClaimFacts } from '../claim-facts.js';
import { checkClaims, claimDispositionOf } from '../claim-rule.js';
import { CLAIM_NOT_ADMITTED, readingAdmitted } from '../completion/claim-reading-admission.js';
import {
  CLAIM_VERIFIER_MAX_ITEMS_PER_CALL,
  claimFilesOf,
  deterministicEntry,
  factPathsOf,
  readAll,
  readingEntry,
  type Verified,
} from '../completion/claim-verifier-check.js';
import type { CompletionWorkspace } from '../completion/completion-check.js';
import type { ClaimVerdictEntry } from '../validation-record.js';
import type { WorktreeFileRead } from '../worktree-read.js';
import type { ClaimGroup } from './member-claims.js';

// What one verification of a panel's disagreed claims is run with.
export interface DisagreedClaimsRun {
  // The step's activity type: what the checks and the log lines name.
  activityType: string;
  // The reading verifier's budget per claim and its runs per batch (`harnesses.headless.
  // claimVerifier.*`, the run's frozen caps).
  budget: { turnsPerClaim: number; msPerClaim: number };
  attempts: number;
  signal?: AbortSignal;
}

// One member's version, as it is asked: under an id unique across the panel (`k<n>`, in order) —
// members' own ids repeat — and without its counter-evidence.
interface Asked {
  member: string;
  memberClaimId: string;
  claim: Claim;
}

/**
 * Every member's version of every disagreed group, verified: one `PanelClaimVerdict` per version,
 * in group order, then panel order. `[]` for no disagreed group. Never throws.
 */
export async function verifyDisagreedClaims(
  groups: readonly ClaimGroup[],
  workspace: CompletionWorkspace | undefined,
  run: DisagreedClaimsRun,
): Promise<PanelClaimVerdict[]> {
  const asked = askedOf(groups);
  if (asked.length === 0) return [];
  const verdicts = new Map<string, PanelClaimVerdict>();
  try {
    await verifyInto(verdicts, asked, workspace, run);
  } catch (error) {
    getLogger().error(
      { activityType: run.activityType, err: error },
      'panel.disagreed_claims.check_failed',
    );
    for (const one of asked) {
      if (!verdicts.has(one.claim.id)) {
        verdicts.set(
          one.claim.id,
          notVerified(one, `the verification failed: ${errorMessage(error)}`),
        );
      }
    }
  }
  const out = asked.map(
    (one) => verdicts.get(one.claim.id) ?? notVerified(one, 'the verifier gave no verdict'),
  );
  logOutcome(run.activityType, groups.length, out);
  return out;
}

function askedOf(groups: readonly ClaimGroup[]): Asked[] {
  return groups
    .flatMap((group) => group.statements)
    .map(({ member, claim }, index): Asked => {
      const sent: Claim = { ...claim, id: `k${String(index + 1)}` };
      Reflect.deleteProperty(sent, 'counterEvidence');
      return { member, memberClaimId: claim.id, claim: sent };
    });
}

async function verifyInto(
  verdicts: Map<string, PanelClaimVerdict>,
  asked: readonly Asked[],
  workspace: CompletionWorkspace | undefined,
  run: DisagreedClaimsRun,
): Promise<void> {
  if (workspace?.readFiles === undefined) {
    for (const one of asked) {
      verdicts.set(one.claim.id, notVerified(one, 'no workspace to read the claims in'));
    }
    return;
  }
  const claims = asked.map((one) => one.claim);
  const facts = await factsFor(run.activityType, claims, workspace);
  const factPaths = (claim: Claim): string[] =>
    facts === undefined ? [] : factPathsOf(claim, facts);
  const reads = await readAll(
    workspace,
    claims.flatMap((claim) => [...pathsToVerify(undefined, claim), ...factPaths(claim)]),
  );
  const outcomes = outcomesOf(run.activityType, claims, facts, reads);
  const at = { round: 1, at: new Date().toISOString() };
  const toRead: Asked[] = [];
  for (const one of asked) {
    const outcome = outcomes.get(one.claim.id) ?? null;
    if (outcome !== null && claimDispositionOf(outcome) !== 'for_reading') {
      const entry = deterministicEntry(one.claim, outcome, factPaths(one.claim), reads, at);
      verdicts.set(one.claim.id, verifiedOf(one, entry, 'deterministic'));
    } else if (readingAdmitted(one.claim.kind)) {
      toRead.push(one);
    } else {
      verdicts.set(one.claim.id, notAdmitted(one, outcome));
    }
  }
  await readInto(verdicts, toRead, workspace, { reads, at }, run);
}

// The versions due for reading, put to the reading verifier in batches; each one it could not
// answer `not_verified` with why.
async function readInto(
  verdicts: Map<string, PanelClaimVerdict>,
  toRead: readonly Asked[],
  workspace: CompletionWorkspace,
  read: { reads: Map<string, WorktreeFileRead>; at: { round: number; at: string } },
  run: DisagreedClaimsRun,
): Promise<void> {
  if (toRead.length === 0) return;
  if (workspace.verifyClaims === undefined) {
    for (const one of toRead) verdicts.set(one.claim.id, notVerified(one, 'no claim verifier'));
    return;
  }
  for (let start = 0; start < toRead.length; start += CLAIM_VERIFIER_MAX_ITEMS_PER_CALL) {
    const batch = toRead.slice(start, start + CLAIM_VERIFIER_MAX_ITEMS_PER_CALL);
    const outcome = await askWithAttempts(workspace, batch, run);
    for (const done of outcome.verified) {
      const one = batch.find((candidate) => candidate.claim.id === done.verification.claimId);
      if (one === undefined) continue;
      const entry = await readingEntry(one.claim, done, workspace, read.reads, read.at);
      verdicts.set(one.claim.id, verifiedOf(one, entry, 'reading'));
    }
    for (const one of outcome.pending) verdicts.set(one.claim.id, notVerified(one, outcome.why));
  }
}

// A version's verdict, from the verdict entry the submit's check would record for it.
function verifiedOf(
  one: Asked,
  entry: Pick<ClaimVerdictEntry, 'verdict' | 'evidence' | 'reason'>,
  method: ClaimVerdictMethod,
): PanelClaimVerdict {
  return {
    member: one.member,
    claimId: one.memberClaimId,
    status: 'verified',
    verdict: entry.verdict,
    method,
    evidence: entry.evidence,
    ...(entry.reason !== undefined && { reason: entry.reason }),
  };
}

// The facts the claims are checked on, resolved as the submit gate resolves them; undefined when
// the workspace resolves none or the resolution fails (logged) — the claims' files alone then.
async function factsFor(
  activityType: string,
  claims: readonly Claim[],
  workspace: CompletionWorkspace,
): Promise<ClaimFacts | undefined> {
  if (workspace.resolveClaimFacts === undefined) return undefined;
  try {
    return await workspace.resolveClaimFacts(claims);
  } catch (error) {
    getLogger().warn({ activityType, err: error }, 'panel.disagreed_claims.claim_facts_unread');
    return undefined;
  }
}

// Each version's deterministic outcome: on the facts (the claim rule's own `checkClaims`), else on
// its files alone. Null for a check that threw — then reading settles it (logged), as the submit's.
function outcomesOf(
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
          { activityType, claimId: claim.id, err: error },
          'panel.disagreed_claims.deterministic_failed',
        );
        return [claim.id, null];
      }
    }),
  );
}

// One batch asked until every version in it has a verification, up to `attempts` runs: what is
// still pending after the last, and the last run's reason.
async function askWithAttempts(
  workspace: CompletionWorkspace,
  batch: readonly Asked[],
  run: DisagreedClaimsRun,
): Promise<{ verified: Verified[]; pending: Asked[]; why: string }> {
  const verified: Verified[] = [];
  let pending = [...batch];
  let why = 'the verifier gave no verdict';
  for (let attempt = 1; attempt <= run.attempts && pending.length > 0; attempt += 1) {
    const result = await askOnce(workspace, pending, run);
    if (result.ok) {
      const asked = new Set(pending.map((one) => one.claim.id));
      const answered = result.verifications
        .filter((verification) => asked.has(verification.claimId))
        .map((verification) => ({ verification, verifier: result.verifier }));
      verified.push(...answered);
      const done = new Set(answered.map(({ verification }) => verification.claimId));
      pending = pending.filter((one) => !done.has(one.claim.id));
      why = `the verifier left ${countOf(pending.length, 'claim')} out`;
    } else {
      why = `the verifier is unavailable (${result.reason}${
        result.detail === undefined ? '' : `: ${oneLine(result.detail, 200)}`
      })`;
    }
    if (pending.length > 0) {
      getLogger().warn(
        {
          activityType: run.activityType,
          attempt,
          pending: pending.length,
          why,
          ...(!result.ok && result.evidence !== undefined && { evidence: result.evidence }),
        },
        'panel.disagreed_claims.unavailable',
      );
    }
    if (run.signal?.aborted === true) break;
  }
  return { verified, pending, why };
}

async function askOnce(
  workspace: CompletionWorkspace,
  batch: readonly Asked[],
  run: DisagreedClaimsRun,
): Promise<ClaimVerifierResult> {
  if (workspace.verifyClaims === undefined) {
    return { ok: false, reason: 'failed', detail: 'the workspace has no verifier to ask' };
  }
  try {
    return await workspace.verifyClaims({
      items: batch.map(({ claim }) => ({
        claimId: claim.id,
        kind: claim.kind,
        subject: claim.subject,
        expected: claim.expected,
      })),
      budget: run.budget,
      ...(run.signal !== undefined && { signal: run.signal }),
    });
  } catch (error) {
    // The port never throws; a call that does is a failed call.
    return { ok: false, reason: 'failed', detail: errorMessage(error) };
  }
}

function notVerified(one: Asked, reason: string): PanelClaimVerdict {
  return { member: one.member, claimId: one.memberClaimId, status: 'not_verified', reason };
}

// A version left to reading whose kind is not admitted to it (3.3): not read — `undeterminable`, the
// doer's assumption, as the submit's check records it.
function notAdmitted(one: Asked, outcome: ClaimCheck | null): PanelClaimVerdict {
  const why = outcome?.outcome === 'undeterminable' ? outcome.why : 'needs_reading';
  return {
    member: one.member,
    claimId: one.memberClaimId,
    status: 'verified',
    verdict: 'undeterminable',
    method: 'deterministic',
    evidence: [],
    reason: `${CLAIM_NOT_ADMITTED}: \`${one.claim.kind}\` claims are not verified by reading, and the deterministic check left this one undecided (${why})`,
  };
}

function logOutcome(activityType: string, groups: number, verdicts: readonly PanelClaimVerdict[]) {
  const count = (test: (verdict: PanelClaimVerdict) => boolean): number =>
    verdicts.filter((verdict) => test(verdict)).length;
  getLogger().info(
    {
      activityType,
      groups,
      versions: verdicts.length,
      holds: count((v) => v.status === 'verified' && v.verdict === 'holds'),
      refuted: count((v) => v.status === 'verified' && v.verdict === 'refuted'),
      undeterminable: count((v) => v.status === 'verified' && v.verdict === 'undeterminable'),
      notVerified: count((v) => v.status === 'not_verified'),
    },
    'panel.disagreed_claims.verified',
  );
}
