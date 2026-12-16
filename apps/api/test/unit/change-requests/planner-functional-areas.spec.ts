// The planner creates every new functional area (15-functional-domain-gates, 15.7): each new or
// amended functional area on the CR's list is named in exactly one phase's
// `createsFunctionalAreas`, no later than the first phase that puts code in its folder, and that
// phase carries its map files. Told only, and only on a CR the list gates. The canned plan creates
// every one in its one phase; `plan.yaml` carries what each phase creates.

import type { CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { planFileSchema } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { designFileList } from '../../../src/change-requests/core/activities/release-plan/design-files.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanGateFindings } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { submissionToPlanFile } from '../../../src/change-requests/core/activities/release-plan/renderers.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import { detailedDesignPrior } from '../../_helpers/detailed-design-record.js';

beforeAll(() => {
  registerActivityContracts();
});

const ROUNDING: CrFunctionalAreaEntry = {
  status: 'new',
  functionalAreaId: 'rounding',
  role: 'touched',
  reason: 'rounding is its own capability',
  name: 'Rounding',
  purpose: 'Rounds a sum.',
  parent: 'sample-app',
  crossCutting: false,
  dir: 'src/rounding',
};
const APP: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'sample-app',
  role: 'primary',
  reason: 'the app',
};

const PATHS = [
  'src/rounding/round.ts',
  'src/rounding/round.spec.ts',
  '_rogo/functional-area-list.yaml',
  'src/rounding/_rogo/policy.yaml',
];

function context(over: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  const prior = {
    detailed_design: detailedDesignPrior({ files: PATHS.map((path) => ({ path })) }),
  };
  return {
    requirementIds: ['R1'],
    detailedDesignTold: true,
    designFiles: designFileList(prior),
    beyondCodeList: [],
    beyondCodeSource: 'detailed_design',
    riskIds: [],
    planningConditions: [],
    listing: null,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    functionalAreaList: [APP, ROUNDING],
    areaIndex: {
      format: 'central',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    },
    ...over,
  };
}

type Phase = SubmitReleasePlanInput['phases'][number];

function phase(id: string, paths: string[], creates: string[], over: Partial<Phase> = {}): Phase {
  return {
    id,
    title: `Deliver ${id}`,
    delivers: ['The slice this phase ships.'],
    files: paths.map((path) => ({ path, status: 'new' as const })),
    splitReason: { kind: 'one_run', why: 'The work does not fit one developer run.' },
    after: [],
    beyondCode: [],
    satisfies: ['R1'],
    createsFunctionalAreas: creates,
    steps: [
      {
        id: 'S1',
        title: 'Do it',
        does: ['Write it.'],
        files: [...paths],
        doneMeans: ['It is written.'],
        after: [],
      },
    ],
    ...over,
  };
}

function plan(...phases: Phase[]): SubmitReleasePlanInput {
  return { summary: ['Round sums.'], phases, documentConformance: [] };
}

function codes(payload: SubmitReleasePlanInput, ctx = context()): string[] {
  return releasePlanGateFindings(payload, ctx)
    .map((finding) => finding.code)
    .filter((code) => code.includes('functional_area'));
}

describe('the planner’s functional area rules', () => {
  it('passes a plan whose one phase creates the new functional area with its map files', () => {
    expect(codes(plan(phase('P1', PATHS, ['rounding'])))).toEqual([]);
  });

  it('new_functional_area_not_planned: no phase creates it', () => {
    const findings = releasePlanGateFindings(plan(phase('P1', PATHS, [])), context());
    expect(findings.map((f) => f.code)).toContain('new_functional_area_not_planned');
    expect(findings.find((f) => f.code === 'new_functional_area_not_planned')?.reason).toContain(
      'No phase creates rounding',
    );
  });

  it('functional_area_planned_twice: two phases create it', () => {
    const [code, test, list, policy] = PATHS as [string, string, string, string];
    expect(
      codes(
        plan(
          phase('P1', [code, test, list, policy], ['rounding']),
          phase('P2', [test], ['rounding']),
        ),
      ),
    ).toContain('functional_area_planned_twice');
  });

  it('functional_area_created_late: code in its folder before the phase that creates it', () => {
    const [code, test, list, policy] = PATHS as [string, string, string, string];
    const late = plan(phase('P1', [code, test], []), phase('P2', [list, policy], ['rounding']));
    const findings = releasePlanGateFindings(late, context());
    expect(findings.map((f) => f.code)).toContain('functional_area_created_late');
    expect(findings.find((f) => f.code === 'functional_area_created_late')?.reason).toContain(
      'rounding: P1 before P2',
    );
  });

  it('functional_area_map_files_unlisted: the creating phase lacks its map files', () => {
    const [code, test] = PATHS as [string, string];
    const findings = releasePlanGateFindings(
      plan(phase('P1', [code, test], ['rounding'])),
      context(),
    );
    expect(findings.find((f) => f.code === 'functional_area_map_files_unlisted')?.reason).toContain(
      'rounding in P1: _rogo/functional-area-list.yaml, src/rounding/_rogo/policy.yaml',
    );
  });

  it('skips untold, and on a CR the list does not gate', () => {
    const missing = plan(phase('P1', PATHS, []));
    expect(codes(missing, context({ detailedDesignTold: false }))).toEqual([]);
    expect(codes(missing, context({ functionalAreaList: null }))).toEqual([]);
  });

  it('the canned plan creates every new and amended functional area in its one phase', () => {
    const ctx = context();
    const canned = nullReleasePlanPayload('minimal', ctx);
    expect(canned.phases[0]?.createsFunctionalAreas).toEqual(['rounding']);
    expect(codes(canned, ctx)).toEqual([]);
    expect(nullReleasePlanPayload('minimal').phases[0]?.createsFunctionalAreas).toEqual([]);
  });

  it('plan.yaml carries what a phase creates; a phase that creates nothing leaves it out', () => {
    const file = submissionToPlanFile({
      crNumber: 7,
      crSlug: 'rounding',
      crTitle: 'Rounding',
      payload: plan(phase('P1', PATHS, ['rounding']), phase('P2', ['src/x.ts'], [])),
    });
    expect(file.phases[0]?.createsFunctionalAreas).toEqual(['rounding']);
    expect(file.phases[1]).not.toHaveProperty('createsFunctionalAreas');
    expect(planFileSchema.safeParse(file).success).toBe(true);
    // A `plan.yaml` from before 15 parses.
    const old = { ...file.phases[0], createsFunctionalAreas: undefined };
    expect(planFileSchema.safeParse({ ...file, phases: [old] }).success).toBe(true);
  });
});
