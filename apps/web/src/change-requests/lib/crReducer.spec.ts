import { describe, expect, it } from 'vitest';
import {
  activityStep,
  changeRequest,
  definition,
  phase,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import { liveStepOf } from '../features/plan-progress/live-step';
import { adoptServerSnapshot, foldCrEvent, seedCrSnapshot } from './crReducer';
import { checkpointAtLeast } from './projectedState';
import type { WorkflowEventOnWire } from './snapshotTypes';

function wire(type: string, data: Record<string, unknown> = {}): WorkflowEventOnWire {
  return {
    type,
    data,
    correlationId: 'c',
    changeRequestId: 'cr-1',
    phaseId: null,
    occurredAt: '2026-06-01T00:00:00Z',
  };
}
function at(ev: WorkflowEventOnWire, occurredAt: string): WorkflowEventOnWire {
  return { ...ev, occurredAt };
}
describe('checkpoint and history boundaries', () => {
  it.each([
    'cr.state.changed',
    'cr.blocked',
    'cr.workflow.failed',
    'cr.gate.overridden',
    'cr.gate.max_cycles',
    'cr.stepped_in',
    'cr.phase.started',
    'cr.phase.completed',
    'cr.phase.failed',
    'cr.preview.waiting',
    'cr.preview.slot_taken',
  ])('%s invalidates without guessing current progress', (type) => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design' }),
      workflowDefinition: definition([activityStep()]),
    });
    const next = foldCrEvent(
      s,
      wire(type, {
        toStatus: 'completed',
        reason: 'stale failure',
        phaseId: 'new',
        activityType: 'other',
        stepIndex: 90,
      }),
    );
    expect(next).toBe(s);
    expect(next.projection).toBe(s.projection);
  });
  it('appends an activity history record without moving the live position', () => {
    const s = snapshot({
      changeRequest: changeRequest({ status: 'design' }),
      workflowDefinition: definition([activityStep()]),
      crActivityRecords: [record({ status: 'in_progress' })],
    });
    const before = liveStepOf(s, []);
    const next = foldCrEvent(
      s,
      wire('cr.activity.started', { activityRecordId: 'later', activityType: 'other', cycle: 99 }),
    );
    expect(next.crActivityRecords.at(-1)?.id).toBe('later');
    expect(liveStepOf(next, [])).toEqual(before);
    expect(next.projection).toBe(s.projection);
  });
  it('upserts the same record and retains its panel identity', () => {
    const s = snapshot();
    const started = foldCrEvent(
      s,
      wire('cr.activity.started', {
        activityRecordId: 'member',
        activityType: 'reviewer',
        panel: { role: 'member', key: 'm1' },
        cycle: 2,
        stepKey: 'review~m1/cycle-2',
      }),
    );
    const completed = foldCrEvent(
      started,
      wire('cr.activity.completed', {
        activityRecordId: 'member',
        activityType: 'reviewer',
        status: 'success',
        outputData: { summary: 'ready' },
      }),
    );
    expect(completed.crActivityRecords).toHaveLength(1);
    expect(completed.crActivityRecords[0]).toMatchObject({
      id: 'member',
      status: 'success',
      outputData: { summary: 'ready' },
      inputData: { panel: { role: 'member', key: 'm1' }, parameters: { cycle: 2 } },
    });
    expect(completed.projection).toBe(s.projection);
  });
  it('places phase activity history in its exact existing phase', () => {
    const s = snapshot({ phases: [{ phase: phase({ id: 'p' }), activityRecords: [] }] });
    const next = foldCrEvent(
      s,
      wire('cr.activity.started', {
        activityRecordId: 'r',
        activityType: 'developer',
        phaseId: 'p',
      }),
    );
    expect(next.phases[0]?.activityRecords[0]?.id).toBe('r');
    expect(next.projection).toBe(s.projection);
  });
  it('reapplies only newer history over an authoritative refetch', () => {
    const s = snapshot({ changeRequest: changeRequest({ updatedAt: '2026-05-01T00:00:00Z' }) });
    const activity = wire('cr.activity.started', {
      activityRecordId: 'new',
      activityType: 'designer',
    });
    const progress = wire('cr.state.changed', { toStatus: 'completed' });
    const adopted = adoptServerSnapshot(s, [activity, progress]);
    expect(adopted.state.crActivityRecords[0]?.id).toBe('new');
    expect(adopted.state.projection).toBe(s.projection);
    expect(adopted.state.changeRequest.status).toBe(s.changeRequest.status);
  });
  it('a snapshot read after a redo drops the old attempt, in whatever order its events and the replacement’s arrive', () => {
    const afterRedo = snapshot({
      changeRequest: changeRequest({ updatedAt: '2026-06-01T00:00:10Z' }),
      crActivityRecords: [record({ id: 'earlier-step', status: 'success' })],
    });
    const oldStart = at(
      wire('cr.activity.started', { activityRecordId: 'old', activityType: 'plan_review' }),
      '2026-06-01T00:00:01Z',
    );
    const oldDone = at(
      wire('cr.activity.completed', {
        activityRecordId: 'old',
        activityType: 'plan_review',
        status: 'success',
      }),
      '2026-06-01T00:00:09Z',
    );
    const freshStart = at(
      wire('cr.activity.started', { activityRecordId: 'fresh', activityType: 'plan_review' }),
      '2026-06-01T00:00:12Z',
    );
    for (const buffered of [
      [oldStart, oldDone, freshStart],
      [freshStart, oldDone, oldStart],
      [oldDone, freshStart, oldStart],
    ]) {
      const adopted = adoptServerSnapshot(afterRedo, buffered);
      expect(adopted.state.crActivityRecords.map((row) => row.id)).toEqual([
        'earlier-step',
        'fresh',
      ]);
    }
    expect(adoptServerSnapshot(afterRedo, [oldStart, oldDone]).state.crActivityRecords).toEqual(
      afterRedo.crActivityRecords,
    );
  });
  it('compares generation before sequence, with no timestamp ordering', () => {
    const identity = { generation: 2, seq: 10 };
    expect(checkpointAtLeast({ generation: 2, seq: 9 }, identity)).toBe(false);
    expect(checkpointAtLeast({ generation: 1, seq: 9999 }, identity)).toBe(false);
    expect(checkpointAtLeast({ generation: 3, seq: 0 }, identity)).toBe(true);
  });
  it('event replay cannot manufacture a checkpoint', () => {
    expect(seedCrSnapshot('cr-1', 'design').projection.state.lifecycle.kind).toBe('draft');
    expect(
      foldCrEvent(
        seedCrSnapshot('cr-1', 'design'),
        wire('cr.state.changed', { toStatus: 'completed' }),
      ).changeRequest.status,
    ).toBe('design');
  });
});
