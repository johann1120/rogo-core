import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// The reason a merge-conflict park carries holds BASE_CONFLICT_REASON
// (_plans/merge-conflict-with-main.md 3.4, Decision 4), as the session cap's starts with
// SESSION_CAPPED_REASON (session-capped-reason.spec.ts): the Dashboard's `base_conflict` rule
// matches on the constant, and the final review's gate writes its own message around the
// check's. This runs the gate (`runGateCycle`) with a validator the check refuses, so a change to
// the gate's wording fails here, not in the rule; the closer's half is beside its other rows in
// test/integration/system-agent.int.spec.ts. Nothing under workflows/ changes.

import { describe, expect, it, vi } from 'vitest';

import {
  BASE_CONFLICT_REASON,
  baseConflictReason,
} from '../../../src/change-requests/core/domain/base-conflict.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { BaseConflictError } from '../../../src/change-requests/core/pipeline/base-conflict/index.js';
import {
  at,
  crFacts,
  eventRow,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { currentStep } from '../../../src/change-requests/core/pipeline/in-flight/current-step.js';
import { decide } from '../../../src/change-requests/core/pipeline/in-flight/rules/index.js';
import type {
  HumanStepResolver,
  PatchCheck,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';

import { projectRuleFacts } from '../../_helpers/projected-rule-facts.js';

const FINAL_REVIEW: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
  id: 'step-8',
  stepIndex: 8,
  nextStepIndex: null,
  kind: 'gate_cycle',
  activityType: null,
  config: {
    producerActivityType: 'cr_reviewer',
    validatorActivityTypes: ['cr_reviewer'],
    maxCycles: 1,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    onExhausted: 'block',
  },
};

const PATCHED: PatchCheck = () => true;
const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // no person waits in this run
  },
};

describe('the final review’s park reason, when the merge check refuses its reviewer', () => {
  it('holds BASE_CONFLICT_REASON, and the Dashboard calls it a merge conflict', async () => {
    const refusal = baseConflictReason('develop', ['src/picker.ts']);
    const exec = vi.fn().mockRejectedValue(new BaseConflictError(refusal, 'bc-1'));
    const out = await runGateCycle(
      {
        correlationId: 'corr-1',
        changeRequestId: 'cr-1',
        currentPhaseId: null,
        cyclesUsedByStep: new Map<number, number>(),
      },
      FINAL_REVIEW,
      exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      PATCHED,
    );

    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toContain(BASE_CONFLICT_REASON);

    const cr = crFacts({ status: 'blocked' });
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 8,
        activityType: null,
        blockKind: 'error',
        reason: out.errorMessage,
        gate: { phaseId: null, producer: 'cr_reviewer' },
      }),
    ];
    const projected = projectRuleFacts(cr);
    const outcome = decide({
      cr: projected.cr,
      now: at(30),
      step: currentStep(projected.cr, new Map(), undefined, projected.view),
      park: projected.view.park,
      health: null,
      holdingCheck: null,
      names: new Map(),
      thresholds: { quietAfterMs: 600_000, notPickedUpAfterMs: 120_000, waitOverdueMs: 1e9 },
    });
    expect(outcome.attention).toMatchObject({ kind: 'base_conflict', reason: refusal });
  });
});
