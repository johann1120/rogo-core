// Phase 2 assessment contract (intake-stage detailed design): the upgraded
// submit schema's refinements (nfrCategory / duplicateOf / childRequests),
// the draft's old-shape compat discard (`submitted` is `.catch(undefined)`),
// and the R-id high-water mark on AssessmentSessionState.

import type { SubmitAssessmentInput } from '@rogo/api-schemas';
import {
  assessmentDraftSchema,
  assessmentRequirementSchema,
  assessmentVerdictSchema,
  submitAssessmentSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  AssessmentSessionState,
  ridNumber,
} from '../../../src/change-requests/core/intake/assessment/state.js';

function submitPayload(overrides?: Partial<SubmitAssessmentInput>): SubmitAssessmentInput {
  return {
    request: { restated: ['Update the README to mention the CLI.'], kind: 'change' },
    verdict: { outcome: 'proceed', reason: ['small, well-understood change'] },
    requirements: [
      {
        id: 'R1',
        type: 'functional',
        title: 'README mentions the CLI',
        statement: ['The root README mentions the rogo CLI.'],
        acceptanceCriteria: [
          { id: 'R1-AC1', criterion: 'README.md contains a CLI section', shape: 'invariant' },
        ],
      },
    ],
    smells: [],
    decisions: [],
    scope: { in: ['README.md'], out: [] },
    areas: [{ area: 'unmapped', role: 'primary', reason: 'fixture repo declares no map' }],
    constraints: [],
    openQuestions: [],
    ...overrides,
  };
}

describe('assessmentRequirementSchema — nfrCategory refinement', () => {
  const base = {
    id: 'R1',
    title: 'Endpoint latency budget',
    statement: ['The endpoint answers within budget.'],
    acceptanceCriteria: [
      { id: 'R1-AC1', criterion: 'p95 latency stays under 200ms', shape: 'invariant' as const },
    ],
  };

  it('requires nfrCategory when type is nonfunctional', () => {
    const missing = assessmentRequirementSchema.safeParse({ ...base, type: 'nonfunctional' });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(missing.error.issues[0]?.path).toEqual(['nfrCategory']);
    }
    const withCategory = assessmentRequirementSchema.safeParse({
      ...base,
      type: 'nonfunctional',
      nfrCategory: 'performance',
    });
    expect(withCategory.success).toBe(true);
  });

  it('rejects nfrCategory on functional and constraint requirements', () => {
    for (const type of ['functional', 'constraint'] as const) {
      const stray = assessmentRequirementSchema.safeParse({
        ...base,
        type,
        nfrCategory: 'security',
      });
      expect(stray.success).toBe(false);
      const clean = assessmentRequirementSchema.safeParse({ ...base, type });
      expect(clean.success).toBe(true);
    }
  });
});

describe('assessmentVerdictSchema — duplicateOf / childRequests refinements', () => {
  it('duplicateOf is required exactly when outcome is duplicate_of', () => {
    expect(
      assessmentVerdictSchema.safeParse({ outcome: 'duplicate_of', reason: ['same ask as CR-42'] })
        .success,
    ).toBe(false);
    expect(
      assessmentVerdictSchema.safeParse({
        outcome: 'duplicate_of',
        reason: ['same ask as CR-42'],
        duplicateOf: 'CR-42',
      }).success,
    ).toBe(true);
    // ...and forbidden on any other outcome.
    expect(
      assessmentVerdictSchema.safeParse({
        outcome: 'proceed',
        reason: ['fine'],
        duplicateOf: 'CR-42',
      }).success,
    ).toBe(false);
  });

  it('non-empty childRequests is required exactly when outcome is split', () => {
    expect(
      assessmentVerdictSchema.safeParse({ outcome: 'split', reason: ['two unrelated asks'] })
        .success,
    ).toBe(false);
    expect(
      assessmentVerdictSchema.safeParse({
        outcome: 'split',
        reason: ['two unrelated asks'],
        childRequests: [],
      }).success,
    ).toBe(false);
    expect(
      assessmentVerdictSchema.safeParse({
        outcome: 'split',
        reason: ['two unrelated asks'],
        childRequests: ['Fix the login redirect.', 'Add the CSV export.'],
      }).success,
    ).toBe(true);
    // ...and forbidden on any other outcome.
    expect(
      assessmentVerdictSchema.safeParse({
        outcome: 'defer',
        reason: ['later'],
        childRequests: ['orphan child'],
      }).success,
    ).toBe(false);
  });
});

describe('assessmentDraftSchema — old-shape compat (`submitted` .catch(undefined))', () => {
  const OLD_DRAFT = {
    shape: 'assessment_draft',
    decisions: [
      {
        id: 'd1',
        decision: 'README target',
        chosen: 'root README.md',
        reason: 'owner said so',
        source: 'owner',
        questionId: 'q1',
      },
    ],
    askedQuestions: [
      { id: 'q1', question: 'Which README?', answered: true },
      { id: 'q2', question: 'Keep the badge?', answered: false },
    ],
    // Pre-Phase-2 shape: no request.kind, string acceptance criteria,
    // free-prose smells without codes.
    submitted: {
      request: { restated: 'Update the README.' },
      verdict: { outcome: 'proceed', reason: ['small'] },
      requirements: [
        {
          id: 'R1',
          title: 'README mentions the CLI',
          statement: ['The root README mentions the CLI.'],
          acceptanceCriteria: ['README.md contains a CLI section'],
        },
      ],
      smells: [{ smell: 'ambiguous target', where: 'the request says "the readme"' }],
      decisions: [],
      scope: { in: ['README.md'], out: [] },
      areas: [{ area: 'unmapped', role: 'primary', reason: 'no map' }],
      constraints: [],
      openQuestions: [],
    },
  };

  it('discards the old submitted payload while decisions and askedQuestions survive', () => {
    const parsed = assessmentDraftSchema.safeParse(OLD_DRAFT);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data.submitted).toBeUndefined();
    expect(parsed.data.decisions).toHaveLength(1);
    expect(parsed.data.decisions[0]?.id).toBe('d1');
    expect(parsed.data.askedQuestions).toHaveLength(2);
  });

  it('hydrate keeps the decisions and reports ridHighWater 0 after the discard', () => {
    const state = new AssessmentSessionState();
    state.hydrate(OLD_DRAFT);
    expect(state.hasDecision('d1')).toBe(true);
    expect(state.askedQuestions()).toHaveLength(2);
    expect(state.priorSubmission()).toBeUndefined();
    expect(state.ridHighWater()).toBe(0);
  });
});

describe('AssessmentSessionState — R-id high-water mark', () => {
  it('recordSubmission advances the mark from canonical R-ids and ignores non-canonical ids', () => {
    const state = new AssessmentSessionState();
    state.recordSubmission(
      submitPayload({
        requirements: [
          {
            id: 'R2',
            type: 'functional',
            title: 'Requirement A',
            statement: ['A.'],
            acceptanceCriteria: [{ id: 'R2-AC1', criterion: 'a', shape: 'invariant' }],
          },
          {
            id: 'R7',
            type: 'functional',
            title: 'Requirement B',
            statement: ['B.'],
            acceptanceCriteria: [{ id: 'R7-AC1', criterion: 'b', shape: 'example' }],
          },
          {
            // Non-canonical — never advances the mark (the gate rejects it).
            id: 'REQ-99',
            type: 'functional',
            title: 'Requirement C',
            statement: ['C.'],
            acceptanceCriteria: [{ id: 'REQ-99-AC1', criterion: 'c', shape: 'invariant' }],
          },
        ],
      }),
    );
    expect(state.ridHighWater()).toBe(7);
    expect(ridNumber('REQ-99')).toBeUndefined();

    // The mark never regresses: a later submit with only lower ids keeps 7.
    state.recordSubmission(submitPayload());
    expect(state.ridHighWater()).toBe(7);
  });

  it('draftPatch carries the mark and hydrate restores it with priorSubmission', () => {
    const state = new AssessmentSessionState();
    const payload = submitPayload({
      requirements: [
        {
          id: 'R3',
          type: 'functional',
          title: 'Requirement A',
          statement: ['A.'],
          acceptanceCriteria: [{ id: 'R3-AC1', criterion: 'a', shape: 'invariant' }],
        },
      ],
    });
    state.recordSubmission(payload);
    const patch = state.draftPatch();
    expect(patch.ridHighWater).toBe(3);

    const restored = new AssessmentSessionState();
    restored.hydrate({ ...patch, submitted: payload });
    expect(restored.ridHighWater()).toBe(3);
    expect(restored.priorSubmission()).toEqual(payload);
  });
});

describe('submitAssessmentSchema — request.kind', () => {
  it('rejects a payload without request.kind and accepts every kind', () => {
    const rest: Partial<ReturnType<typeof submitPayload>['request']> = {
      ...submitPayload().request,
    };
    delete rest.kind;
    expect(submitAssessmentSchema.safeParse({ ...submitPayload(), request: rest }).success).toBe(
      false,
    );
    for (const kind of ['bug', 'feature', 'change', 'chore'] as const) {
      expect(
        submitAssessmentSchema.safeParse(submitPayload({ request: { restated: ['x'], kind } }))
          .success,
      ).toBe(true);
    }
  });
});
