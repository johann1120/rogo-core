// The readers that read a gate's rounds (_plans/activity-data-model.md 5.3): given a gate's
// records placed by the run tree, a round is the stored round — a redo's later round at the same
// gate cycle is not mixed with an earlier one — and an earlier run never answers for this one.
// Without a tree each reads as before.

import { describe, expect, it } from 'vitest';

import { round, run, runStep } from '@/shared/lib/__fixtures__/runTree';
import {
  definition,
  gateStep,
  panelConsolidator,
  panelMember,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';

import {
  DESIGN_REVIEW,
  designGateRuns,
  fix,
  PHASE,
  revisedDesign,
} from '../components/cr-detail/__fixtures__/designGateRuns';
import {
  restartedAtDesign,
  twoRunSnapshot,
  withoutRunTree,
} from '../components/cr-detail/__fixtures__/finalReviewRuns';
import { cycleOptions } from '../components/cr-detail/CyclePicker';
import { deriveGateSummary } from '../components/cr-detail/deriveGateSummary';
import { followUpsOfReview } from '../components/cr-detail/reviewFollowUpsModel';
import { stageOfStep } from '../features/plan-progress/live-step';
import { cyclesRunFor, leftOutOfRound, SKIPPED_BEHIND_CHECK } from './gateValidators';
import { isPanelStandIn, stepRecords } from './panel';
import { derivePreviewUrl } from './previewUrl';
import { requirementAssignment } from './requirements';
import { runTreeReader, shownWorkflowStep, type WorkflowStepRecords } from './runTree';
import type { ActivityRecordRow, StepRoundNode } from './snapshotTypes';

const GATE = gateStep({
  id: 'g',
  stepIndex: 0,
  config: {
    producerActivityType: 'design',
    validatorActivityTypes: ['local_verification', 'design_review'],
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  },
});

// A gate placed by the run tree: one stored round per entry, in order.
function placedGate(
  rounds: readonly { gateCycle: number; records: ActivityRecordRow[]; redo?: boolean }[],
): WorkflowStepRecords {
  const nodes: StepRoundNode[] = rounds.map((r, i) =>
    round(`round-${String(i + 1)}`, i + 1, r.records, {
      gateCycle: r.gateCycle,
      ...(r.redo === true && { openedBy: 'redo' as const }),
    }),
  );
  const snap = snapshot({
    workflowDefinition: definition([GATE]),
    crActivityRecords: rounds.flatMap((r) => r.records),
    runs: [run('run-1', 1, [runStep('g', nodes, { kind: 'gate_cycle' })], { current: true })],
    currentRunId: 'run-1',
    unplaced: [],
  });
  return runTreeReader(snap).step(GATE, null);
}

function told(id: string, activityType: string, cycle: number, over?: Partial<ActivityRecordRow>) {
  return record({ id, activityType, inputData: { parameters: { cycle } }, ...over });
}

const failedCheck = (id: string, cycle: number) =>
  told(id, 'local_verification', cycle, {
    status: 'failed',
    outputData: { shape: 'system_result', decision: 'rejected' },
  });
const passedCheck = (id: string, cycle: number) =>
  told(id, 'local_verification', cycle, {
    outputData: { shape: 'system_result', decision: 'approved' },
  });

describe('gateValidators — a placed gate reads its rounds', () => {
  // Round 1 at cycle 1, round 2 at cycle 2, then a redo: round 3 at cycle 1 again, whose check
  // failed, so its reviewer was never asked.
  const rounds = [
    { gateCycle: 1, records: [passedCheck('lv-1', 1), told('rev-1', 'design_review', 1)] },
    { gateCycle: 2, records: [passedCheck('lv-2', 2), told('rev-2', 'design_review', 2)] },
    { gateCycle: 1, records: [failedCheck('lv-3', 1)], redo: true },
  ];

  it('the gate is on its latest round’s cycle, not the highest any record was told', () => {
    const gate = placedGate(rounds);
    const types = ['local_verification', 'design_review'];
    expect(cyclesRunFor(types, gate)).toBe(1);
    expect(cyclesRunFor(types, gate.records)).toBe(2);
  });

  it('a reviewer left out behind the redo round’s failed check is not missing', () => {
    const gate = placedGate(rounds);
    const types = ['local_verification', 'design_review'];
    expect(leftOutOfRound(types, 'design_review', 1, gate)).toBe(SKIPPED_BEHIND_CHECK);
    // Read by told cycle, round 1's review hides the redo round's skip.
    expect(leftOutOfRound(types, 'design_review', 1, gate.records)).toBeNull();
  });
});

describe('panel — a placed gate’s panel runs are its rounds', () => {
  it('a redo round at the same gate cycle is a panel run of its own', () => {
    const m1 = panelMember('m1', 1, { id: 'm1-a', status: 'failed' });
    const m2 = panelMember('m2', 1, { id: 'm2-a' });
    const m1b = panelMember('m1', 1, { id: 'm1-b' });
    const m2b = panelMember('m2', 1, { id: 'm2-b' });
    const consolidator = panelConsolidator([m1b, m2b], 1, { id: 'c-b' });
    const gate = placedGate([
      { gateCycle: 1, records: [m1, m2] },
      { gateCycle: 1, records: [m1b, m2b, consolidator], redo: true },
    ]);
    const placed = stepRecords(gate);
    expect(placed.map((r) => (isPanelStandIn(r) ? 'stand-in' : r.id))).toEqual(['stand-in', 'c-b']);
    expect(placed[0]?.status).toBe('failed');
    // By told cycle the first run's members read as the consolidator's own.
    expect(stepRecords(gate.records).map((r) => r.id)).toEqual(['c-b']);
  });
});

describe('cycleOptions — a placed step’s chips are its rounds', () => {
  it('a redo’s round at cycle 1 is its own chip, not a replacement of the first', () => {
    const gate = placedGate([
      { gateCycle: 1, records: [told('rev-1', 'design_review', 1)] },
      { gateCycle: 1, records: [told('rev-2', 'design_review', 1)], redo: true },
    ]);
    const reviews = gate.records.filter((r) => r.activityType === 'design_review');
    expect(cycleOptions(reviews, gate).map((o) => o.record.id)).toEqual(['rev-1', 'rev-2']);
    expect(cycleOptions(reviews).map((o) => o.record.id)).toEqual(['rev-2']);
  });
});

describe('the gate summary and the stage of a placed record', () => {
  it('the design review’s summary of the revise reads the gate’s own round', () => {
    const summary = deriveGateSummary(designGateRuns(), revisedDesign);
    expect(summary?.validators.map((v) => v.activityType)).toEqual(['design_review']);
  });

  it('the stage of a placed record is its workflow step’s', () => {
    const snap = twoRunSnapshot();
    // The developer of the final review, not a phase's.
    expect(stageOfStep(snap, 'developer', null).nodeId).toBe('s2');
    expect(stageOfStep(designGateRuns(), 'developer', PHASE).nodeId).toBe(`phase-${PHASE}-p1`);
    expect(stageOfStep(withoutRunTree(designGateRuns()), 'developer', PHASE).nodeId).toBe(
      `phase-${PHASE}-p0`,
    );
  });

  it('the shown step is the node’s, else the step that ran the type last', () => {
    const snap = designGateRuns();
    const shown = (nodeId: string | null) =>
      shownWorkflowStep(snap, { activityType: 'solution_architect', phaseId: null, nodeId })?.id;
    expect(shown('s0')).toBe('s0');
    expect(shown('s1--solution_architect')).toBe('s1');
    expect(shown(null)).toBe(DESIGN_REVIEW.id);
    expect(
      shownWorkflowStep(snap, { activityType: 'developer', phaseId: PHASE, nodeId: null })?.id,
    ).toBe('p1');
    expect(fix.id).toBe('dev-2');
  });
});

function deploy(id: string, previewUrl: string): ActivityRecordRow {
  return record({ id, activityType: 'preview_deploy', outputData: { previewUrl } });
}

function plan(id: string, satisfies: string[]): ActivityRecordRow {
  return record({
    id,
    activityType: 'release_planner',
    outputData: {
      shape: 'structured',
      payload: { phases: [{ id: 'P1', title: 'one', satisfies, delivers: [] }] },
    },
  });
}

describe('current-run readers — an earlier run never answers', () => {
  it('the preview is the current run’s deploy', () => {
    const old = deploy('old-deploy', 'https://old.example');
    const snap = restartedAtDesign();
    const withOld = {
      ...snap,
      crActivityRecords: [...snap.crActivityRecords, old],
      runs: (snap.runs ?? []).map((r) =>
        r.id === 'run-1'
          ? { ...r, steps: [...r.steps, runStep('s9', [round('r1-deploy', 1, [old])])] }
          : r,
      ),
    };
    expect(derivePreviewUrl(withOld)).toBeNull();
    expect(derivePreviewUrl(withoutRunTree(withOld))).toEqual({ url: 'https://old.example' });
  });

  it('a requirement’s phase is the current run’s plan', () => {
    const old = plan('old-plan', ['R1']);
    const snap = restartedAtDesign();
    const withOld = {
      ...snap,
      crActivityRecords: [...snap.crActivityRecords, old],
      runs: (snap.runs ?? []).map((r) =>
        r.id === 'run-1'
          ? { ...r, steps: [...r.steps, runStep('s8', [round('r1-plan', 1, [old])])] }
          : r,
      ),
    };
    expect(requirementAssignment(withOld, 'R1').kind).toBe('no-plan');
  });

  it('a review is the latest of its seat in its own step of the current run', () => {
    const base = twoRunSnapshot();
    // The earlier run's review served last: by type over the scope it would be the latest.
    const snap = {
      ...base,
      crActivityRecords: [
        ...base.crActivityRecords.filter((r) => r.id !== 'old-review'),
        ...base.crActivityRecords.filter((r) => r.id === 'old-review'),
      ],
    };
    const proposals = [
      {
        id: 'p1',
        key: `review/${snap.changeRequest.id}/s2/T1`,
        proposedBy: 'cr_reviewer',
        createdAt: '2026-01-01T00:00:00Z',
        draft: { title: 'Review follow-up: x' },
      },
    ] as unknown as Parameters<typeof followUpsOfReview>[0];
    const third = snap.crActivityRecords.find((r) => r.id === 'rev-f3');
    if (third === undefined) throw new Error('no review');
    expect(followUpsOfReview(proposals, third, snap).map((p) => p.id)).toEqual(['p1']);
    expect(followUpsOfReview(proposals, third, withoutRunTree(snap))).toEqual([]);
  });
});
