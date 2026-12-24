// What a redo replaces (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a "the
// preview"): each section for a redo of the design, the plan, the implementation and a phase
// step; the token moving with a record, a ticket, the head and main; a change request whose
// records predate `head_at_start` saying its branch is not reset; and a redo from the first step
// saying it starts over on the target branch's head (_plans/conversation-windows-and-detail-level.md
// 6.4).

import { describe, expect, it } from 'vitest';

import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { PhaseRow } from '../../../src/change-requests/core/domain/workflow.js';
import {
  composeRedoPreview,
  type FinishedSessionCost,
  type PreviewFacts,
  previewTokenOf,
} from '../../../src/change-requests/core/pipeline/redo/preview.js';
import {
  crTarget,
  phaseTarget,
  stepLabel,
} from '../../../src/change-requests/core/pipeline/redo/target.js';
import { type CostedSession, sessionCostOf } from '../../../src/models/core/domain/session-cost.js';
import { usageSummaryOf } from '../../../src/models/core/domain/usage-summary.js';
import { KEYS, record, recordedDefinition } from '../../_helpers/redo.js';

// A finished record's footer session (tokens-and-cost-everywhere 5.2): its cost and the usage the
// snapshot builds beside it — a key session unless `plan`, 1000 in (400 cached) and 100 out.
function finished(usd: number | null, plan = false): FinishedSessionCost {
  const session: CostedSession = {
    authMode: plan ? 'subscription' : 'api_key',
    hasSubscriptionLink: false,
    provider: null,
    model: null,
    apiCostUsd: usd,
    tokensInput: 1000,
    tokensOutput: 100,
    tokensCachedInput: 400,
  };
  return { apiCostUsd: usd, usage: usageSummaryOf([sessionCostOf(session, [])], false) };
}

const costsOf = (entries: readonly [string, number | null][]): Map<string, FinishedSessionCost> =>
  new Map(entries.map(([id, usd]) => [id, finished(usd)]));

const DEF = recordedDefinition();

const TESTS_KEY = 'default-cr-6--test_determination/cycle-1';
const PLAN_KEY = 'default-cr-7--release_planner/cycle-1';
const PLAN_REVIEW_KEY = 'default-cr-8--plan_review_l1/cycle-1';

const PHASE_1: PhaseRow = {
  id: 'phase-1',
  changeRequestId: 'cr-1',
  phaseNumber: 1,
  phaseName: 'server',
  status: 'completed',
  description: null,
  commitSha: 'c-phase-1',
};
const PHASE_2: PhaseRow = {
  ...PHASE_1,
  id: 'phase-2',
  phaseNumber: 2,
  phaseName: 'web',
  status: 'in_progress',
  commitSha: null,
};

// A change request past plan review, in its second phase.
function records(): ActivityRecordRow[] {
  return [
    record('r-triage', KEYS.triage, 1, { headAtStart: 'h-0' }),
    record('r-design', KEYS.design, 2, { headAtStart: 'h-1' }),
    record('r-review', KEYS.designReview(1), 3, {
      headAtStart: 'h-2',
      outputData: { decision: 'approved' },
    }),
    record('r-detail', KEYS.detailedDesign, 4, { headAtStart: 'h-3' }),
    record('r-tests', TESTS_KEY, 4.5, { headAtStart: 'h-3' }),
    record('r-plan', PLAN_KEY, 5, { headAtStart: 'h-4' }),
    record('r-plan-review', PLAN_REVIEW_KEY, 6, {
      headAtStart: 'h-5',
      outputData: { decision: 'approved' },
    }),
    record('r-p1-plan', KEYS.phase(1, 0, 'phase_planner'), 7, {
      headAtStart: 'h-6',
      phaseId: 'phase-1',
    }),
    record('r-p1-dev', KEYS.phase(1, 1, 'developer'), 8, {
      headAtStart: 'h-7',
      phaseId: 'phase-1',
    }),
    record('r-p1-review', KEYS.phase(1, 2, 'code_review_l1'), 9, {
      headAtStart: 'h-8',
      phaseId: 'phase-1',
      outputData: { decision: 'approved' },
    }),
    record('r-p2-plan', KEYS.phase(2, 0, 'phase_planner'), 10, {
      headAtStart: 'h-9',
      phaseId: 'phase-2',
    }),
    record('r-p2-dev', KEYS.phase(2, 1, 'developer'), 11, {
      headAtStart: 'h-10',
      phaseId: 'phase-2',
      status: 'waiting',
    }),
  ];
}

function facts(over: Partial<PreviewFacts> = {}): PreviewFacts {
  return {
    definition: DEF,
    target: crTarget(DEF, 2),
    records: records(),
    requests: [],
    documents: [
      { path: 'cr/design/design.md', activityRecordId: 'r-design', createdAt: new Date(2) },
      { path: 'cr/plan.yaml', activityRecordId: 'r-plan', createdAt: new Date(5) },
      { path: 'cr/assessment/intake.md', activityRecordId: 'r-intake', createdAt: new Date(0) },
      { path: 'cr/requirements.md', activityRecordId: null, createdAt: new Date(0) },
    ],
    tickets: [
      {
        id: 't-1',
        activityType: 'developer',
        kind: 'user_session',
        stepKey: KEYS.phase(2, 1, 'developer'),
      },
    ],
    phases: [
      { row: PHASE_1, files: ['src/server.ts'] },
      { row: PHASE_2, files: [] },
    ],
    sessionCosts: costsOf([
      ['r-design', 1.5],
      ['r-review', 0.25],
      ['r-plan', 0.5],
    ]),
    branch: {
      head: 'h-now',
      resetTo: 'h-1',
      dropped: {
        count: 2,
        commits: [
          { sha: 'c-2', subject: 'rogo: plan' },
          { sha: 'c-1', subject: 'rogo: design' },
        ],
      },
      base: { branch: 'main', sha: 'm-1', ahead: 3, clean: true, conflicts: [] },
    },
    ...over,
  };
}

describe('the redo preview', () => {
  it('a redo of the design: every step from it runs again, its documents, verdicts, tickets and phases go', () => {
    const preview = composeRedoPreview(facts());
    expect(preview.target).toEqual({
      scope: 'cr',
      stepIndex: 2,
      phaseId: null,
      label: 'Solution Architect',
    });
    // mvp-rework 07 (design split): the detailed design and its review run again too.
    expect(preview.runsAgain.map((s) => s.label)).toEqual([
      'Solution Architect',
      'Design review',
      'Detailed Design',
      'Detailed design review',
      'Test Determination',
      // 08: no planning triage on today's table.
      'Planner',
      'Plan review',
      'The implementation',
      'Final check (merge gate)',
      'Preview Deploy',
      'Integration Review',
      'CR Closer',
    ]);
    expect(preview.runsAgain.find((s) => s.label === 'The implementation')?.phases).toEqual([
      'Phase 1: server',
      'Phase 2: web',
    ]);
    expect(preview.documents).toEqual([
      {
        path: 'cr/design/design.md',
        step: 'Solution Architect',
        writtenAt: new Date(2).toISOString(),
      },
      { path: 'cr/plan.yaml', step: 'Planner', writtenAt: new Date(5).toISOString() },
    ]);
    expect(preview.verdicts).toEqual([
      { step: 'Design review', activityType: 'design_review_l1', verdict: 'approved' },
      { step: 'Plan review', activityType: 'plan_review_l1', verdict: 'approved' },
      { step: 'Phase 1: Code review', activityType: 'code_review_l1', verdict: 'approved' },
    ]);
    expect(preview.tickets).toEqual([
      { id: 't-1', step: 'Phase 2: Developer', activityType: 'developer', kind: 'user_session' },
    ]);
    expect(preview.phases.map((p) => [p.phaseNumber, p.commitSha, p.files])).toEqual([
      [1, 'c-phase-1', ['src/server.ts']],
      [2, null, []],
    ]);
    expect(preview.branch).toMatchObject({
      head: 'h-now',
      resetTo: 'h-1',
      notReset: null,
      dropped: { count: 2 },
      base: { branch: 'main', ahead: 3, clean: true },
    });
    expect(preview.spentUsd).toBe(2.25);
    // The tokens and split behind it, over the same three finished sessions.
    expect(preview.usage).toEqual({
      chargedUsd: 2.25,
      estimatedUsd: 0,
      records: 3,
      unpricedRecords: 0,
      lowerBound: null,
      running: false,
      tokens: { in: 3000, cached: 1200, out: 300 },
      unknownCachedSessions: 0,
    });
    expect(preview.previewToken).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the spend on a plan reads estimated in its usage; an unpriced one is its lower bound', () => {
    const onPlan = composeRedoPreview(
      facts({
        sessionCosts: new Map([
          ['r-design', finished(1.5, true)],
          ['r-review', finished(null)],
        ]),
      }),
    );
    expect(onPlan.spentUsd).toBeNull();
    expect(onPlan.usage).toMatchObject({
      chargedUsd: 0,
      estimatedUsd: 1.5,
      records: 2,
      unpricedRecords: 1,
      lowerBound: { usd: 0, estimatedUsd: 0 },
    });
  });

  it('a redo of the plan keeps the design’s document and verdict', () => {
    const preview = composeRedoPreview(facts({ target: crTarget(DEF, 7) }));
    expect(preview.runsAgain[0]?.label).toBe('Planner');
    expect(preview.documents.map((d) => d.path)).toEqual(['cr/plan.yaml']);
    expect(preview.verdicts.map((v) => v.activityType)).toEqual([
      'plan_review_l1',
      'code_review_l1',
    ]);
    expect(preview.phases).toHaveLength(2);
    expect(preview.spentUsd).toBe(0.5);
  });

  it('a redo of the implementation: every phase, the phases superseded, nothing before the build', () => {
    const preview = composeRedoPreview(facts({ target: crTarget(DEF, 9) }));
    expect(preview.target.scope).toBe('implementation');
    expect(preview.runsAgain[0]).toEqual({
      label: 'The implementation',
      phases: ['Phase 1: server', 'Phase 2: web'],
    });
    expect(preview.documents).toEqual([]);
    expect(preview.verdicts.map((v) => v.step)).toEqual(['Phase 1: Code review']);
    expect(preview.phases).toHaveLength(2);
  });

  it('a redo of a phase step: that phase’s steps from it, every later phase and the CR steps after them, no phase superseded', () => {
    const preview = composeRedoPreview(
      facts({ target: phaseTarget(DEF, 1, { id: 'phase-2', phaseNumber: 2 }) }),
    );
    expect(preview.target).toMatchObject({ scope: 'phase', phaseId: 'phase-2' });
    expect(preview.runsAgain.map((s) => s.label)).toEqual([
      'Phase 2: Developer',
      'Phase 2: Code review',
      'Phase 2: Remote CI',
      'Phase 2: Phase Committer',
      'Phase 2: Phase Closer',
      ...DEF.cr.steps.filter((row) => row.stepIndex > 9).map((row) => stepLabel(row)),
    ]);
    const earlier = composeRedoPreview(
      facts({ target: phaseTarget(DEF, 4, { id: 'phase-1', phaseNumber: 1 }) }),
    );
    expect(earlier.runsAgain.map((s) => s.label).slice(0, 4)).toEqual([
      'Phase 1: Phase Committer',
      'Phase 1: Phase Closer',
      'Phase 2: Phase Planner',
      'Phase 2: Developer',
    ]);
    expect(preview.phases).toEqual([]);
    expect(preview.verdicts).toEqual([]);
  });

  it('an attempt filed without an input step key is replaced under the step its placement names', () => {
    const seat = record('r-seat', '', 0, { inputData: {} });
    const doc = { path: 'cr/design/seat.md', activityRecordId: 'r-seat', createdAt: new Date(0) };
    const base = facts({ target: crTarget(DEF, 2) });
    const listed = {
      ...base,
      records: [...base.records, seat],
      documents: [...base.documents, doc],
    };
    expect(composeRedoPreview(listed).documents.map((d) => d.path)).not.toContain(doc.path);
    const placed = composeRedoPreview({
      ...listed,
      placedKeys: new Map([['r-seat', 'default-cr-2--']]),
    });
    expect(placed.documents.find((d) => d.path === doc.path)).toMatchObject({
      step: 'Solution Architect',
    });
  });

  it('an unpriced session makes the whole spend unpriced; a running one does not count', () => {
    const costs = costsOf([
      ['r-design', 1],
      ['r-review', null],
    ]);
    expect(composeRedoPreview(facts({ sessionCosts: costs })).spentUsd).toBeNull();
    expect(composeRedoPreview(facts({ sessionCosts: new Map() })).spentUsd).toBe(0);
  });

  it('a paneled review: the consolidator’s verdict only; the members’ runs and documents go too', () => {
    // The design review ran as a panel (_plans/review-panels.md 5.1): two members under
    // `…--design_review_l1~m<k>/cycle-1`, then the consolidator under the step's own key.
    const memberKey = (key: string) => KEYS.designReview(1).replace('/', `~${key}/`);
    const memberOf = (id: string, key: string, minutes: number, decision: string) =>
      record(id, memberKey(key), minutes, {
        activityType: 'design_review_l1',
        inputData: {
          activityType: 'design_review_l1',
          stepKey: memberKey(key),
          panel: { role: 'member', key },
        },
        outputData: { decision },
      });
    const paneled = [
      ...records().filter((r) => r.id !== 'r-review'),
      memberOf('r-review-m1', 'm1', 2.1, 'rejected'),
      memberOf('r-review-m2', 'm2', 2.2, 'approved'),
      record('r-review', KEYS.designReview(1), 3, {
        headAtStart: 'h-2',
        inputData: {
          activityType: 'design_review_l1',
          stepKey: KEYS.designReview(1),
          panel: {
            role: 'consolidator',
            keys: ['m1', 'm2'],
            memberRecordIds: ['r-review-m1', 'r-review-m2'],
            assignmentId: 'aa-1',
            level: 1,
          },
        },
        outputData: { decision: 'approved' },
      }),
    ];
    const preview = composeRedoPreview(
      facts({
        records: paneled,
        documents: [
          ...facts().documents,
          {
            path: `cr/steps/${memberKey('m1').replace('/cycle-1', '')}/review.md`,
            activityRecordId: 'r-review-m1',
            createdAt: new Date(3),
          },
        ],
        sessionCosts: costsOf([
          ['r-design', 1.5],
          ['r-review-m1', 0.1],
          ['r-review-m2', 0.15],
          ['r-review', 0.25],
          ['r-plan', 0.5],
        ]),
      }),
    );
    expect(preview.verdicts).toEqual([
      { step: 'Design review', activityType: 'design_review_l1', verdict: 'approved' },
      { step: 'Plan review', activityType: 'plan_review_l1', verdict: 'approved' },
      { step: 'Phase 1: Code review', activityType: 'code_review_l1', verdict: 'approved' },
    ]);
    expect(preview.documents.map((d) => [d.path, d.step])).toContainEqual([
      'cr/steps/default-cr-3--design_review_l1~m1/review.md',
      'Design review',
    ]);
    expect(preview.spentUsd).toBe(2.5);
  });

  it('records from before head_at_start: the branch is not reset, and says so', () => {
    const preview = composeRedoPreview(
      facts({ branch: { ...facts().branch, resetTo: null, dropped: { count: 0, commits: [] } } }),
    );
    expect(preview.branch).toMatchObject({ resetTo: null, notReset: 'no_head_at_start' });
    const noTree = composeRedoPreview(
      facts({ branch: { ...facts().branch, head: null, resetTo: null } }),
    );
    expect(noTree.branch.notReset).toBe('no_worktree');
  });

  it('a redo from the first step starts over on the target branch’s head; no other one does', () => {
    const restart = composeRedoPreview(
      facts({ target: crTarget(DEF, 1), branch: { ...facts().branch, resetTo: 'm-1' } }),
    );
    expect(restart.target.label).toBe('Design Triage');
    expect(restart.branch).toMatchObject({ startsOver: true, resetTo: 'm-1', notReset: null });
    expect(restart.runsAgain[0]?.label).toBe('Design Triage');
    expect(composeRedoPreview(facts()).branch.startsOver).toBe(false);
    expect(composeRedoPreview(facts({ target: crTarget(DEF, 9) })).branch.startsOver).toBe(false);
    const phaseStep = phaseTarget(DEF, 0, { id: 'phase-1', phaseNumber: 1 });
    expect(composeRedoPreview(facts({ target: phaseStep })).branch.startsOver).toBe(false);
  });

  it('starting over with no target branch on origin: not reset, and says why', () => {
    const preview = composeRedoPreview(
      facts({
        target: crTarget(DEF, 1),
        branch: {
          ...facts().branch,
          resetTo: null,
          base: { branch: 'main', sha: null, ahead: 0, clean: null, conflicts: [] },
        },
      }),
    );
    expect(preview.branch).toMatchObject({ startsOver: true, resetTo: null, notReset: 'no_base' });
    const noIntake = composeRedoPreview(
      facts({ target: crTarget(DEF, 1), branch: { ...facts().branch, resetTo: null } }),
    );
    expect(noIntake.branch.notReset).toBe('no_head_at_start');
  });
});

describe('the preview token', () => {
  const base = previewTokenOf(facts());

  it('is the same for the same facts, whatever their order', () => {
    expect(previewTokenOf(facts({ records: records().toReversed() }))).toBe(base);
  });

  it('moves when a record, a ticket, a phase, the head or main moves', () => {
    const moved = records().map((r) => (r.id === 'r-p2-dev' ? { ...r, status: 'success' } : r));
    expect(previewTokenOf(facts({ records: moved }))).not.toBe(base);
    expect(
      previewTokenOf(
        facts({ records: [...records(), record('r-new', KEYS.phase(2, 2, 'code_review_l1'), 12)] }),
      ),
    ).not.toBe(base);
    expect(previewTokenOf(facts({ tickets: [] }))).not.toBe(base);
    expect(
      previewTokenOf(facts({ phases: [{ row: { ...PHASE_2, commitSha: 'c-2' }, files: [] }] })),
    ).not.toBe(base);
    expect(previewTokenOf(facts({ branch: { ...facts().branch, head: 'h-other' } }))).not.toBe(
      base,
    );
    expect(
      previewTokenOf(
        facts({ branch: { ...facts().branch, base: { ...facts().branch.base, sha: 'm-2' } } }),
      ),
    ).not.toBe(base);
  });
});
