// The claim rule at the submit gate (verified-review-cycle 2.3): every claim a doer's delivery
// states (`claimsOf`, through its review-protocol adapter) checked against the code by the
// deterministic checks (`checkClaim`) on the facts its submit read (`claim-facts.ts`) — appended to
// `judgeGate` by capability, like the protocol rule: nothing here knows an activity, and a contract
// whose adapter states no claims (every non-adopter, every reviewer) gets nothing from it.
//
// What each outcome does to the submit (`claimDispositionOf`):
//
//   holds                      nothing
//   refuted                    `claim_refuted` — refused with the evidence: the line read and what
//                              is there. The doer corrects the claim and what relies on it.
//   undeterminable, restate    `claim_unsupported` — the claim as stated is one the check cannot
//                              settle: `malformed` (its subject or expected does not fit its kind),
//                              `unparsed` (a flag claimed of a script that is not TS/JS),
//                              `ambiguous` (the section it names is not one section),
//                              `not_declared_here` (the name is only referenced at the subject),
//                              `no_log_call` (no log call at the subject emits the event),
//                              `not_an_object_literal` (the fields are not written where they are
//                              logged). Each says how to restate it so it can be checked, or to
//                              drop it.
//   undeterminable, reading    passes — only reading the code settles it: `needs_reading` (`order`,
//                              a script that runs no file of its own), `unresolved_spread`,
//                              `sites_disagree`, `value_not_checked`. The claim as stated is not
//                              at fault. Phase 3's reading verifier takes these
//                              (`CLAIMS_FOR_READING`); until then they are not checked.
//   undeterminable, Rogo's     passes, not checked — the facts were not there to read:
//                              `missing_input`, `fact_unknown` (no code map, no settings
//                              declaration found, a package.json that does not parse)
//   unreadable                 a read the check needed failed — not the doer's to fix by restating
//                              the claim, so the refusal carries the reader's reason:
//                              `claim_unreadable` (outside the worktree, not a file, over the size
//                              cap, an I/O failure) and `claim_read_cap` (past the claims' file cap,
//                              `MAX_CLAIM_FILES`). The same payload draws the same refusal on every
//                              submit, and a run refused that way `harnesses.headless.maxRejectedSubmits`
//                              times in a row stops (`rejected_submits`), its step failing as
//                              `validation/submit_rejected` with the refusal as its last word — a
//                              person's to decide. The reads are bounded by the cap; nothing past it
//                              is ever read.
//
// Pure: the facts are data on the gate context; a check that throws is logged and not checked.

import type { Claim } from '@rogo/api-schemas';
import { oneLine } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import type {
  ClaimCheck,
  ClaimEvidence,
  ClaimReadFailure,
  UndeterminableWhy,
} from '../../../shared/core/domain/citation/index.js';
import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';
import { statedClaimsOf } from '../review-protocol/adapter.js';
import type { ClaimFacts } from './claim-facts.js';
import { claimFactsOf, claimOutcomeOf } from './claim-facts.js';
import type { GateFinding } from './gate-findings.js';
import { MAX_CITED_FILE_BYTES, MAX_CLAIM_FILES } from './worktree-read.js';

// ── dispositions ─────────────────────────────────────────────────────────────

/** What an outcome does to the submit (file header). */
export type ClaimDisposition =
  | 'holds'
  | 'refuted'
  | 'unsupported'
  | 'for_reading'
  | 'not_checked'
  | 'unreadable'
  | 'read_cap';

/** The undeterminable reasons the doer restates the claim for. */
export const CLAIMS_TO_RESTATE: ReadonlySet<UndeterminableWhy> = new Set([
  'malformed',
  'unparsed',
  'ambiguous',
  'not_declared_here',
  'no_log_call',
  'not_an_object_literal',
]);

/**
 * The undeterminable reasons only reading the code settles: not a refusal. Phase 3's reading
 * verifier (verified-review-cycle 3.2) takes the claims with these, which pass until then.
 */
export const CLAIMS_FOR_READING: ReadonlySet<UndeterminableWhy> = new Set([
  'needs_reading',
  'unresolved_spread',
  'sites_disagree',
  'value_not_checked',
]);

export function claimDispositionOf(check: ClaimCheck): ClaimDisposition {
  switch (check.outcome) {
    case 'holds':
    case 'refuted': {
      return check.outcome;
    }
    case 'unreadable': {
      return check.why === 'over_file_cap' ? 'read_cap' : 'unreadable';
    }
    case 'undeterminable': {
      if (CLAIMS_TO_RESTATE.has(check.why)) return 'unsupported';
      return CLAIMS_FOR_READING.has(check.why) ? 'for_reading' : 'not_checked';
    }
  }
}

// ── the rule ─────────────────────────────────────────────────────────────────

/** The slice of a contract the rule reads: its doer adapter, where it has one. */
export interface ClaimingContract<TPayload, TGateCtx> {
  activityType?: string;
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
}

/** One claim checked, as the rule decided it. */
export interface CheckedClaim {
  readonly claim: Claim;
  readonly check: ClaimCheck;
  readonly disposition: ClaimDisposition;
}

/**
 * The claim rule's findings on a payload, as gate findings; `[]` for a contract whose adapter
 * states no claims, a payload that states none, and a context its submit put no facts on (nothing
 * was read: not checked).
 */
export function claimGateFindings<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): GateFinding[] {
  const claims = claimsToCheckOf(contract, payload);
  if (claims.length === 0) return [];
  const facts = claimFactsOf(ctx);
  if (facts === undefined) return [];
  const side = contract.reviewProtocol?.side === 'reviewer' ? 'reviewer' : 'doer';
  return claimFindings(checkClaims(claims, facts, contract.activityType), side);
}

/**
 * The claims a payload states: a doer's own, or a reviewer's findings' claims about the code
 * (verified-review-cycle 11.3, `statedClaimsOf`); none for anything else.
 */
export function claimsToCheckOf<TPayload, TGateCtx>(
  contract: ClaimingContract<TPayload, TGateCtx>,
  payload: TPayload,
): readonly Claim[] {
  const adapter = contract.reviewProtocol;
  if (adapter === undefined) return [];
  try {
    return statedClaimsOf(adapter, payload);
  } catch (error) {
    // Its claims are not checked: the adapter could not read them.
    getLogger().warn(
      { activityType: contract.activityType, err: error },
      'submit_gate.claims_unread',
    );
    return [];
  }
}

/** Each claim's check and disposition, in the payload's order. */
export function checkClaims(
  claims: readonly Claim[],
  facts: ClaimFacts,
  activityType?: string,
): CheckedClaim[] {
  return claims.map((claim) => {
    let check: ClaimCheck;
    try {
      check = claimOutcomeOf(claim, facts);
    } catch (error) {
      // A check that throws settles nothing: not checked, never a denial.
      getLogger().warn(
        { activityType, claimId: claim.id, kind: claim.kind, err: error },
        'submit_gate.claim_check_failed',
      );
      check = { outcome: 'undeterminable', why: 'missing_input', reason: 'the check failed' };
    }
    return { claim, check, disposition: claimDispositionOf(check) };
  });
}

/**
 * The findings of a set of checked claims: one per code, every claim of it named. `side`: whose
 * claims — a doer's own, or a reviewer's findings' (11.3), told what relies on them in its terms.
 */
export function claimFindings(
  checked: readonly CheckedClaim[],
  side: 'doer' | 'reviewer' = 'doer',
): GateFinding[] {
  const of = (disposition: ClaimDisposition): CheckedClaim[] =>
    checked.filter((one) => one.disposition === disposition);
  const findings: GateFinding[] = [];
  const refuted = of('refuted');
  if (refuted.length > 0) {
    findings.push({
      code: 'claim_refuted',
      reason: refutedReason(refuted, side),
      ...(side === 'doer' && { items: claimItems(refuted) }),
    });
  }
  const unsupported = of('unsupported');
  if (unsupported.length > 0) {
    findings.push({
      code: 'claim_unsupported',
      reason: unsupportedReason(unsupported),
      ...(side === 'doer' && { items: claimItems(unsupported) }),
    });
  }
  const unreadable = of('unreadable');
  if (unreadable.length > 0) {
    findings.push({
      code: 'claim_unreadable',
      reason: unreadableReason(unreadable),
      ...(side === 'doer' && { items: claimItems(unreadable) }),
    });
  }
  const capped = of('read_cap');
  if (capped.length > 0)
    findings.push({
      code: 'claim_read_cap',
      reason: readCapReason(capped),
      ...(side === 'doer' && { items: claimItems(capped) }),
    });
  return findings;
}

function claimItems(checked: readonly CheckedClaim[]) {
  return checked.map(({ claim }) => ({ field: 'claims', key: 'id', id: claim.id }));
}

// ── the refusal text ─────────────────────────────────────────────────────────

const EXPECTED_MAX = 200;

function refutedReason(refuted: readonly CheckedClaim[], side: 'doer' | 'reviewer'): string {
  return [
    `The code contradicts ${countOf(refuted, 'claim')} — each is what you stated, then what is there:`,
    ...refuted.map((one) => {
      const evidence = one.check.outcome === 'refuted' ? one.check.evidence : null;
      return `- ${nameOf(one.claim)}: you stated ${statedOf(one.claim)}; ${evidence === null ? '' : evidenceLine(evidence)}`;
    }),
    side === 'reviewer'
      ? 'The finding resting on each is not what the code does. Change the claim to what the code says and the finding with it, or drop the finding. Then re-submit.'
      : 'Change each claim to what the code says, or drop it, and correct every part of the design that relies on it. Then re-submit.',
  ].join('\n');
}

function unsupportedReason(unsupported: readonly CheckedClaim[]): string {
  return [
    `Rogo cannot check ${countOf(unsupported, 'claim')} as stated. Restate each as below so it can be checked, or drop it if the design does not rely on it:`,
    ...unsupported.map((one) => `- ${nameOf(one.claim)}: ${restateHint(one)}`),
    'Then re-submit.',
  ].join('\n');
}

function restateHint(one: CheckedClaim): string {
  const { check, claim } = one;
  if (check.outcome !== 'undeterminable') return '';
  const symbol = claim.subject.symbol === undefined ? 'it' : `\`${claim.subject.symbol}\``;
  const at = check.evidence === undefined ? '' : ` (${evidenceLine(check.evidence)})`;
  switch (check.why) {
    case 'not_declared_here': {
      return `${claim.subject.path} only refers to ${symbol}${at}. Set \`subject.path\` to the file that declares or emits ${symbol}.`;
    }
    case 'no_log_call': {
      return `no log call in ${claim.subject.path} emits ${symbol}. A \`fields\` claim is checked on the log call that emits the event: set \`subject.path\` to the file whose log call emits it and \`subject.symbol\` to the event — or state only that it exists, as an \`exists\` claim.`;
    }
    case 'not_an_object_literal': {
      return `the log call emitting ${symbol}${at} does not write its fields as an object literal, so its keys cannot be read. State that the event exists (an \`exists\` claim) without its field list, or state the keys of the object literal that builds them, at that object's file.`;
    }
    case 'ambiguous': {
      return `${check.reason}. Put the line the text is on in \`locators\` (\`${claim.subject.path}:<line>\`).`;
    }
    case 'unparsed': {
      return `${check.reason}. State the script without its flag, or the flag where the script passes it, as a \`shell_flag\` claim.`;
    }
    default: {
      return `${check.reason}. Fix the claim's \`subject\` or \`expected\` to fit its kind.`;
    }
  }
}

function unreadableReason(unreadable: readonly CheckedClaim[]): string {
  return [
    `Rogo could not read the file ${countOf(unreadable, 'claim')} rest${unreadable.length === 1 ? 's' : ''} on, so ${unreadable.length === 1 ? 'it is' : 'they are'} not checked. This is not the claim's wording — restating it changes nothing:`,
    ...unreadable.map((one) => {
      const check = one.check;
      return check.outcome === 'unreadable'
        ? `- ${nameOf(one.claim)}: ${check.path} — ${readFailureHint(check.why)}`
        : `- ${nameOf(one.claim)}`;
    }),
    'Then re-submit. A read that keeps failing draws this same refusal each time, and a run refused too many times in a row stops for a person to decide.',
  ].join('\n');
}

function readFailureHint(why: ClaimReadFailure): string {
  switch (why) {
    case 'outside_worktree': {
      return 'outside the repository (a link out of it, or not a repo-root-relative path). Name the file inside the repository the fact is about.';
    }
    case 'not_a_file': {
      return 'a directory, not a file. Name the file in it the fact is about.';
    }
    case 'oversized': {
      return `over ${String(MAX_CITED_FILE_BYTES / 1024)} KiB, which Rogo does not read (generated or vendored code). State the fact about the hand-written file that produces it, or drop the claim.`;
    }
    case 'over_file_cap': {
      return `past the ${String(MAX_CLAIM_FILES)}-file cap on the files claims are checked on.`;
    }
    case 'unreadable': {
      return 'the read failed on Rogo’s side. Re-submit unchanged.';
    }
  }
}

function readCapReason(capped: readonly CheckedClaim[]): string {
  const files = [
    ...new Set(
      capped.flatMap((one) => (one.check.outcome === 'unreadable' ? [one.check.path] : [])),
    ),
  ];
  return [
    `Rogo checks claims on at most ${String(MAX_CLAIM_FILES)} files per submit, and ${countOf(capped, 'claim')} need${capped.length === 1 ? 's' : ''} files past that (${files.join(', ')}): ${capped.map((one) => one.claim.id).join(', ')} ${capped.length === 1 ? 'is' : 'are'} not checked. The claims are not wrong, and restating them changes nothing.`,
    `Drop the claims the design does not rely on, until every claim is about one of at most ${String(MAX_CLAIM_FILES)} files. While they need more, every submit draws this same refusal, and a run refused too many times in a row stops for a person to decide.`,
  ].join('\n');
}

// ── shared ───────────────────────────────────────────────────────────────────

function nameOf(claim: Claim): string {
  const symbol = claim.subject.symbol === undefined ? '' : ` \`${claim.subject.symbol}\``;
  return `${claim.id} (${claim.kind}${symbol} in ${claim.subject.path})`;
}

function statedOf(claim: Claim): string {
  return oneLine(JSON.stringify(claim.expected), EXPECTED_MAX);
}

function evidenceLine(evidence: ClaimEvidence): string {
  const place =
    evidence.line === undefined ? evidence.path : `${evidence.path}:${String(evidence.line)}`;
  const read = evidence.read === undefined ? '' : ` reads \`${evidence.read}\``;
  return `${place}${read} — ${evidence.found}`;
}

function countOf(items: readonly unknown[], noun: string): string {
  return items.length === 1 ? `1 ${noun}` : `${String(items.length)} ${noun}s`;
}
