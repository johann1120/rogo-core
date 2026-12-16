import { describe, expect, it } from 'vitest';
import type {
  WorkflowEvent,
  WorkflowEventType,
} from '../../../src/change-requests/core/domain/workflow.js';
import {
  resolveEntityId,
  resolveEntityType,
} from '../../../src/shared/core/domain/workflow-event-log.js';

const READY_TO_CLOSE = 'work.signal.ready_to_close' as WorkflowEventType;
const PLAN_MOVED = 'work.signal.plan_moved' as WorkflowEventType;
const STALE = 'work.signal.stale' as WorkflowEventType;
const PROPOSAL_DECIDED = 'work.signal.proposal_decided' as WorkflowEventType;
function event(over: Partial<WorkflowEvent>): WorkflowEvent {
  return {
    type: 'cr.activity.started',
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    occurredAt: '2026-01-01T00:00:00.000Z',
    data: {},
    ...over,
  };
}
describe('resolveEntityType', () => {
  it('maps cr.step.* to implementation_phase, same as cr.phase.*', () => {
    expect(resolveEntityType('cr.step.reported')).toBe('implementation_phase');
    expect(resolveEntityType('cr.phase.started')).toBe('implementation_phase');
  });

  it('maps work.signal.* to work_item, and proposal_decided to work_item_proposal', () => {
    expect(resolveEntityType(READY_TO_CLOSE)).toBe('work_item');
    expect(resolveEntityType(PLAN_MOVED)).toBe('work_item');
    expect(resolveEntityType(STALE)).toBe('work_item');
    expect(resolveEntityType(PROPOSAL_DECIDED)).toBe('work_item_proposal');
  });
});

describe('resolveEntityId', () => {
  it('picks phaseId over activityRecordId for an implementation_phase event', () => {
    const id = resolveEntityId(
      event({
        type: 'cr.step.reported',
        phaseId: 'envelope-phase',
        data: { phaseId: 'phase-1', activityRecordId: 'record-1' },
      }),
    );
    expect(id).toBe('phase-1');
  });

  it('still picks activityRecordId for an activity_record event', () => {
    const id = resolveEntityId(
      event({
        type: 'cr.activity.started',
        data: { activityRecordId: 'record-1', phaseId: 'phase-1' },
      }),
    );
    expect(id).toBe('record-1');
  });
});
