// `obligation-ledger` — the obligation ledger's rule at the submit gate, as a registered check
// (design-levels-adoption 1.2, 1.3; design-review-convergence 7.2–7.6). Moved here unchanged from
// `obligations.ts`, which runs it for every contract that declares a ledger capability: a doer's
// answers to its list — present, cited, their locators resolving, their evidence read and holding
// (the conformance and evidence checks) — and a reviewer's attestations of its producers' lists
// and the verdict they must agree with (the attestation rule). The rule is governance's
// (`governance/core/obligation-ledger/obligation-ledger-rule.ts`); its findings become gate
// findings here.
//
// Per obligation of the doer's list, the result says what the gate found: flagged by a finding,
// a `holds` the gate could not check against the bytes it cites (`verified: not_checked`), or
// clear. The same per-obligation verification is what the doer's output is stamped with
// (`stampAnswers`), which is how its reviewer is shown it: the reviewer reads the stamp, it does
// not re-derive it.
//
// Pure: everything it reads was put on the gate context before it runs.

import type { DocumentConformance } from '@rogo/api-schemas';

import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import { stampDocumentVerification } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { ObligationLedgerFinding } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import {
  doerLedgerOf,
  obligationLedgerRule,
  renderObligationLedgerFinding,
} from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { Check, CheckItem, CheckResult } from '../../doer-reviewer/check.js';
import { type GateFinding, gateFindingsOf } from '../gate-findings.js';
import type { LedgerCapable } from '../ledger-capable.js';

// What the check reads: the submitting contract's ledger capabilities and its payload.
export interface LedgerDelivery<TPayload, TGateCtx> {
  contract: LedgerCapable<TPayload, TGateCtx>;
  payload: TPayload;
}

export interface ObligationLedgerCheck
  extends Check<LedgerDelivery<unknown, unknown>, unknown, GateFinding> {
  // The doer's answers stamped with what the check found of each (`verified`), as its output
  // carries them to its reviewer.
  stampAnswers: typeof stampDocumentVerification;
}

export const obligationLedgerCheck: ObligationLedgerCheck = {
  id: 'obligation-ledger',
  describe:
    'every obligation on the list is answered, every answer cites a place that resolves and holds what it says, and a reviewer attests every producer list with a verdict that agrees',
  mode: 'blocking',
  run: (delivery, ctx) => ledgerResultOf(delivery.contract, delivery.payload, ctx),
  stampAnswers: stampDocumentVerification,
};

/** The check's whole result: its gate findings and, for a doer, what it found per obligation. */
export function ledgerResultOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): CheckResult<GateFinding> {
  const findings = obligationGateFindings(contract, payload, ctx);
  const doer = contract.answersObligations;
  return {
    checkId: obligationLedgerCheck.id,
    findings,
    items:
      doer === undefined
        ? []
        : obligationItems(doer.answersOf(payload), doer.contextOf(ctx).answers, findings),
  };
}

// Per obligation on the doer's list, in its order: flagged where a finding names it (with the
// codes naming it), not checked where it was answered `holds` and the gate could not hold the
// bytes it cites, clear otherwise.
function obligationItems(
  rows: readonly DocumentConformance[],
  answers: DocumentConformanceGateContext,
  findings: readonly GateFinding[],
): CheckItem[] {
  const codesOf = new Map<string, string[]>();
  for (const finding of findings) {
    for (const id of finding.obligationIds ?? []) {
      const codes = codesOf.get(id) ?? [];
      if (!codes.includes(finding.code)) codes.push(finding.code);
      codesOf.set(id, codes);
    }
  }
  const unchecked = new Set<string>();
  for (const row of stampDocumentVerification(rows, answers)) {
    for (const item of row.items ?? []) {
      if (item.status === 'holds' && item.verified === 'not_checked') {
        unchecked.add(`${row.documentId}#${String(item.n)}`);
      }
    }
  }
  return (doerLedgerOf(answers)?.obligations ?? []).map((obligation): CheckItem => {
    const codes = codesOf.get(obligation.id);
    if (codes !== undefined) {
      return { kind: 'obligation', id: obligation.id, outcome: 'flagged', codes };
    }
    return {
      kind: 'obligation',
      id: obligation.id,
      outcome: unchecked.has(obligation.id) ? 'not_checked' : 'clear',
    };
  });
}

function defectsBlockOn<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  ctx: TGateCtx,
): boolean {
  const adapter = contract.reviewProtocol;
  return (
    contract.attestsObligations?.verdictPolicy.defects !== undefined &&
    adapter?.side === 'reviewer' &&
    adapter.contextOf(ctx)?.findingProtocol === 2
  );
}

/** The ledger rule's findings on a payload, as gate findings; `[]` for a contract without it. */
export function obligationGateFindings<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  payload: TPayload,
  ctx: TGateCtx,
): GateFinding[] {
  const doer = contract.answersObligations;
  const reviewer = contract.attestsObligations;
  const context = (doer ?? reviewer)?.contextOf(ctx);
  if (context === undefined) return [];
  const findings = obligationLedgerRule({
    context,
    ...(doer !== undefined && {
      doer: {
        rows: doer.answersOf(payload),
        ...(doer.citablePaths !== undefined && {
          citablePaths: doer.citablePaths(payload, ctx),
        }),
      },
    }),
    ...(reviewer !== undefined && {
      reviewer: {
        attestations: reviewer.attestationsOf(payload),
        findings: reviewer.findingsOf(payload),
        verdict: reviewer.verdictOf(payload),
        policy: reviewer.verdictPolicy,
        ...(defectsBlockOn(contract, ctx) && { defectsBlock: true }),
        ...(reviewer.conditionsOf !== undefined && {
          conditions: reviewer.conditionsOf(payload),
        }),
        ...(reviewer.claimChallengesOf !== undefined && {
          claimChallenges: reviewer.claimChallengesOf(payload),
        }),
      },
    }),
  });
  return gateFindingsOf(
    findings,
    renderObligationLedgerFinding,
    ledgerFindingObligationIds,
    (finding) =>
      documentIdsOfFinding(finding).map((id) => ({
        field: 'documentConformance',
        key: 'documentId',
        id,
      })),
  );
}

// Document-level findings name rows directly; obligation findings name a row through its
// obligation id. Missing rows have no carried item and therefore cannot trigger a defect stop.
function documentIdsOfFinding(finding: ObligationLedgerFinding): string[] {
  switch (finding.rule) {
    case 'doc_unknown_id': {
      return finding.ids;
    }
    case 'doc_locator_missing':
    case 'doc_not_applicable_unscoped':
    case 'doc_reason_missing': {
      return finding.documentIds;
    }
    case 'doc_citation_missing':
    case 'doc_waiver_uncited': {
      return finding.rows.map((row) => row.documentId);
    }
    default: {
      return [
        ...new Set(
          ledgerFindingObligationIds(finding).map((id) => id.slice(0, id.lastIndexOf('#'))),
        ),
      ];
    }
  }
}

// An obligation's id, `<documentId>#<n>` — what a finding's id lists hold beside document ids
// (a row answered as a whole is named by its document).
const OBLIGATION_ID = /#\d+$/;

/**
 * The obligations one ledger finding names (in-session-doer-validation 1.6): the doer's answers
 * the conformance rule caught, the attestations the attestation rule caught, the disputed
 * obligations a verdict rule names. A finding about a document as a whole, a finding, or an item
 * the list does not have names none. A rule this list does not know yet is read by its rows'
 * `obligationId`, the shape every attestation finding has.
 */
export function ledgerFindingObligationIds(finding: ObligationLedgerFinding): string[] {
  return idsNamedBy(finding).filter((id) => OBLIGATION_ID.test(id));
}

function idsNamedBy(finding: ObligationLedgerFinding): string[] {
  switch (finding.rule) {
    case 'doc_rows_missing': {
      return finding.entries.flatMap((entry) => entry.owed.map((owed) => owed.id));
    }
    case 'obligation_answer_missing': {
      return finding.owed.map((owed) => owed.id);
    }
    case 'obligation_must_not_followed':
    case 'obligation_reason_missing':
    case 'verdict_must_send_back':
    case 'verdict_needs_condition':
    case 'verdict_non_blocking_only':
    case 'condition_names_no_obligation': {
      return finding.ids;
    }
    case 'obligation_evidence_missing':
    case 'obligation_citation_missing':
    case 'citation_section_missing':
    case 'citation_line_out_of_range':
    case 'quote_line_malformed':
    case 'quote_line_mismatch':
    case 'obligation_not_cited_in_work':
    case 'obligation_claim_assumed':
    case 'name_test_missing': {
      return finding.items.map((item) => item.id);
    }
    case 'document_check_failed': {
      return finding.documents.flatMap((document) => document.obligationIds);
    }
    case 'attestation_missing': {
      return [...rowObligationIds(finding.rows), ...finding.owed.map((owed) => owed.id)];
    }
    case 'blocking_finding_not_disputed': {
      return finding.findings.map((named) => named.obligationId);
    }
    case 'dispute_without_blocking_finding': {
      return finding.disputes.map((dispute) => dispute.obligationId);
    }
    case 'doc_unknown_id':
    case 'doc_locator_missing':
    case 'doc_citation_missing':
    case 'doc_not_applicable_unscoped':
    case 'doc_reason_missing':
    case 'doc_waiver_uncited':
    case 'obligation_unknown_item':
    case 'attestation_ledger_mismatch':
    case 'verdict_without_dispute':
    case 'verdict_with_open_defect':
    case 'blocking_finding_off_list': {
      return [];
    }
    default: {
      return rowObligationIds((finding as { rows?: readonly { obligationId?: string }[] }).rows);
    }
  }
}

function rowObligationIds(rows: readonly { obligationId?: string }[] | undefined): string[] {
  return (rows ?? []).flatMap((row) => (row.obligationId === undefined ? [] : [row.obligationId]));
}
