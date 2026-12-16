// Every per-step pick on the CR page reads a panel as ONE step (review-panels 5.1): a gate with
// a two-member panel and a consolidator shows one chip per validator; a member that failed
// with no consolidator reads as the step failed, through the panel's stand-in; a resumed panel
// reads running again; a prior cycle is picked by its consolidator, never a member.

import { describe, expect, it } from 'vitest';

import { deriveStepStatus } from '@/change-requests/components/WorkflowDiagram/deriveStepStatus';
import { durationFor, latestRecordFor } from '@/change-requests/components/WorkflowGraph/stepMeta';
import { cyclesRunFor } from '@/change-requests/lib/gateValidators';
import type { ActivityRecordRow } from '@/change-requests/lib/snapshotTypes';
import {
  activityStep,
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';

import { cycleOptions } from './CyclePicker';
import { deriveGateSummary } from './deriveGateSummary';

const L2 = 'design_review_l2';
const COST = 'design_review_cost';
const gate = gateStep({
  id: 's1',
  stepIndex: 1,
  config: {
    producerActivityType: 'design',
    validatorActivityTypes: [L2, COST],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});
const steps = [activityStep({ id: 's0', stepIndex: 0, activityType: 'design' }), gate];

const running = { status: 'in_progress', completedAt: null } as const;

function review(verdict: string, decision: 'approved' | 'rejected') {
  return {
    contractId: 'design_review@1',
    decision,
    payload: { verdict, comments: [] },
  };
}

function member(key: string, cycle: number, over?: Partial<ActivityRecordRow>) {
  return panelMember(key, cycle, { activityType: L2, ...over });
}

function cost(cycle: number, over?: Partial<ActivityRecordRow>) {
  return record({
    id: `cost-c${String(cycle)}`,
    activityType: COST,
    inputData: { parameters: { cycle } },
    outputData: review('approve', 'approved'),
    ...over,
  });
}

function design(cycle: number | null) {
  return record({
    id: `design-c${String(cycle)}`,
    activityType: 'design',
    ...(cycle !== null && { inputData: { parameters: { cycle } } }),
  });
}

function crSnapshot(records: ActivityRecordRow[]) {
  return snapshot({
    workflowDefinition: definition(steps),
    crActivityRecords: records,
  });
}

// Cycle 1, done: two members (one rejected, one approved), the consolidator's revise, the
// cost lens's approval.
function roundOne() {
  const m1 = member('m1', 1, { outputData: review('revise', 'rejected') });
  const m2 = member('m2', 1, { outputData: review('approve', 'approved') });
  const consolidator = panelConsolidator([m1, m2], 1, {
    activityType: L2,
    outputData: review('revise', 'rejected'),
  });
  return { m1, m2, consolidator, records: [design(null), m1, m2, consolidator, cost(1)] };
}

describe('a gate with a panel on one validator', () => {
  it('shows one chip per validator, the consolidator’s verdict on the panel’s', () => {
    const { consolidator, records } = roundOne();
    const summary = deriveGateSummary(crSnapshot(records), consolidator);
    expect(summary?.validators.map((v) => [v.activityType, v.verdictLabel])).toEqual([
      [L2, 'revision requested'],
      [COST, 'approved'],
    ]);
  });

  it('reads the gate by the consolidator: a rejected round is turning, not approved', () => {
    const { records } = roundOne();
    expect(deriveStepStatus(gate, records, [])).toBe('active');
    expect(latestRecordFor(L2, records)?.id).toBe(roundOne().consolidator.id);
  });

  it('a member failed and no consolidator ran: the step reads failed through the stand-in', () => {
    const { records } = roundOne();
    const failed = [
      ...records,
      design(2),
      member('m1', 2, running),
      member('m2', 2, { status: 'failed', errorMessage: 'no submit' }),
      cost(2),
    ];
    expect(deriveStepStatus(gate, failed, [])).toBe('failed');
    const latest = latestRecordFor(L2, failed);
    expect(latest?.status).toBe('failed');
    expect(latest?.errorMessage).toBe('Panel member m2 failed: no submit');
    // Its round is the gate's: round 2, though no consolidator recorded it.
    expect(cyclesRunFor([L2, COST], failed)).toBe(2);
    const summary = deriveGateSummary(crSnapshot(failed), cost(2));
    expect(summary?.validators.map((v) => v.activityType)).toEqual([L2, COST]);
  });

  it('members delivered, consolidator not yet: no member’s verdict is the step’s', () => {
    const { records } = roundOne();
    const approve = { outputData: review('approve', 'approved') };
    const between = [
      ...records,
      design(2),
      member('m1', 2, approve),
      member('m2', 2, approve),
      cost(2),
    ];
    // Read off m2, the gate would be green: both validators "approved".
    expect(deriveStepStatus(gate, between, [])).toBe('active');
    const summary = deriveGateSummary(crSnapshot(between), cost(2));
    expect(summary?.validators.map((v) => [v.activityType, v.verdictLabel])).toEqual([
      [L2, 'pending'],
      [COST, 'approved'],
    ]);
  });

  it('members running with no consolidator: the gate reads running, with a clock', () => {
    const { records } = roundOne();
    const live = [...records, design(2), member('m1', 2, running), member('m2', 2, running)];
    expect(deriveStepStatus(gate, live, [])).toBe('active');
    expect(latestRecordFor(L2, live)?.status).toBe('in_progress');
    expect(durationFor(L2, live, Date.parse('2026-01-01T00:05:00Z'))).toBeDefined();
  });

  it('resume: the failed round’s new member runs read running, then the consolidator speaks', () => {
    const { records } = roundOne();
    const failedRound = [
      ...records,
      design(2),
      member('m1', 2, { id: 'm1-a', status: 'cancelled' }),
      member('m2', 2, { id: 'm2-a', status: 'failed' }),
      cost(2),
    ];
    const resumed = [
      ...failedRound,
      member('m1', 2, { id: 'm1-b', ...running }),
      member('m2', 2, { id: 'm2-b', ...running }),
    ];
    expect(latestRecordFor(L2, resumed)?.status).toBe('in_progress');
    expect(deriveStepStatus(gate, resumed, [])).toBe('active');

    const m1 = member('m1', 2, { id: 'm1-b', outputData: review('approve', 'approved') });
    const m2 = member('m2', 2, { id: 'm2-b', outputData: review('approve', 'approved') });
    const consolidator = panelConsolidator([m1, m2], 2, {
      id: 'consolidator-c2',
      activityType: L2,
      outputData: review('approve', 'approved'),
    });
    const done = [...failedRound, m1, m2, consolidator];
    expect(latestRecordFor(L2, done)?.id).toBe('consolidator-c2');
    expect(deriveStepStatus(gate, done, [])).toBe('success');
  });

  it('prior-cycle selection ignores member records: one option per cycle, the consolidator’s', () => {
    const { consolidator, records } = roundOne();
    const m1 = member('m1', 2, { outputData: review('approve', 'approved') });
    const m2 = member('m2', 2, { outputData: review('approve', 'approved') });
    const c2 = panelConsolidator([m1, m2], 2, { id: 'consolidator-c2', activityType: L2 });
    const options = cycleOptions([...records, m1, m2, c2].filter((r) => r.activityType === L2));
    expect(options.map((o) => [o.label, o.record.id, o.replaced.length])).toEqual([
      ['cycle 1', consolidator.id, 0],
      ['cycle 2', 'consolidator-c2', 0],
    ]);
  });
});
