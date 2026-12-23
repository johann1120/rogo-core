import type { CrState } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { developerContract } from '../../../src/change-requests/core/activities/developer/index.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import {
  planLinksOf,
  toldDetailedDesignSkipped,
  verificationLinksOf,
} from '../../../src/change-requests/core/activities/requirement-spec-links.js';
import {
  verificationDeliveryOf,
  verificationSourcesOf,
} from '../../../src/change-requests/core/activities/requirement-specs-facts.js';
import {
  parametersAtDepth,
  skippedAtDepth,
} from '../../../src/change-requests/core/domain/step-depth.js';
import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import { upstreamOf } from '../../../src/change-requests/infrastructure/temporal/workflows/upstream.js';
import {
  definitionsBeforeTestDetermination,
  legacyRow,
} from '../../_helpers/before-test-determination.js';
import {
  detailedDesignFindingCodes,
  detailedDesignPayload,
} from '../../_helpers/detailed-design-record.js';

const LEGACY = definitionsBeforeTestDetermination();
const UNIT = 'test/unit/schedule.spec.ts';
const CASE = 'schedules the reminder';

type Step = CrState['steps'][string];
function step(status: Step['status'], recordId?: string): Step {
  return {
    status,
    ...(recordId !== undefined && {
      deliveryRecordRef: { kind: 'activity_record', id: recordId },
    }),
  } as Step;
}
const cr = (stepIndex: number): string => `cr/${legacyRow(LEGACY.cr, stepIndex).id}`;
const phase = (phaseId: string, stepIndex: number): string =>
  `phase:${phaseId}/${legacyRow(LEGACY.phase, stepIndex).id}`;

function handed(
  steps: Record<string, Step>,
  stepKey: string,
  activityType: string,
  phaseId: string | null,
) {
  return upstreamOf({
    state: { steps, position: { phaseId } as CrState['position'] },
    definitions: LEGACY,
    stepKey,
    activityType,
  });
}

function designWith(verification: unknown[]) {
  return {
    ...detailedDesignPayload({ files: [{ path: UNIT }, { path: 'src/schedule.ts' }] }),
    verification,
  } as ReturnType<typeof detailedDesignPayload>;
}

const TEST_ENTRY = {
  requirementId: 'R1',
  method: 'test',
  shape: 'example',
  strategy: 'A unit test.',
  specs: [UNIT],
  cases: [CASE],
};

function plan(verifies: string[]) {
  return {
    phases: [
      {
        id: 'P1',
        satisfies: ['R1', 'R2'],
        steps: [
          { id: 'P1.S1', files: ['src/schedule.ts'], verifies, verifiedBy: { specs: [UNIT] } },
        ],
      },
    ],
  };
}

beforeAll(() => {
  registerActivityContracts();
});

describe('the pipeline before test determination', () => {
  it('runs the detailed design at 4, its review at 5 and the planner at 6, with no step between', () => {
    expect(LEGACY.cr.map((row) => row.stepIndex)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(legacyRow(LEGACY.cr, 4).activityType).toBe('detailed_design');
    expect(legacyRow(LEGACY.cr, 6).activityType).toBe('release_planner');
    expect(LEGACY.cr.some((row) => row.activityType === 'test_determination')).toBe(false);
  });

  it('skips the detailed design and its review at minimal and tells the planner so', () => {
    expect(skippedAtDepth(legacyRow(LEGACY.cr, 4), 'minimal')).toBe(true);
    expect(skippedAtDepth(legacyRow(LEGACY.cr, 5), 'minimal')).toBe(true);
    expect(skippedAtDepth(legacyRow(LEGACY.cr, 6), 'minimal')).toBe(false);
    const planner = legacyRow(LEGACY.cr, 6);
    if (planner.kind !== 'activity') throw new Error('step 6 is the planner');
    const told = (depth: string) =>
      parametersAtDepth(planner, (index) => (index === 1 ? { depth } : null));
    expect(told('minimal')).toEqual({ detailedDesign: 'skipped' });
    expect(told('full')).toEqual({ detailedDesign: true });
    expect(toldDetailedDesignSkipped(told('minimal'))).toBe(true);
  });

  it('runs the repository checks at the code review and the merge gate', () => {
    const codeReview = legacyRow(LEGACY.phase, 2);
    const mergeGate = legacyRow(LEGACY.cr, 9);
    if (codeReview.kind !== 'gate_cycle' || mergeGate.kind !== 'gate_cycle')
      throw new Error('gates expected');
    expect(mergeGate.config.validatorActivityTypes).toEqual(['local_verification']);
    const byLevel = Object.values(codeReview.config.validatorsByLevel ?? {});
    expect(byLevel).toHaveLength(3);
    for (const validators of byLevel) expect(validators).toContain('local_verification');
  });
});

describe('the detailed design owns the test list', () => {
  it('is refused a test entry with no spec, no case or a spec outside its files', () => {
    expect(detailedDesignFindingCodes(designWith([TEST_ENTRY]))).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/^test_/)]),
    );
    expect(detailedDesignFindingCodes(designWith([{ ...TEST_ENTRY, specs: [] }]))).toContain(
      'test_entry_without_spec',
    );
    expect(detailedDesignFindingCodes(designWith([{ ...TEST_ENTRY, cases: undefined }]))).toContain(
      'test_entry_without_case',
    );
    expect(
      detailedDesignFindingCodes(
        designWith([{ ...TEST_ENTRY, specs: ['test/unit/other.spec.ts'] }]),
      ),
    ).toContain('test_spec_not_in_files');
  });

  it('is not held to a list for an entry shown without a test', () => {
    const codes = detailedDesignFindingCodes(
      designWith([{ ...TEST_ENTRY, method: 'inspection', specs: [], cases: undefined }]),
    );
    expect(codes.filter((code) => code.startsWith('test_'))).toEqual([]);
  });
});

describe('the requirement links the developer is held to', () => {
  it('come from the detailed design where it ran, the plan steps otherwise', () => {
    const sources = verificationSourcesOf('developer');
    expect(
      sources.map((entry) => [entry.level.id, entry.verifying.verificationFallback === true]),
    ).toEqual([
      ['planner', true],
      ['detailed_design', false],
    ]);
    const [planner, detailed] = sources;
    if (planner === undefined || detailed === undefined) throw new Error('no sources');
    expect(verificationDeliveryOf(detailed, { payload: designWith([TEST_ENTRY]) })).toEqual({
      source: 'detailed_design',
      links: [{ requirementId: 'R1', specs: [UNIT], cases: [CASE] }],
    });
    expect(verificationDeliveryOf(planner, { payload: plan(['R1']) })).toEqual({
      source: 'planner',
      flagsUnnamed: true,
      links: [
        { requirementId: 'R1', specs: [UNIT] },
        { requirementId: 'R2', specs: [] },
      ],
    });
    expect(verificationDeliveryOf(planner, { payload: plan([]) })).toBeNull();
  });

  it('a minimal plan owes its links even when no step names one', () => {
    expect(planLinksOf(plan([]))).toEqual([]);
    expect(planLinksOf(plan([]), true)).toEqual([
      { requirementId: 'R1', specs: [] },
      { requirementId: 'R2', specs: [] },
    ]);
  });

  it('holds the last phase to the named spec and the named case', () => {
    const delivery = {
      source: 'detailed_design',
      links: verificationLinksOf(designWith([TEST_ENTRY])),
    };
    const run = (present: boolean, tests: string[]) =>
      requirementSpecsCheck.run(delivery, {
        lastPhase: true,
        pathExists: () => present,
        manifest: new Set([UNIT]),
        testDeclarations: () => ({ tests, suites: [], generated: 0 }),
      });
    expect(run(true, [CASE]).findings).toEqual([]);
    expect(run(false, [CASE]).findings).toMatchObject([{ rule: 'requirement_spec_missing' }]);
    expect(run(true, ['another test']).findings).toMatchObject([
      { rule: 'requirement_case_missing' },
    ]);
  });

  it('the completing submit holds what a requirement names', () => {
    expect((developerContract.completionChecks ?? []).map((check) => check.id)).toContain(
      'developer.named-proof',
    );
  });

  it('a change that names no test adds no finding', () => {
    const result = requirementSpecsCheck.run(
      { source: 'detailed_design', links: [] },
      { lastPhase: true, pathExists: () => true, manifest: new Set() },
    );
    expect(result.findings).toEqual([]);
    expect(result.items).toEqual([]);
  });
});

function accepted(detail: string): Record<string, Step> {
  return {
    [cr(1)]: step('success', 'triage'),
    [cr(2)]: step('success', 'design'),
    [cr(4)]: step('success', detail),
    [cr(6)]: step('success', 'plan'),
  };
}

describe('the accepted deliveries handed downstream', () => {
  it('are the revised ids, never the opening', () => {
    expect(handed(accepted('detail-revise-2'), cr(6), 'release_planner', null)).toEqual({
      upstream: [
        { level: 'architect', recordId: 'design' },
        { level: 'detailed_design', recordId: 'detail-revise-2' },
      ],
    });
    expect(handed(accepted('detail-revise-2'), phase('p1', 1), 'developer', 'p1')).toEqual({
      upstream: [
        { level: 'architect', recordId: 'design' },
        { level: 'detailed_design', recordId: 'detail-revise-2' },
        { level: 'planner', recordId: 'plan' },
      ],
    });
  });

  it('leave out a detailed design skipped at minimal', () => {
    const steps = { ...accepted('detail'), [cr(4)]: step('skipped'), [cr(5)]: step('skipped') };
    expect(handed(steps, phase('p1', 1), 'developer', 'p1')).toEqual({
      upstream: [
        { level: 'architect', recordId: 'design' },
        { level: 'planner', recordId: 'plan' },
      ],
    });
  });
});
