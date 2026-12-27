import { describe, expect, it, vi } from 'vitest';

import type { FlowTurn } from '../../../src/change-requests/core/doer-flows/shared/flow.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { HumanStepResolver } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import { runGateWithAccounting } from '../../_helpers/gate-accounting.js';

interface Call {
  activityType: string;
  cycle?: number;
  flowTurn?: FlowTurn;
  failedList?: FailedEntry[];
}

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    /* no person waits in this run */
  },
};

function recordedDeveloperGate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  for (const step of structuredClone(buildDefaultDefinition('phase')).steps)
    if (step.kind === 'gate_cycle' && step.config.producerActivityType === 'developer') return step;
  throw new Error('the phase table has a developer gate');
}

const FINDING: FailedEntry = {
  source: 'reviewer',
  reviewer: 'code_review_l1',
  producer: 'developer',
  obligationId: 'code.defect#c1',
  ledgerDigest: null,
  deliveryRecordId: null,
  reason: 'the retry loses the reply',
  toHold: 'the retry keeps the reply',
  anchor: 'src/change.ts:1',
  findingId: 'c1',
  target: 'src/change.ts',
};

describe('a change request whose recorded developer step names no flow', () => {
  it('finishes its developer gate on the handoff: a rejection goes to the developer, and no call takes a flow turn', async () => {
    const step = recordedDeveloperGate();
    expect(step.config.doerFlow).toBeUndefined();
    const calls: Call[] = [];
    const exec = vi.fn((input: Call) => {
      const nth = calls.filter((call) => call.activityType === input.activityType).length + 1;
      calls.push(structuredClone(input));
      let outputData: Record<string, unknown> = { decision: 'approved' };
      if (input.activityType.startsWith('code_review') && nth === 1)
        outputData = { decision: 'rejected', comments: FINDING.reason, failedList: [FINDING] };
      else if (input.activityType === 'developer')
        outputData = { payload: { summary: ['Fixed.'] } };
      return Promise.resolve({
        activityRecordId: `${input.activityType}-${String(nth)}`,
        result: { status: 'success' as const, outputData, artifacts: [] },
      });
    });
    const result = await runGateWithAccounting(
      {
        correlationId: 'corr-recorded',
        changeRequestId: 'cr-recorded',
        currentPhaseId: null,
        cyclesUsedByStep: new Map<number, number>(),
        convergence: {
          patched: () => true,
          checkpoints: () => Promise.resolve({ text: '' }),
        },
      },
      step,
      exec as never,
      () => Promise.resolve(),
      NO_HUMAN,
      () => true,
    );
    expect(result.status, result.errorMessage).toBe('success');
    const [first] = calls;
    const reviewer = calls.find((call) => call.activityType.startsWith('code_review'));
    expect(first?.activityType).toBe('local_verification');
    expect(
      calls.map(({ activityType, cycle }) => [
        activityType === reviewer?.activityType ? 'code_review' : activityType,
        cycle,
      ]),
    ).toEqual([
      ['local_verification', 1],
      ['code_review', 1],
      ['developer', 2],
      ['local_verification', 2],
      ['code_review', 2],
    ]);
    expect(calls.filter((call) => call.flowTurn !== undefined)).toEqual([]);
  });
});
