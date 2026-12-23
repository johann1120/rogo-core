// What the workflow hands each level activity of its upstream, by id (plan-review-on-the-shared-doer-
// reviewer-base 3.1, `workflows/upstream.ts`): the accepted delivery of every ancestor level that ran,
// root first, read off the frozen rows and CR state alone; a reviewer also the delivery it reviews.
// On the default tables — every level's gate row carries its level since 3.1 — at full depth and at
// `minimal` (the detailed design skipped, the planner built on the architect), for a panel's seats,
// in a phase and at the final fix; undefined for a definition frozen before the rows carried their
// level, and for anything that is no level's.

import type { CrState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  completionUpstreamOf,
  upstreamOf,
} from '../../../src/change-requests/infrastructure/temporal/workflows/upstream.js';

const CR = buildDefaultDefinition('cr').steps;
const PHASE = buildDefaultDefinition('phase').steps;
const DEFINITIONS = { cr: CR, phase: PHASE };

type Step = CrState['steps'][string];
function step(status: Step['status'], recordId?: string): Step {
  return {
    status,
    ...(recordId !== undefined && {
      deliveryRecordRef: { kind: 'activity_record', id: recordId },
    }),
  } as Step;
}
function rowOf(rows: readonly WorkflowStepRow[], stepIndex: number): WorkflowStepRow {
  const row = rows.find((candidate) => candidate.stepIndex === stepIndex);
  if (row === undefined) throw new Error(`no step ${String(stepIndex)}`);
  return row;
}
const cr = (stepIndex: number) => `cr/${rowOf(CR, stepIndex).id}`;
const phase = (phaseId: string, stepIndex: number) =>
  `phase:${phaseId}/${rowOf(PHASE, stepIndex).id}`;

// The CR's design, detailed design, test decision and plan accepted: steps 2, 4, 6 and 7 of the
// default table.
function accepted(extra: Record<string, Step> = {}): Record<string, Step> {
  return {
    [cr(1)]: step('success', 'triage'),
    [cr(2)]: step('success', 'design'),
    [cr(4)]: step('success', 'detail'),
    [cr(6)]: step('success', 'tests'),
    [cr(7)]: step('success', 'plan'),
    ...extra,
  };
}
function at(
  steps: Record<string, Step>,
  stepKey: string,
  activityType: string,
  phaseId: string | null = null,
  definitions = DEFINITIONS,
  more: Partial<Pick<CrState, 'phases'>> & { revises?: Record<string, string[]> } = {},
) {
  const { revises = {}, ...state } = more;
  return upstreamOf({
    state: { steps, position: { phaseId } as CrState['position'], ...state },
    definitions,
    stepKey,
    activityType,
    // The run's gate records (one-cr-store 8.4): the last accepted revise of each.
    lastRevise: (gateKey) => new Map(Object.entries(revises)).get(gateKey)?.at(-1),
  });
}

// The change request's phases as CR state lists them, numbered in order.
function phasesOf(...ids: string[]): CrState['phases'] {
  return ids.map((id, index) => ({
    id,
    number: index + 1,
    name: `Phase ${String(index + 1)}`,
    description: null,
    status: 'completed',
  }));
}

// A developer delivery, by its record id.
function work(recordId: string) {
  return { level: 'developer', recordId };
}

// The rows as a definition frozen before its gate rows carried their level.
function withoutLevels(rows: readonly WorkflowStepRow[]): WorkflowStepRow[] {
  return rows.map((row) => {
    if (row.kind !== 'gate_cycle') return row;
    const config = { ...row.config };
    delete config.levelId;
    delete config.levelParent;
    delete config.levelParentWhenSkipped;
    return { ...row, config };
  });
}

function withoutCompletionInputs(rows: readonly WorkflowStepRow[]): WorkflowStepRow[] {
  return rows.map((row) => {
    if (row.kind === 'child_workflow') return row;
    const config = { ...row.config };
    delete config.completionPolicy;
    delete config.completionInput;
    return { ...row, config } as WorkflowStepRow;
  });
}

const ARCHITECT = { level: 'architect', recordId: 'design' };
const DETAIL = { level: 'detailed_design', recordId: 'detail' };
const PLANNER = { level: 'planner', recordId: 'plan' };

function completionAt(
  steps: Record<string, Step>,
  stepKey: string,
  activityType: string,
  phaseId: string | null = null,
  phases = phasesOf('p1', 'p2'),
  definitions = DEFINITIONS,
  fix?: string,
) {
  return completionUpstreamOf({
    state: { steps, position: { phaseId } as CrState['position'], phases },
    definitions,
    stepKey,
    activityType,
    lastRevise: () => fix,
  });
}

describe('completion input capability', () => {
  it('hands the local check, committer and closer the same accepted delivery plus accepted phase coverage', () => {
    const steps = accepted({ [phase('p1', 1)]: step('success', 'accepted-revise') });
    const expected = {
      upstream: [ARCHITECT, DETAIL, PLANNER],
      reviewed: work('accepted-revise'),
      phaseDeliveries: { level: 'developer', references: [work('accepted-revise')] },
    };
    const local = completionAt(steps, phase('p1', 2), 'local_verification', 'p1');
    const closer = completionAt(steps, phase('p1', 5), 'phase_closer', 'p1');
    const committer = completionAt(steps, phase('p1', 4), 'phase_committer', 'p1');
    expect(local).toMatchObject(expected);
    expect(closer).toMatchObject(expected);
    expect(committer).toMatchObject(expected);
    expect(local?.completionInput).toEqual({
      level: 'developer',
      aggregate: false,
      consumers: ['local_verification'],
    });
    expect(closer?.completionInput).toEqual({ level: 'developer', aggregate: false });
    expect(committer?.completionInput).toEqual({ level: 'developer', aggregate: false });
  });

  it('hands aggregate verification the exact phases and final fix without pretending it is a reviewer', () => {
    const steps = accepted({
      [phase('p2', 1)]: step('success', 'work-p2'),
      [phase('p1', 1)]: step('success', 'work-p1'),
    });
    expect(
      completionAt(
        steps,
        cr(10),
        'local_verification',
        null,
        phasesOf('p2', 'p1'),
        DEFINITIONS,
        'accepted-fix',
      ),
    ).toMatchObject({
      upstream: [
        ARCHITECT,
        DETAIL,
        PLANNER,
        work('work-p2'),
        work('work-p1'),
        work('accepted-fix'),
      ],
      aggregateLevel: 'developer',
      completionInput: { level: 'developer', aggregate: true, consumers: ['local_verification'] },
    });
    expect(at(steps, cr(10), 'local_verification')).toBeUndefined();
  });

  it('gives doers and phase reviewers a separate accepted phase view, including explicit emptiness', () => {
    const empty = { level: 'developer', references: [] };
    expect(completionAt(accepted(), phase('p1', 1), 'developer', 'p1')).toMatchObject({
      upstream: [ARCHITECT, DETAIL, PLANNER],
      phaseDeliveries: empty,
    });
    const steps = accepted({ [phase('p1', 1)]: step('success', 'work-p1') });
    expect(completionAt(steps, phase('p1', 2), 'code_review_l2', 'p1')).toMatchObject({
      reviewed: work('work-p1'),
      phaseDeliveries: { level: 'developer', references: [work('work-p1')] },
    });
    expect(completionAt(steps, cr(10), 'developer')).toMatchObject({
      upstream: [ARCHITECT, DETAIL, PLANNER],
      phaseDeliveries: { level: 'developer', references: [work('work-p1')] },
    });
  });

  it('freezes policy provenance for every registered level and omits old snapshots', () => {
    const handed = completionAt(accepted(), cr(2), 'solution_architect');
    expect(handed?.completionPolicy?.revision).toBe('completion-v1');
    expect(
      completionAt(accepted(), cr(2), 'solution_architect', null, [], {
        cr: withoutCompletionInputs(CR),
        phase: withoutCompletionInputs(PHASE),
      }),
    ).toBeUndefined();
    expect(at(accepted(), cr(2), 'solution_architect')).toEqual({ upstream: [] });
  });

  it('a differently named system consumer uses the same declaration without a framework branch', () => {
    const changed = PHASE.map((row) =>
      row.stepIndex === 5 ? { ...row, activityType: 'fixture_completion' } : row,
    ) as WorkflowStepRow[];
    const steps = accepted({ [phase('p1', 1)]: step('success', 'work-p1') });
    expect(
      completionAt(steps, phase('p1', 5), 'fixture_completion', 'p1', phasesOf('p1'), {
        cr: CR,
        phase: changed,
      })?.reviewed,
    ).toEqual(work('work-p1'));
  });
});

describe('upstream by id (3.1)', () => {
  it('full depth: every doer is handed its ancestors root first; the top level none', () => {
    const steps = accepted();
    expect(at(steps, cr(2), 'solution_architect')).toEqual({ upstream: [] });
    expect(at(steps, cr(4), 'detailed_design')).toEqual({ upstream: [ARCHITECT] });
    expect(at(steps, cr(6), 'test_determination')).toEqual({ upstream: [ARCHITECT, DETAIL] });
    expect(at(steps, cr(7), 'release_planner')).toEqual({ upstream: [ARCHITECT, DETAIL] });
    // A revise at its own gate: the same ancestors.
    expect(at(steps, cr(8), 'release_planner')).toEqual({ upstream: [ARCHITECT, DETAIL] });
    expect(at(steps, cr(5), 'detailed_design')).toEqual({ upstream: [ARCHITECT] });
  });

  it("full depth: a reviewer is handed its producer level's ancestors and the delivery under review", () => {
    const steps = accepted();
    expect(at(steps, cr(3), 'design_review_l2')).toEqual({
      upstream: [],
      reviewed: ARCHITECT,
    });
    expect(at(steps, cr(5), 'detailed_design_review_l1')).toEqual({
      upstream: [ARCHITECT],
      reviewed: DETAIL,
    });
    expect(at(steps, cr(8), 'plan_review_l3')).toEqual({
      upstream: [ARCHITECT, DETAIL],
      reviewed: PLANNER,
    });
  });

  it("a reviewer's `reviewed` is the producer's current delivery: the gate's last revise", () => {
    const steps = accepted({ [cr(7)]: step('success', 'plan-revise-2') });
    expect(at(steps, cr(8), 'plan_review_l2')).toEqual({
      upstream: [ARCHITECT, DETAIL],
      reviewed: { level: 'planner', recordId: 'plan-revise-2' },
    });
  });

  it('minimal: the detailed design skipped at the triage depth, the planner is built on the architect (`parentWhenSkipped`)', () => {
    const steps = accepted({
      [cr(4)]: step('skipped'),
      [cr(5)]: step('skipped'),
      [cr(6)]: step('skipped'),
    });
    expect(at(steps, cr(7), 'release_planner')).toEqual({ upstream: [ARCHITECT] });
    expect(at(steps, cr(8), 'plan_review_l2')).toEqual({
      upstream: [ARCHITECT],
      reviewed: PLANNER,
    });
    // The developer, below the planner, is built on the planner and the architect.
    expect(at(steps, phase('p1', 1), 'developer', 'p1')).toEqual({
      upstream: [ARCHITECT, PLANNER],
    });
  });

  it('a parent not yet accepted is not handed (the doer is never handed an id CR state did not accept)', () => {
    const steps = accepted({ [cr(4)]: step('running', 'detail-in-flight') });
    expect(at(steps, cr(7), 'release_planner')).toEqual({ upstream: [ARCHITECT] });
  });

  it("a panel's members and its consolidator are handed the same upstream as a single run", () => {
    // The design panel (09-design-panel): every seat — member or consolidator, at the opening or
    // at a revise — runs the step's own activity type at the step; the seat is no input of the
    // answer, so each is handed the level's ancestors. The panel sim proves the seats' calls.
    const steps = accepted();
    expect(at(steps, cr(2), 'solution_architect')).toEqual({ upstream: [] });
    expect(at(steps, cr(4), 'detailed_design')).toEqual({ upstream: [ARCHITECT] });
    expect(at(steps, cr(5), 'detailed_design')).toEqual({ upstream: [ARCHITECT] });
  });

  it("phase steps: the developer and its code review get the CR's architect, detailed design and planner; code review also the phase developer's delivery", () => {
    const steps = accepted({
      [phase('p1', 1)]: step('success', 'work-p1'),
      [phase('p2', 1)]: step('success', 'work-p2'),
    });
    expect(at(steps, phase('p1', 1), 'developer', 'p1')).toEqual({
      upstream: [ARCHITECT, DETAIL, PLANNER],
    });
    // The developer's revise at the code review gate.
    expect(at(steps, phase('p2', 2), 'developer', 'p2')).toEqual({
      upstream: [ARCHITECT, DETAIL, PLANNER],
    });
    expect(at(steps, phase('p2', 2), 'code_review_l2', 'p2')).toEqual({
      upstream: [ARCHITECT, DETAIL, PLANNER],
      reviewed: { level: 'developer', recordId: 'work-p2' },
    });
    // The repository's checks beside the reviewer are no level's reviewer.
    expect(at(steps, phase('p2', 2), 'local_verification', 'p2')).toBeUndefined();
    // Nothing else in a phase is a level's.
    expect(at(steps, phase('p1', 0), 'phase_planner', 'p1')).toBeUndefined();
  });

  it("the final fix — the developer at the final review gate — gets the CR's architect, detailed design and planner", () => {
    const steps = accepted();
    expect(at(steps, cr(10), 'developer')).toEqual({ upstream: [ARCHITECT, DETAIL, PLANNER] });
    expect(at(steps, cr(10), 'local_verification')).toBeUndefined();
  });

  // Phase 5 (5.5): the final review is an aggregate — told apart by its row (a CR-scope gate that is
  // no level's own, its producer the doer of a level run per phase), never by its name.
  it('the final review: the developer’s ancestors, every phase’s accepted delivery in phase order, and from its second round the CR-scope fix — all at the developer’s level, no `reviewed`', () => {
    const steps = accepted({
      [phase('p2', 1)]: step('success', 'work-p2'),
      [phase('p1', 1)]: step('success', 'work-p1'),
    });
    const phases = phasesOf('p1', 'p2');
    // Round 1: no CR-scope delivery yet — the phase deliveries alone.
    expect(at(steps, cr(10), 'cr_reviewer', null, DEFINITIONS, { phases })).toEqual({
      upstream: [ARCHITECT, DETAIL, PLANNER, work('work-p1'), work('work-p2')],
    });
    // Round 2, after the gate sent it back: the fix too — the last revise.
    const revises = { [cr(10)]: ['fix-1', 'fix-2'] };
    expect(at(steps, cr(10), 'cr_reviewer', null, DEFINITIONS, { phases, revises })).toEqual({
      upstream: [ARCHITECT, DETAIL, PLANNER, work('work-p1'), work('work-p2'), work('fix-2')],
    });
    // A phase whose delivery is not accepted is not handed.
    const running = accepted({
      [phase('p1', 1)]: step('success', 'work-p1'),
      [phase('p2', 1)]: step('running', 'work-p2'),
    });
    expect(at(running, cr(10), 'cr_reviewer', null, DEFINITIONS, { phases })).toEqual({
      upstream: [ARCHITECT, DETAIL, PLANNER, work('work-p1')],
    });
    // The repository's checks beside it are no reviewer; a definition frozen without the level
    // fields hands it nothing — the legacy path.
    expect(at(steps, cr(10), 'local_verification', null, DEFINITIONS, { phases })).toBeUndefined();
    const frozen = { cr: withoutLevels(CR), phase: withoutLevels(PHASE) };
    expect(at(steps, cr(10), 'cr_reviewer', null, frozen, { phases })).toBeUndefined();
  });

  it('a step that is no level’s is handed nothing', () => {
    const steps = accepted();
    expect(at(steps, cr(1), 'design_triage')).toBeUndefined();
    expect(at(steps, cr(11), 'preview_deploy')).toBeUndefined();
    expect(at(steps, cr(9), 'developer')).toBeUndefined();
    expect(at(steps, 'cr/no-such-step', 'solution_architect')).toBeUndefined();
  });

  it('a definition frozen without the level fields: undefined everywhere — the legacy path', () => {
    const frozen = { cr: withoutLevels(CR), phase: withoutLevels(PHASE) };
    expect(
      CR.filter((row) => row.kind === 'gate_cycle' && row.config.levelId !== undefined),
    ).toHaveLength(3);
    const steps = accepted({ [phase('p1', 1)]: step('success', 'work-p1') });
    expect(at(steps, cr(2), 'solution_architect', null, frozen)).toBeUndefined();
    expect(at(steps, cr(7), 'release_planner', null, frozen)).toBeUndefined();
    expect(at(steps, cr(8), 'plan_review_l2', null, frozen)).toBeUndefined();
    expect(at(steps, phase('p1', 1), 'developer', 'p1', frozen)).toBeUndefined();
    expect(at(steps, phase('p1', 2), 'code_review_l2', 'p1', frozen)).toBeUndefined();
  });
});
