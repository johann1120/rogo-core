import type { CrState, StepSourceRef, UpstreamRef } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  requirementSpecFactsFor,
  stepVerificationSources,
  verificationNamesOf,
} from '../../../src/change-requests/core/activities/requirement-specs-facts.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  priorOutputsByUpstream,
  type UpstreamReads,
} from '../../../src/change-requests/core/domain/prior-output.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefinitionFrom } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CR_STEPS, PHASE_STEPS } from '../../../src/change-requests/core/pipeline/step-tables.js';
import {
  exactDesignRunReferences,
  stepSourceRefsIn,
} from '../../../src/change-requests/core/review-protocol/exact-design-delivery.js';
import {
  runUpstreamOf,
  toldUpstream,
} from '../../../src/change-requests/core/review-protocol/upstream-reads.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  stepSourcesOf,
  upstreamOf,
} from '../../../src/change-requests/infrastructure/temporal/workflows/upstream.js';
import { definitionsBeforeTestDetermination } from '../../_helpers/before-test-determination.js';

const DEFINITIONS = {
  cr: buildDefinitionFrom('cr', CR_STEPS).steps,
  phase: buildDefinitionFrom('phase', PHASE_STEPS).steps,
};
const LEGACY = definitionsBeforeTestDetermination();
const CR = 'cr-handover';
const UNIT = 'test/unit/schedule.spec.ts';
const CASE = 'schedules the reminder';
const at = new Date('2026-12-23T08:00:00.000Z');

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
const cr = (stepIndex: number): string => `cr/${rowOf(DEFINITIONS.cr, stepIndex).id}`;
const phase = (phaseId: string, stepIndex: number): string =>
  `phase:${phaseId}/${rowOf(DEFINITIONS.phase, stepIndex).id}`;

function accepted(extra: Record<string, Step> = {}): Record<string, Step> {
  return {
    [cr(1)]: step('success', 'triage'),
    [cr(2)]: step('success', 'design'),
    [cr(4)]: step('success', 'detail'),
    [cr(6)]: step('success', 'decision'),
    [cr(7)]: step('success', 'plan'),
    ...extra,
  };
}
function query(
  steps: Record<string, Step>,
  stepKey: string,
  activityType: string,
  phaseId: string | null = null,
  definitions = DEFINITIONS,
) {
  return {
    state: { steps, position: { phaseId } as CrState['position'] },
    definitions,
    stepKey,
    activityType,
  };
}

function record(
  over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id' | 'activityType'>,
): ActivityRecordRow {
  return {
    changeRequestId: CR,
    phaseId: null,
    agentId: 'agent',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: `${over.id}/cycle-1` },
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}

function decision(title: string): Record<string, unknown> {
  return {
    shape: 'structured',
    contractId: 'test_determination@1',
    summary: title,
    payload: {
      summary: ['One test shows both results.'],
      cases: [
        {
          id: 'T1',
          requirementIds: ['R1', 'R2'],
          action: 'add',
          spec: UNIT,
          title,
          expected: 'The reminder is scheduled.',
          failure: 'A reminder that is never queued would pass.',
        },
        {
          id: 'T2',
          requirementIds: ['R3'],
          action: 'non_test',
          method: 'inspection',
          how: 'Read the rendered copy against the approved text.',
          expected: 'The copy reads as approved.',
          reason: 'The text is fixed and has no behaviour.',
        },
      ],
    },
  };
}

function design(contractId: string, levelId: string): Record<string, unknown> {
  return {
    shape: 'structured',
    summary: levelId,
    contractId,
    identity: { side: 'doer', levelId },
    payload: { summary: [levelId] },
    delivered: { documents: [] },
  };
}

const ARCHITECT = record({
  id: 'design',
  activityType: 'solution_architect',
  outputData: design('solution_design@1', 'architect'),
});
const DECISION = record({
  id: 'decision',
  activityType: 'test_determination',
  outputData: decision(CASE),
});
const DRAFT = record({
  id: 'decision-newer',
  activityType: 'test_determination',
  outputData: decision('a newer draft nobody accepted'),
  completedAt: new Date('2026-12-23T09:00:00.000Z'),
});
const MEMBER = record({
  id: 'decision-member',
  activityType: 'test_determination',
  outputData: decision('one seat’s proposal'),
  inputData: { stepKey: 'x', panel: { role: 'member', key: 'opus' } },
});
const RECORDS = [ARCHITECT, DECISION, DRAFT, MEMBER];

const ARCHITECT_REF: UpstreamRef = { level: 'architect', recordId: 'design' };
const SOURCE: StepSourceRef = { activityType: 'test_determination', recordId: 'decision' };
const SKIPPED: StepSourceRef = {
  activityType: 'test_determination',
  recordId: null,
  skipped: true,
};

function reads(
  stepSources: StepSourceRef[],
  records: readonly ActivityRecordRow[] = RECORDS,
  changeRequestId = CR,
): UpstreamReads {
  const run = runUpstreamOf(
    { upstream: [ARCHITECT_REF], stepSources },
    { changeRequestId, records, definition: null },
  );
  if (run === undefined) throw new Error('the run was told nothing');
  return run.reads;
}

beforeAll(() => {
  registerActivityContracts();
});
afterAll(() => {
  resetStructuredContracts();
});

describe('what the workflow hands of the test decision', () => {
  it('hands the decision the accepted designs by id, root first', () => {
    expect(upstreamOf(query(accepted(), cr(6), 'test_determination'))).toEqual({
      upstream: [ARCHITECT_REF, { level: 'detailed_design', recordId: 'detail' }],
    });
  });

  it('a revised design wins over its opening', () => {
    const revised = accepted({ [cr(4)]: step('success', 'detail-revise-2') });
    expect(upstreamOf(query(revised, cr(6), 'test_determination'))?.upstream).toEqual([
      ARCHITECT_REF,
      { level: 'detailed_design', recordId: 'detail-revise-2' },
    ]);
  });

  it('a design that is not accepted yet is not handed', () => {
    const open = accepted({ [cr(4)]: step('running', 'detail-draft') });
    expect(upstreamOf(query(open, cr(6), 'test_determination'))?.upstream).toEqual([ARCHITECT_REF]);
  });

  it('names the accepted decision to the planner, its review, the developer and code review', () => {
    const steps = accepted();
    expect(stepSourcesOf(query(steps, cr(7), 'release_planner'))).toEqual([SOURCE]);
    expect(stepSourcesOf(query(steps, cr(8), 'release_plan_review'))).toEqual([SOURCE]);
    expect(stepSourcesOf(query(steps, cr(10), 'developer'))).toEqual([SOURCE]);
    expect(stepSourcesOf(query(steps, phase('p1', 1), 'developer', 'p1'))).toEqual([SOURCE]);
    expect(stepSourcesOf(query(steps, phase('p1', 2), 'code_review', 'p1'))).toEqual([SOURCE]);
  });

  it('names it to no other step', () => {
    const steps = accepted();
    for (const index of [1, 2, 3, 4, 5, 6, 11, 12, 13])
      expect(stepSourcesOf(query(steps, cr(index), 'any')), String(index)).toBeUndefined();
    for (const index of [0, 3, 4, 5])
      expect(
        stepSourcesOf(query(steps, phase('p1', index), 'any', 'p1')),
        String(index),
      ).toBeUndefined();
  });

  it('says the step was skipped at a minimal triage, and missing when it has no accepted record', () => {
    const minimal = accepted({ [cr(4)]: step('skipped'), [cr(6)]: step('skipped') });
    expect(stepSourcesOf(query(minimal, cr(7), 'release_planner'))).toEqual([SKIPPED]);
    const open = accepted({ [cr(6)]: step('running', 'decision-draft') });
    expect(stepSourcesOf(query(open, cr(7), 'release_planner'))).toEqual([
      { activityType: 'test_determination', recordId: null },
    ]);
  });

  it('a definition frozen before the step is handed nothing of it', () => {
    const before = { cr: LEGACY.cr, phase: LEGACY.phase };
    const key = (stepIndex: number): string => `cr/${rowOf(LEGACY.cr, stepIndex).id}`;
    for (const row of LEGACY.cr)
      expect(
        stepSourcesOf(query({}, key(row.stepIndex), 'release_planner', null, before)),
        String(row.stepIndex),
      ).toBeUndefined();
    for (const row of LEGACY.phase)
      expect(
        stepSourcesOf(query({}, `phase:p1/${row.id}`, 'developer', 'p1', before)),
        String(row.stepIndex),
      ).toBeUndefined();
  });
});

describe('the accepted decision read by id', () => {
  it('is read off the record the run names, never the newest', () => {
    const upstream = reads([SOURCE]);
    expect(upstream.deliveries.get('test_determination')).toEqual({
      recordId: 'decision',
      output: DECISION.outputData,
    });
    expect(upstream.stepSources).toEqual(new Set(['test_determination']));
    expect(
      priorOutputsByUpstream({ test_determination: DRAFT.outputData ?? {} }, upstream)[
        'test_determination'
      ],
    ).toMatchObject({ payload: { cases: [{ title: CASE }, { id: 'T2' }] } });
  });

  it('a skipped step hands no decision, and a newer one by recency is dropped', () => {
    const upstream = reads([SKIPPED]);
    expect(upstream.deliveries.has('test_determination')).toBe(false);
    expect(upstream.stepSources).toEqual(new Set(['test_determination']));
    expect(
      priorOutputsByUpstream({ test_determination: DRAFT.outputData ?? {} }, upstream),
    ).not.toHaveProperty('test_determination');
  });

  it('stops the run on a missing id, another change request’s, a seat’s proposal or another step’s record', () => {
    expect(() => reads([{ activityType: 'test_determination', recordId: null }])).toThrow(
      'test_determination step source has no accepted delivery',
    );
    expect(() => reads([{ ...SOURCE, recordId: 'gone' }])).toThrow(
      'step source (record gone) is missing, foreign, or unsuccessful',
    );
    expect(() =>
      reads([SOURCE], [ARCHITECT, { ...DECISION, changeRequestId: 'another-cr' }]),
    ).toThrow('missing, foreign, or unsuccessful');
    expect(() => reads([{ ...SOURCE, recordId: 'decision-member' }])).toThrow(
      'is a panel member, not the accepted delivery',
    );
    expect(() => reads([{ ...SOURCE, recordId: 'design' }])).toThrow(
      'missing, foreign, or unsuccessful',
    );
    expect(() => reads([SOURCE], [ARCHITECT, { ...DECISION, status: 'failed' }])).toThrow(
      'missing, foreign, or unsuccessful',
    );
    expect(() => reads([SOURCE, SOURCE])).toThrow('names two test_determination deliveries');
  });

  it('a run told only its step sources is still read by id', () => {
    expect(toldUpstream({ stepSources: [SOURCE] })).toBe(true);
    expect(toldUpstream({})).toBe(false);
  });

  it('is read back off the run’s own record, and a contradicting input is refused', () => {
    const own = record({
      id: 'plan-run',
      activityType: 'release_planner',
      inputData: {
        stepKey: 'cr/planner/cycle-1',
        upstream: [ARCHITECT_REF],
        stepSources: [SOURCE],
      },
    });
    const context = {
      activityRecordId: 'plan-run',
      changeRequestId: CR,
      phaseId: null,
      activityType: 'release_planner',
      stepKey: 'cr/planner/cycle-1',
    };
    expect(exactDesignRunReferences(context, [...RECORDS, own]).stepSources).toEqual([SOURCE]);
    expect(() =>
      exactDesignRunReferences(
        { ...context, stepSources: [{ ...SOURCE, recordId: 'decision-newer' }] },
        [...RECORDS, own],
      ),
    ).toThrow('contradict their persisted input');
    expect(() => stepSourceRefsIn([{ activityType: 'test_determination' }])).toThrow(
      'step source references are malformed',
    );
  });
});

function factsInput(upstream: UpstreamReads) {
  return {
    levelId: 'developer',
    changeRequestId: CR,
    worktreePath: '/nowhere',
    crDocsDir: '/nowhere',
    planPhaseId: 'P1',
    upstream,
  };
}

describe('the developer’s requirement links', () => {
  it('the test decision is a verification source of its own, named in refusals', () => {
    expect(stepVerificationSources().map((entry) => entry.activityType)).toEqual([
      'test_determination',
    ]);
    expect(verificationNamesOf('developer', 'test_determination')).toBe('the test decision names');
    expect(verificationNamesOf('developer', 'detailed_design')).toBe(
      "the detailed design's verification names",
    );
  });

  it('come from the accepted decision where the run names one: one case, both its requirements', async () => {
    const facts = await requirementSpecFactsFor(factsInput(reads([SOURCE])));
    expect(facts.delivery).toEqual({
      source: 'test_determination',
      links: [
        { requirementId: 'R1', specs: [UNIT], cases: [CASE], edits: [UNIT] },
        { requirementId: 'R2', specs: [UNIT], cases: [CASE], edits: [UNIT] },
        { requirementId: 'R3', specs: [] },
      ],
    });
  });

  it('fall back to the level walk where the step was skipped', async () => {
    const facts = await requirementSpecFactsFor(factsInput(reads([SKIPPED])));
    expect(facts.delivery).toBeNull();
  });

  it('the decision wins over a design that names specs of its own', async () => {
    const facts = await requirementSpecFactsFor(
      factsInput(
        handed({ detailed_design: DETAIL, test_determination: decision(CASE) }, [
          'test_determination',
        ]),
      ),
    );
    expect(facts.delivery?.source).toBe('test_determination');
    expect(facts.unread).not.toContain('test_determination');
  });

  it('a decision skipped where the design ran is not replaced by the design, nor read as empty', async () => {
    const facts = await requirementSpecFactsFor(
      factsInput(handed({ detailed_design: DETAIL }, ['test_determination'])),
    );
    expect(facts.delivery).toBeNull();
    expect(facts.unread).toContain('test_determination');
  });

  it('at a minimal depth, where neither ran, the plan steps hold the links as before', async () => {
    const facts = await requirementSpecFactsFor(
      factsInput(handed({ release_planner: PLAN }, ['test_determination'])),
    );
    expect(facts.delivery).toMatchObject({
      source: 'planner',
      flagsUnnamed: true,
      links: [{ requirementId: 'R1', specs: [UNIT] }],
    });
    expect(facts.unread).not.toContain('test_determination');
  });

  it('a definition frozen before the step reads the design, as it did', async () => {
    const facts = await requirementSpecFactsFor(factsInput(handed({ detailed_design: DETAIL })));
    expect(facts.delivery).toEqual({
      source: 'detailed_design',
      links: [{ requirementId: 'R1', specs: [UNIT], cases: [CASE] }],
    });
  });
});

const DETAIL = {
  ...design('detailed_design@1', 'detailed_design'),
  payload: {
    summary: ['detailed_design'],
    verification: [{ requirementId: 'R1', method: 'test', specs: [UNIT], cases: [CASE] }],
  },
};
const PLAN = {
  ...design('release_plan@1', 'planner'),
  payload: {
    summary: ['planner'],
    phases: [
      {
        id: 'P1',
        satisfies: ['R1'],
        files: [{ path: UNIT, status: 'new' }],
        steps: [{ id: 'S1', files: [UNIT], verifies: ['R1'] }],
      },
    ],
  },
};

function handed(outputs: Record<string, Record<string, unknown>>, named?: string[]): UpstreamReads {
  return {
    levelDoers: new Set(Object.keys(outputs)),
    deliveries: new Map(
      Object.entries(outputs).map(([type, output]) => [
        type,
        { recordId: `${type}-record`, output },
      ]),
    ),
    ...(named !== undefined && { stepSources: new Set(named) }),
  };
}
