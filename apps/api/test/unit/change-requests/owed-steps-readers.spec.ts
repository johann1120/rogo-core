// The readers moved onto the steps a phase owes (_plans/agent-cr-wait-note-and-step-handoff.md 3.3,
// 3.4): the plan-step completion and the closer's `finalSteps` hold the developer's report to the
// owed steps alone — a skipped step left out of the report, or reported blocked, holds nothing —
// while with no skip each reads exactly today's list (`phase-completion.spec.ts`,
// `close-phase.spec.ts`, unedited, are that baseline).

import type { CrViewStepSkip, PlanFileStep } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { acceptedPlanOf } from '../../../src/change-requests/core/activities/accepted-plan.js';
import {
  type PhaseCompletionInput,
  phaseDeliveryCompletion,
} from '../../../src/change-requests/core/activities/phase-completion.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import {
  PhaseSkips,
  stepDigest,
} from '../../../src/change-requests/core/pipeline/owed-steps/owed-steps.js';
import type { ICrStore } from '../../../src/change-requests/core/ports/CrStore.port.js';
import {
  registerCrStore,
  resetCrStore,
} from '../../../src/change-requests/core/ports/CrStore.port.js';
import { finalSteps } from '../../../src/change-requests/infrastructure/agents/system/close-phase.js';

const CR = 'cr-skips';

// The null plan's one phase, with a second step S2 the skip names.
function planPayload() {
  const payload = nullReleasePlanPayload('minimal');
  const [phase] = payload.phases;
  if (phase === undefined) throw new Error('no phase');
  const [first] = phase.steps;
  if (first === undefined) throw new Error('no step');
  return {
    ...payload,
    phases: [{ ...phase, steps: [first, { ...first, id: 'S2', title: 'The second step' }] }],
  };
}

function fixture(steps: unknown): PhaseCompletionInput {
  const plan = {
    recordId: 'plan-1',
    output: writeDoerDelivery(
      deliveryContract({ contractId: 'release_plan@1', side: 'doer', payloadSchema: z.unknown() }),
      { summary: 'Accepted plan', payload: planPayload() },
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

// The accepted plan's phase as every reader reads it.
function phaseOf(input: PhaseCompletionInput) {
  const phase = acceptedPlanOf(input.upstream).plan.phases[0];
  if (phase === undefined) throw new Error('no phase');
  return phase;
}

function skipOf(planPhaseId: string, target: PlanFileStep): CrViewStepSkip {
  return {
    planPhaseId,
    stepId: target.id,
    planRevision: null,
    stepDigest: stepDigest(target),
    reason: 'S1 covers it.',
    by: 'system:ops',
    at: '2026-11-17T10:00:00.000Z',
  };
}

function storeWith(skips: CrViewStepSkip[]): Pick<ICrStore, 'read'> {
  return {
    read: () => Promise.resolve({ view: { skips } as never, generation: 0, version: 1 }),
  };
}

async function skipsOn(input: PhaseCompletionInput, stepId: string): Promise<PhaseSkips> {
  const phase = phaseOf(input);
  const target = phase.steps.find((entry) => entry.id === stepId);
  if (target === undefined) throw new Error('no step');
  return PhaseSkips.of(CR, () => storeWith([skipOf(phase.id, target)]));
}

describe('the plan-step completion over the owed steps', () => {
  it('with no skip, a report that leaves S2 out is unknown, and S2 blocked fails the phase', () => {
    expect(phaseDeliveryCompletion(fixture([{ step: 'S1', status: 'done' }]))).toMatchObject({
      eligible: false,
      unresolved: [{ reasonId: 'plan.evidence_unavailable' }],
    });
    const blocked = phaseDeliveryCompletion(
      fixture([
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'blocked', note: 'Not reachable' },
      ]),
    );
    expect(blocked.eligible).toBe(false);
  });

  it('S2 skipped: a report without it is eligible, and S2 reported blocked raises no condition', async () => {
    const without = fixture([{ step: 'S1', status: 'done' }]);
    expect(
      phaseDeliveryCompletion({ ...without, skips: await skipsOn(without, 'S2') }),
    ).toMatchObject({ eligible: true });

    const blocked = fixture([
      { step: 'S1', status: 'done' },
      { step: 'S2', status: 'blocked', note: 'Not reachable' },
    ]);
    const assessed = phaseDeliveryCompletion({ ...blocked, skips: await skipsOn(blocked, 'S2') });
    expect(assessed.eligible).toBe(true);
    const ids = (assessed.conditions ?? []).map((condition) => condition.id);
    expect(ids).toContain('plan.step:S1@dev-1');
    expect(ids).not.toContain('plan.step:S2@dev-1');
  });

  it('a skip made on a different S2 (its digest no longer matches) is not applied', async () => {
    const input = fixture([{ step: 'S1', status: 'done' }]);
    const phase = phaseOf(input);
    const stale = { ...skipOf(phase.id, phase.steps[1] as PlanFileStep), stepDigest: 'other' };
    const skips = await PhaseSkips.of(CR, () => storeWith([stale]));
    expect(phaseDeliveryCompletion({ ...input, skips }).eligible).toBe(false);
  });
});

describe('the closer’s finalSteps over the owed steps', () => {
  it('S2 skipped: the report without it covers the phase; S2 blocked is dropped, not held', async () => {
    for (const steps of [
      [{ step: 'S1', status: 'done' }],
      [
        { step: 'S1', status: 'done' },
        { step: 'S2', status: 'blocked', note: 'Not reachable' },
      ],
    ]) {
      const input = fixture(steps);
      const phase = phaseOf(input);
      const target = phase.steps[1] as PlanFileStep;

      resetCrStore();
      const none = await finalSteps(CR, 'phase-1', { phaseNumber: 1, upstream: input.upstream });
      if (steps.length === 1) expect(none).toMatchObject({ ok: false, why: 'step_coverage' });
      else expect(none).toMatchObject({ ok: true, steps: [{ step: 'S1' }, { step: 'S2' }] });

      registerCrStore(storeWith([skipOf(phase.id, target)]) as ICrStore);
      const read = await finalSteps(CR, 'phase-1', { phaseNumber: 1, upstream: input.upstream });
      expect(read).toMatchObject({ ok: true, steps: [{ step: 'S1', status: 'done' }] });
      expect(read.ok && read.steps).toHaveLength(1);
      resetCrStore();
    }
  });
});
