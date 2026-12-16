import type { CrState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { projectedCycle, projectedStepState } from '@/change-requests/lib/projectedState';
import {
  activityStep,
  childStep,
  definition,
  gateStep,
  phase,
  record,
  snapshot,
  ticket,
} from '@/shared/lib/__fixtures__/snapshot';
import { latestPhaseStep, liveStepOf, phasesStageId, stageOfStep } from './live-step';

const design = activityStep({ id: 'design', activityType: 'designer' });
const gate = gateStep({
  id: 'review',
  config: {
    producerActivityType: 'designer',
    validatorActivityTypes: ['reviewer'],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});
const phases = childStep({ id: 'phases' });
const developer = activityStep({ id: 'dev', activityType: 'developer' });
function current(phaseId: string | null = null) {
  const s = snapshot({
    workflowDefinition: definition([design, gate, phases]),
    phaseWorkflowDefinition: definition([developer]),
    phases: [{ phase: phase({ id: 'p1' }), activityRecords: [] }],
  });
  const state = s.projection.state;
  state.lifecycle = { kind: 'active' };
  state.position = {
    crStepKey: phaseId === null ? 'cr/review' : 'cr/phases',
    crStepIndex: 1,
    phaseId,
    phaseIndex: phaseId === null ? -1 : 0,
    phaseStepKey: phaseId === null ? null : 'phase:p1/dev',
    phaseStepIndex: phaseId === null ? -1 : 0,
    activityType: phaseId === null ? 'reviewer' : 'developer',
    cycle: 2,
    gateAt: phaseId === null ? 'validators' : null,
  };
  Object.assign(state.steps, {
    'cr/review': {
      stepIndex: 1,
      kind: 'gate_cycle',
      statusOnEntry: 'design',
      activityType: 'reviewer',
      status: 'running',
      cycle: 2,
      recordIds: [],
    },
  });
  return s;
}
function park(state: CrState, kind: NonNullable<CrState['park']>['kind']) {
  state.park = {
    id: 'park',
    kind,
    cause: { kind: 'work', code: 'example' },
    reasonRef: null,
    stepKey: state.position.phaseStepKey ?? state.position.crStepKey ?? 'cr/review',
    cycle: 2,
    recordIds: [],
    since: '2026-01-01T00:00:00Z',
    allowedInputs: ['resume'],
    sourceRef: null,
  };
}
describe('live step from the checkpoint', () => {
  it('reads the exact gate cursor despite newer running records and unrelated tickets', () => {
    const s = current();
    s.crActivityRecords = [
      record({
        activityType: 'designer',
        status: 'in_progress',
        startedAt: '2099-01-01T00:00:00Z',
      }),
    ];
    s.openTickets = [ticket({ activityType: 'request_intake' })];
    expect(liveStepOf(s, s.openTickets)).toEqual({
      activityType: 'reviewer',
      phaseId: null,
      nodeId: 'review',
      stageId: 'review',
      why: 'running',
    });
    expect(projectedStepState(gate, s.projection)).toBe('active');
    expect(projectedCycle(s, gate)).toBe(2);
  });
  it('uses phase keys and the enclosing phase stage', () => {
    const s = current('p1');
    expect(liveStepOf(s, [])).toEqual({
      activityType: 'developer',
      phaseId: 'p1',
      nodeId: 'phase-p1-dev',
      stageId: 'phases',
      why: 'running',
    });
    expect(phasesStageId(s)).toBe('phases');
  });
  it.each([
    'verdict_wait',
    'ask_wait',
    'stop_point',
  ] as const)('marks %s as waiting without needing a ticket row', (kind) => {
    const s = current();
    park(s.projection.state, kind);
    expect(liveStepOf(s, [])?.why).toBe('waiting');
    expect(projectedStepState(gate, s.projection)).toBe('waiting');
  });
  it('shows a parked failure and preserves its cycle despite a later successful record', () => {
    const s = current();
    park(s.projection.state, 'exhausted');
    s.crActivityRecords = [
      record({
        activityType: 'reviewer',
        status: 'success',
        inputData: { parameters: { cycle: 99 } },
      }),
    ];
    expect(liveStepOf(s, [])?.why).toBe('stopped');
    expect(projectedStepState(gate, s.projection)).toBe('blocked');
    expect(projectedCycle(s, gate)).toBe(2);
  });
  it('ignores records before the first position and after terminal failure', () => {
    const s = current();
    s.projection.state.lifecycle = { kind: 'draft' };
    expect(liveStepOf(s, [])).toBeNull();
    s.projection.state.lifecycle = {
      kind: 'terminal',
      outcome: 'failed',
      at: s.changeRequest.updatedAt,
      evidenceRefs: [],
      retiredParkRef: null,
    };
    expect(liveStepOf(s, [])).toBeNull();
  });
  it('selects the closer from terminal position', () => {
    const s = current();
    s.projection.state.lifecycle = {
      kind: 'terminal',
      outcome: 'completed',
      at: s.changeRequest.updatedAt,
      evidenceRefs: [],
      retiredParkRef: null,
    };
    s.projection.state.position.activityType = 'cr_closer';
    s.projection.state.position.crStepKey = 'cr/closer';
    expect(liveStepOf(s, [])?.nodeId).toBe('closer');
    expect(liveStepOf(s, [])?.why).toBe('closer');
  });
  it('follows phase metadata instead of a newer record in another phase', () => {
    const s = current('p1');
    s.phases.push({
      phase: phase({ id: 'stale' }),
      activityRecords: [record({ activityType: 'other' })],
    });
    expect(latestPhaseStep(s)).toEqual({ activityType: 'developer', phaseId: 'p1' });
  });
  it('keeps historical navigation available through the frozen definition', () => {
    const s = current();
    expect(stageOfStep(s, 'designer', null)).toEqual({ nodeId: 'design', stageId: 'design' });
  });
});
