// Historical outcome labels retain the resume reason, derived from the exact applied input.
import { describe, expect, it } from 'vitest';
import { RESUME_FROM_BLOCK_REASON } from '../../../src/change-requests/core/domain/park.js';
import {
  acceptInput,
  clearFor,
  createCrState,
  mutateCrState,
} from '../../../src/change-requests/core/state/index.js';
import { projectionEvent } from '../../../src/change-requests/core/state/projection.js';

describe('park resume projection', () => {
  it('retains the existing audit reason without a separate status writer', () => {
    let before = createCrState({
      crId: 'cr-1',
      steps: {
        'cr/plan': {
          stepIndex: 5,
          kind: 'activity',
          statusOnEntry: 'planning',
          activityType: 'release_planner',
          status: 'blocked',
          cycle: 1,
        },
      },
    });
    before = mutateCrState(before, (state) => {
      state.position.crStepKey = 'cr/plan';
      state.position.crStepIndex = 5;
      state.position.cycle = 1;
      state.park = {
        id: 'park-1',
        kind: 'error',
        cause: { kind: 'system', code: 'install' },
        reasonRef: { kind: 'event', id: 'reason' },
        stepKey: 'cr/plan',
        cycle: 1,
        since: '2026-10-23T12:00:00.000Z',
        allowedInputs: ['resume'],
        sourceRef: null,
      };
    });
    const accepted = acceptInput(before, {
      id: 'resume-1',
      kind: 'resume',
      source: { kind: 'control', id: 'resume-1' },
      generation: before.generation,
      parkId: 'park-1',
      position: { stepKey: 'cr/plan', cycle: 1, seq: before.seq },
    }).state;
    const after = clearFor(accepted, { kind: 'resume', inputId: 'resume-1' }).state;
    const event = projectionEvent(
      after,
      'blocked',
      'planning',
      '2026-10-23T12:00:01.000Z',
      'corr',
      undefined,
      accepted,
    );
    expect(event.data['reason']).toBe(RESUME_FROM_BLOCK_REASON);
    expect(after.park).toBeNull();
    expect(after.steps['cr/plan']?.cycle).toBe(1);
  });
});
