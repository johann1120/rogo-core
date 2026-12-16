// The design correction's evidence read (`designCorrectionEvidenceFn`, plan-review-on-the-shared-
// doer-reviewer-base 3.3) for a sim world: the REAL identity read (`reviewedIdentitiesOf` — the
// round's reviewer records, cycle ownership, every reviewer agreeing on what it was handed) over the
// records the executor would have written for the world's calls (`inputData.stepKey` as `runStepId`
// composes it, `inputData.upstream` / `inputData.reviewed` as the workflow handed them); every
// delivery's digests are the ones the capture's mocks report, as the sims do not run real contracts.

import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import type { CrWorkflowInput } from '../../src/change-requests/core/domain/inputs.js';
import { LEVELS } from '../../src/change-requests/core/levels/levels.js';
import {
  DesignCorrectionRefusedError,
  type EscapedDesignEntry,
} from '../../src/change-requests/core/review-protocol/design-correction.js';
import {
  type DesignCorrectionEvidenceInput,
  type DesignCorrectionEvidenceResult,
  reviewedIdentitiesOf,
} from '../../src/change-requests/core/review-protocol/design-correction-evidence-read.js';
import type { ExecuteActivityFnInput } from '../../src/change-requests/infrastructure/temporal/activities/index.js';

// The digests every mock read of an accepted delivery reports.
const MOCK_PAYLOAD_DIGEST = 'a'.repeat(64);
const MOCK_LEDGER_DIGEST = 'b'.repeat(64);

export function mockDesignCorrectionEvidence(
  input: CrWorkflowInput,
  requested: DesignCorrectionEvidenceInput,
  calls: readonly ExecuteActivityFnInput[],
  escapes: readonly EscapedDesignEntry[] = [],
): Promise<DesignCorrectionEvidenceResult> {
  try {
    const { deliveries } = reviewedIdentitiesOf(
      requested,
      { cr: input.definition, phase: input.phaseDefinition, hash: input.definitionHash ?? '' },
      calls.flatMap((call) => recordOf(call)),
    );
    return Promise.resolve({
      ok: true,
      deliveries: deliveries.map((delivery) => ({
        ...delivery,
        payloadDigest: MOCK_PAYLOAD_DIGEST,
        ledgerDigest: MOCK_LEDGER_DIGEST,
      })),
      ...(escapes.length > 0 && { escapes: [...escapes] }),
    });
  } catch (error) {
    if (error instanceof DesignCorrectionRefusedError)
      return Promise.resolve({ ok: false, reason: error.reason });
    throw error;
  }
}

/**
 * The delivery of `producer` a reviewer was handed: from the captured bundle's references
 * (`reviewedDeliveries`), or — on a history that hands upstream by id (3.1) — by its level's id in
 * `upstream` / `reviewed`, with the ledger digest the mock reads report. What a scenario's reviewer
 * names in its failed list, as a real one names the delivery it was shown.
 */
export function handedDeliveryOf(
  call: ExecuteActivityFnInput,
  producer: string,
): { recordId: string; ledgerDigest: string | null } | undefined {
  const captured = call.reviewedDeliveries?.find((ref) => ref.activityType === producer);
  if (captured !== undefined) return captured;
  const level = LEVELS.find((entry) => entry.doer === producer)?.id;
  const handed = [
    ...(call.upstream ?? []),
    ...(call.reviewed === undefined ? [] : [call.reviewed]),
  ];
  const ref = handed.find((entry) => entry.level === level);
  return ref === undefined
    ? undefined
    : { recordId: ref.recordId, ledgerDigest: MOCK_LEDGER_DIGEST };
}

function memberSuffixOf(call: ExecuteActivityFnInput): string {
  return call.panel?.role === 'member' ? `~${call.panel.key}` : '';
}

// The record the executor writes for a CR-scope call, as far as the evidence read looks.
function recordOf(call: ExecuteActivityFnInput): ActivityRecordRow[] {
  if (call.recordId === undefined) return [];
  const at = new Date();
  const stepId = `${call.stepId ?? call.recordId}--${call.activityType}${memberSuffixOf(call)}`;
  return [
    {
      id: call.recordId,
      changeRequestId: call.changeRequestId,
      phaseId: call.phaseId ?? null,
      activityType: call.activityType,
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: {
        stepKey: `${stepId}/cycle-${String(call.cycle ?? 1)}`,
        ...(call.upstream !== undefined && { upstream: call.upstream }),
        ...(call.reviewed !== undefined && { reviewed: call.reviewed }),
      },
      outputData: null,
      errorMessage: null,
      correlationId: null,
      startedAt: at,
      completedAt: at,
      createdAt: at,
      updatedAt: at,
    },
  ];
}
