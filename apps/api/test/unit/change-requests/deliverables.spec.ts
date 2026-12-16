// Git-derived done-ness — layout, formats and the deliverable roster.
import { describe, expect, it } from 'vitest';

import {
  activitySeedRows,
  activityTypeDefinition,
} from '../../../src/change-requests/core/activities/activity-types.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  activityStepId,
  assertDeliverableRoster,
  crBranch,
  crDocsDirRel,
  evaluateDeliverable,
  getDeliverableSpec,
  listDeliverableActivityTypes,
  MARKER_FAILED,
  parseMarker,
  parseStepPath,
  parseVerdict,
  phaseStepId,
  RESULT_JSON,
  RESULT_MD,
  renderMarker,
  renderReport,
  renderVerdict,
  type StepFolder,
  stepFileRel,
  stepKey,
  verdictSpec,
} from '../../../src/change-requests/core/deliverables/index.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/index.js';
import type { Activity } from '../../../src/shared/core/domain/types.js';

function folder(entries: Record<string, string>): StepFolder {
  const files = new Map(Object.entries(entries));
  return {
    get: (f) => files.get(f) ?? null,
    list: () => [...files.keys()],
  };
}

const activityRow = (activityType: string, structuredContract: string | null): Activity => ({
  activityType,
  displayName: activityType,
  description: null,
  mode: 'agent',
  role: 'x',
  outputShape: 'document',
  contextRequirements: {},
  structuredContract,
  promptTemplatePath: null,
  sortOrder: 0,
  isActive: true,
  createdAt: new Date(),
});

describe('layout', () => {
  it('composes the one branch and the CR docs dir', () => {
    expect(crBranch(7, 'add-x')).toBe('feature/cr-7-add-x');
    expect(crDocsDirRel(7, 'add-x')).toBe('_rogo/change-requests/CR-7-add-x');
    expect(stepFileRel(7, 'add-x', stepKey('s1', 2), RESULT_MD)).toBe(
      '_rogo/change-requests/CR-7-add-x/steps/s1/cycle-2/result.md',
    );
  });

  it('keys a phase step by the phase it ran in, so two phases never share a folder', () => {
    const p1 = activityStepId(phaseStepId(1, 'default-phase-2'), 'code_review_l3');
    const p2 = activityStepId(phaseStepId(2, 'default-phase-2'), 'code_review_l3');
    expect(p1).toBe('phase-1--default-phase-2--code_review_l3');
    expect(p2).toBe('phase-2--default-phase-2--code_review_l3');
    expect(p1).not.toBe(p2);
    // Still a single path segment: the step path parser reads it back whole.
    expect(parseStepPath(stepFileRel(8, 'pay', stepKey(p2, 1), RESULT_MD))?.stepId).toBe(p2);
  });

  it('parses a step path back into its parts', () => {
    const p = parseStepPath('_rogo/change-requests/CR-12-fix-y/steps/step-9/cycle-3/docs/a.md');
    expect(p).toEqual({
      crNumber: 12,
      crSlug: 'fix-y',
      stepId: 'step-9',
      cycle: 3,
      stepKey: 'step-9/cycle-3',
      file: 'docs/a.md',
    });
  });

  it('rejects paths outside a step folder', () => {
    expect(parseStepPath('_rogo/change-requests/CR-1-x/requirements.md')).toBeNull();
    expect(parseStepPath('_rogo/abc/verdict.md')).toBeNull();
    expect(parseStepPath('src/index.ts')).toBeNull();
  });
});

describe('verdict format', () => {
  it('round-trips', () => {
    expect(parseVerdict(renderVerdict({ outcome: 'rejected', comments: 'fix a\nfix b' }))).toEqual({
      outcome: 'rejected',
      comments: 'fix a\nfix b',
    });
    expect(parseVerdict(renderVerdict({ outcome: 'completed' }))).toEqual({ outcome: 'completed' });
  });

  it('is case-insensitive and null without a VERDICT line', () => {
    expect(parseVerdict('verdict:   Approved')).toEqual({ outcome: 'approved' });
    expect(parseVerdict('just prose')).toBeNull();
  });
});

describe('marker format', () => {
  it('round-trips', () => {
    const m = {
      status: 'timed-out' as const,
      at: '2026-08-25T00:00:00.000Z',
      by: 'workflow',
      reason: 'no answer',
    };
    expect(parseMarker(renderMarker(m))).toEqual(m);
    expect(parseMarker('nothing')).toBeNull();
  });
});

describe('deliverable specs', () => {
  it('verdict spec: absent → invalid → valid', () => {
    // Every review in the roster is a structured contract now, so the review
    // outcome set is exercised against the spec kind directly — it is still
    // what a step delivered from an editor is validated against.
    const spec = verdictSpec(['approved', 'rejected', 'abandoned']);
    expect(evaluateDeliverable(spec, folder({}))).toEqual({ state: 'absent' });
    const invalid = evaluateDeliverable(spec, folder({ [RESULT_MD]: 'no verdict here' }));
    expect(invalid.state).toBe('invalid');
    // a reviewer cannot say `completed`
    const wrong = evaluateDeliverable(spec, folder({ [RESULT_MD]: 'VERDICT: completed' }));
    expect(wrong.state).toBe('invalid');
    // rejected needs the changes listed
    const bare = evaluateDeliverable(spec, folder({ [RESULT_MD]: 'VERDICT: rejected' }));
    expect(bare.state).toBe('invalid');
    const valid = evaluateDeliverable(
      spec,
      folder({ [RESULT_MD]: 'VERDICT: approved\n\nShip it.', 'notes.md': 'x' }),
    );
    expect(valid).toMatchObject({
      state: 'valid',
      result: { outcome: 'approved', comments: 'Ship it.', payload: null },
      files: [RESULT_MD, 'notes.md'],
    });
  });

  it('a marker ends the step even when a result is present', () => {
    const spec = getDeliverableSpec('developer');
    const r = evaluateDeliverable(
      spec,
      folder({
        [RESULT_MD]: 'VERDICT: completed',
        [MARKER_FAILED]: renderMarker({ status: 'failed', at: 't', by: 'system', reason: 'boom' }),
      }),
    );
    expect(r).toMatchObject({ state: 'ended', file: MARKER_FAILED, marker: { status: 'failed' } });
  });

  it('report spec maps passed/failed to approved/rejected', () => {
    const spec = getDeliverableSpec('remote_ci');
    expect(
      evaluateDeliverable(spec, folder({ [RESULT_MD]: renderReport(true, 'all green') })),
    ).toMatchObject({
      state: 'valid',
      result: { outcome: 'approved', comments: 'all green' },
    });
    expect(
      evaluateDeliverable(spec, folder({ [RESULT_MD]: renderReport(false, '') })),
    ).toMatchObject({
      state: 'valid',
      result: { outcome: 'rejected', comments: null },
    });
  });

  it('structured spec validates result.json with the contract schema', () => {
    resetStructuredContracts();
    registerActivityContracts();
    const spec = getDeliverableSpec('design_triage');
    expect(spec.resultFile).toBe(RESULT_JSON);
    expect(evaluateDeliverable(spec, folder({ [RESULT_JSON]: '{not json' })).state).toBe('invalid');
    expect(evaluateDeliverable(spec, folder({ [RESULT_JSON]: '{"nope":1}' })).state).toBe(
      'invalid',
    );
    resetStructuredContracts();
  });
});

describe('roster', () => {
  // The seeded set comes from the code registry now (doc-catalog Phase 2) —
  // `seed.ts` writes `activitySeedRows()`, so the roster checks against that
  // instead of regexing the seed source.
  const seeded = activitySeedRows().map((row) => row.activityType);

  // The old review flow's answer run and refuter are dead types with no spec (their contracts are
  // gone, and no step runs them); every other seeded type has one — the retired design lenses
  // included, whose past records the gate ledger reads through it.
  const SPECLESS = ['answer_review_questions', 'refutation'];

  it('covers every seeded activity but the old review flow’s spec-less dead ones, and nothing else', () => {
    expect(seeded.length).toBeGreaterThan(20);
    expect(listDeliverableActivityTypes()).toEqual(
      [...new Set(seeded)]
        .filter((type) => !SPECLESS.includes(type))
        .toSorted((a, b) => a.localeCompare(b)),
    );
    for (const type of SPECLESS) expect(activityTypeDefinition(type)?.live, type).toBe(false);
  });

  it('refuses a catalog with an activity lacking a spec or with a contract mismatch', () => {
    const row = activityRow;
    expect(() => {
      assertDeliverableRoster([row('phase_planner', null)]);
    }).not.toThrow();
    expect(() => {
      assertDeliverableRoster([row('cr_reviewer', 'cr_review@1')]);
    }).not.toThrow();
    expect(() => {
      assertDeliverableRoster([row('mystery_step', null)]);
    }).toThrow(/no DeliverableSpec/);
    expect(() => {
      assertDeliverableRoster([row('design_triage', null)]);
    }).toThrow(/≠ catalog/);
    expect(() => {
      assertDeliverableRoster([row('design_triage', 'design_triage@1')]);
    }).not.toThrow();
  });

  it('holds no dead type to a spec: its row boots without one', () => {
    const row = activityRow;
    expect(() => {
      assertDeliverableRoster([row('refutation', null), row('answer_review_questions', null)]);
    }).not.toThrow();
    expect(() => {
      assertDeliverableRoster([row('refutation', 'refutation@1')]);
    }).not.toThrow();
  });
});
