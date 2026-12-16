import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  type PhaseCompletionInput,
  phaseDeliveryCompletion,
} from '../../../src/change-requests/core/activities/phase-completion.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';

function fixture(steps: unknown = [{ step: 'S1', status: 'done' }]): PhaseCompletionInput {
  const plan = {
    recordId: 'plan-1',
    output: writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Accepted plan', payload: nullReleasePlanPayload('minimal') },
      { identity: { recordId: 'plan-1', levelId: 'planner' } },
    ),
  };
  const report = {
    recordId: 'dev-1',
    output: writeDoerDelivery(
      deliveryContract({ contractId: 'developer@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Phase report', payload: { steps } },
      {
        identity: { recordId: 'dev-1', levelId: 'developer', phaseId: 'phase-1' },
        upstream: [{ level: 'planner', recordId: plan.recordId }],
      },
    ),
  };
  return {
    transition: 'approve_delivery',
    targetAttempt: 'review-1',
    generation: 0,
    policyRevision: 'completion-v1',
    level: 'developer',
    contractId: 'developer@1',
    phase: { phaseId: 'phase-1', phaseNumber: 1 },
    delivery: report,
    upstream: {
      levelDoers: new Set(['release_planner', 'developer']),
      deliveries: new Map([
        ['release_planner', plan],
        ['developer', report],
      ]),
      deliveriesById: new Map([
        [plan.recordId, plan],
        [report.recordId, report],
      ]),
    },
  };
}

describe('one exact phase completion policy', () => {
  it('uses the same owed steps and reasons at review, closure and aggregate', () => {
    const input = fixture([{ step: 'S1', status: 'blocked', note: 'Hardware unavailable' }]);
    const results = (['approve_delivery', 'close_phase', 'approve_aggregate'] as const).map(
      (transition) => phaseDeliveryCompletion({ ...input, transition }),
    );
    for (const result of results)
      expect(result).toMatchObject({
        eligible: false,
        binding: { generation: 0, planRevision: 'plan-1' },
        unresolved: [
          {
            conditionId: 'plan.step:S1@dev-1',
            owner: { capability: 'person_correction' },
            evidence: { state: 'failed', reason: 'Hardware unavailable' },
          },
        ],
      });
    expect(results.map((result) => result.conditions)).toEqual([
      results[0]?.conditions,
      results[0]?.conditions,
      results[0]?.conditions,
    ]);
  });
  it.each(
    [
      [],
      [{ step: 'S2', status: 'done' }],
      [
        { step: 'S1', status: 'done' },
        { step: 'S1', status: 'done' },
      ],
      [{ step: 'S1', status: 'blocked' }],
    ].map((steps) => ({ steps })),
  )('keeps incomplete or unreadable owed status sets unknown: $steps', ({ steps }) => {
    expect(phaseDeliveryCompletion(fixture(steps))).toMatchObject({
      eligible: false,
      unresolved: [{ reasonId: 'plan.evidence_unavailable' }],
    });
  });
  it('refuses a missing source or wrong phase without a recency fallback', () => {
    const input = fixture();
    expect(phaseDeliveryCompletion({ ...input, delivery: undefined }).eligible).toBe(false);
    expect(
      phaseDeliveryCompletion({ ...input, phase: { phaseId: 'another-phase', phaseNumber: 1 } })
        .eligible,
    ).toBe(false);
    expect(
      phaseDeliveryCompletion({ ...input, phase: { phaseId: 'phase-1', phaseNumber: 2 } }).eligible,
    ).toBe(false);
  });
  it('validates an aggregate binding against actual exact payloads', () => {
    const input = fixture();
    const own = phaseDeliveryCompletion(input);
    expect(own.eligible).toBe(true);
    expect(
      phaseDeliveryCompletion({
        ...input,
        transition: 'approve_aggregate',
        binding: { ...own.binding, planRevision: 'all-plans' },
      }).eligible,
    ).toBe(true);
    expect(
      phaseDeliveryCompletion({
        ...input,
        binding: {
          ...own.binding,
          deliveryDigests: own.binding.deliveryDigests?.map((entry) => ({
            ...entry,
            digest: 'changed',
          })),
        },
      }).eligible,
    ).toBe(false);
  });
});
