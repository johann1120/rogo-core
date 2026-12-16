// The reason a session cap parks with starts with SESSION_CAPPED_REASON
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6a): PipelineView's
// `session_capped` rule matches on the constant, and the workflow writes its
// own message. This runs the workflow's `sessionCapResult` so a change to its
// wording fails here, not in the rule. Nothing under workflows/ changes: the
// activity it calls is stubbed where the workflow proxies it.

import { describe, expect, it, vi } from 'vitest';

const cancelled: unknown[] = [];

// Every proxied activity: record what it was asked, and do nothing.
function stubActivity(input: unknown): Promise<void> {
  cancelled.push(input);
  return Promise.resolve();
}

vi.mock('@temporalio/workflow', async (importOriginal) => {
  const original = await importOriginal<typeof import('@temporalio/workflow')>();
  return {
    ...original,
    proxyActivities: () => new Proxy({}, { get: () => stubActivity }),
  };
});

const { sessionCapResult } = await import(
  '../../../src/change-requests/infrastructure/temporal/workflows/cr-workflow.js'
);
const { SessionCapped } = await import(
  '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js'
);
const { SESSION_CAPPED_REASON } = await import('../../../src/change-requests/core/domain/park.js');

describe('sessionCapResult', () => {
  it('parks a hosted gate defect as a failure with its own cause, never as a session cap', async () => {
    const capped = new SessionCapped(
      {
        reason: 'gate_defect',
        phaseId: null,
        activityType: 'developer',
        stepKey: 'developer/cycle-2',
      },
      'gate_defect',
    );
    const result = await sessionCapResult(
      { changeRequestId: 'cr-18', correlationId: 'corr' },
      capped,
    );
    expect(result).toMatchObject({
      status: 'blocked',
      parkOutcome: { kind: 'failure', reason: 'gate_defect' },
    });
    expect(result.errorMessage).toContain('gate defect');
    expect(result.errorMessage?.startsWith(SESSION_CAPPED_REASON)).toBe(false);
  });

  it.each([
    'budget',
    'max_turns',
  ] as const)('parks a %s cap with a reason that starts with SESSION_CAPPED_REASON', async (why) => {
    const capped = new SessionCapped(
      {
        reason: why,
        phaseId: null,
        activityType: 'solution_architect',
        stepKey: 'default-cr-2--solution_architect/cycle-1',
      },
      why,
    );
    const core = { changeRequestId: 'cr-1', correlationId: 'corr-1' };

    const result = await sessionCapResult(core, capped);

    expect(result.status).toBe('blocked');
    expect(result.errorMessage?.startsWith(SESSION_CAPPED_REASON)).toBe(true);
    expect(cancelled).not.toHaveLength(0);
  });
});
