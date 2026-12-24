import type { FindingRelevance } from '@rogo/api-schemas';
import { readReviewerVerdict } from '../doer-reviewer/delivery.js';
import type { ReviewProtocolGateContext } from './adapter.js';
import { closedRowsIn } from './closed-row-read.js';
import type { GateDelivery, ProtocolFinding } from './deliveries.js';
import { settlesFinding } from './finding-decisions.js';

interface Evidence {
  obligationId: string | null;
  evidence: readonly string[];
}
export function settledEvidence(deliveries: readonly GateDelivery[], reviewer: string) {
  const origins = new Map<string, Evidence>();
  const settled = new Map<string, Evidence>();
  for (const { entry, record, payload } of deliveries) {
    if (entry.side !== 'reviewer' || entry.author.activityType !== reviewer) continue;
    const verdict = readReviewerVerdict(record.outputData);
    if (verdict.run.findingProtocol !== 2) continue;
    recordSettlements(payload, origins, settled);
    for (const item of verdict.failedList ?? []) {
      if (item.source !== 'reviewer' || item.origin === undefined) continue;
      const finding = entry.findings.find((candidate) => candidate.id === item.findingId);
      origins.set(item.origin.id, {
        obligationId: item.obligationId,
        evidence: finding?.relevance?.evidence ?? [],
      });
    }
  }
  return settled;
}

function changed(comparison: FindingRelevance['phaseBase']) {
  return comparison !== undefined && comparison.before.trim() !== comparison.after.trim();
}

function regressionProblem(proof: FindingRelevance, context: ReviewProtocolGateContext) {
  if (!changed(proof.phaseBase))
    return 'show different behavior on the supported path against the phase base, not just a changed file';
  if (context.round > 1 && !proof.missedOriginal && !changed(proof.sinceReview))
    return 'compare the previous reviewed delivery to the repair, or identify the original miss';
  return null;
}

export function relevanceProblem(
  finding: ProtocolFinding,
  context: ReviewProtocolGateContext,
): string | null {
  if (!finding.blocking) return null;
  const proof = finding.relevance;
  if (!proof)
    return 'state the supported path, concrete failure, impact, evidence and applicable requirement, obligation or regression';
  if (proof.basis === 'obligation' && proof.source !== finding.obligationId)
    return 'name the applicable obligation this finding disputes';
  if (proof.missedOriginal && proof.sinceReview)
    return 'distinguish an original miss from a regression in the repair';
  if (proof.missedOriginal && context.round === 1)
    return 'an original miss needs a previous review';
  if (finding.reopens !== undefined) {
    const settled = context.settledFindings?.get(finding.reopens);
    if (
      finding.predecessor ||
      !settled ||
      (settled.obligationId ?? undefined) !== finding.obligationId
    )
      return 'reopen only a settled finding on this obligation';
    if (!proof.evidence.some((place) => !settled.evidence.includes(place)))
      return 'reopening requires new evidence, not new wording';
  }
  return proof.basis === 'regression' ? regressionProblem(proof, context) : null;
}

export function cannedRelevance(
  context: ReviewProtocolGateContext | undefined,
  obligationId: string,
  anchor: string,
) {
  if (context?.findingProtocol !== 2) return {};
  return {
    relevance: {
      basis: 'obligation' as const,
      source: obligationId,
      path: anchor,
      failure: 'The required evidence is absent from the submitted work.',
      impact: 'The obligation cannot be confirmed.',
      evidence: [anchor],
    },
  };
}

function recordSettlements(
  payload: unknown,
  origins: Map<string, Evidence>,
  settled: Map<string, Evidence>,
) {
  for (const row of closedRowsIn(payload)) {
    const prior = origins.get(row.id);
    if (prior && settlesFinding(row))
      settled.set(row.id, { ...prior, evidence: [...prior.evidence, ...row.evidence] });
  }
}
