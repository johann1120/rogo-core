import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { renderReleasePlanBrief } from '../../../src/change-requests/core/activities/release-plan/brief.js';
import { releasePlanner } from '../../../src/change-requests/core/activities/release-plan/definition.js';
import {
  decisionSpecList,
  designBeyondCode,
  designFileList,
} from '../../../src/change-requests/core/activities/release-plan/design-files.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanGateReason } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import type { PriorOutputs } from '../../../src/change-requests/core/structured-contract/index.js';
import { detailedDesignPrior } from '../../_helpers/detailed-design-record.js';

beforeAll(() => {
  registerActivityContracts();
});

const CODE = 'src/billing/charge.ts';
const ADDED = 'src/billing/charge.spec.ts';
const STRENGTHENED = 'test/unit/billing/limits.spec.ts';
const REUSED = 'test/unit/billing/refund.spec.ts';

const DESIGN = detailedDesignPrior({
  files: [{ path: CODE, status: 'existing', areas: ['billing'] }],
});

function decisionOf(cases: unknown[]): Record<string, unknown> {
  return {
    shape: 'structured',
    contractId: 'test_determination@1',
    payload: { summary: ['The tests this change needs.'], cases },
  };
}

const DECISION = decisionOf([
  {
    id: 'T1',
    requirementIds: ['R1', 'R2'],
    action: 'add',
    spec: ADDED,
    title: 'refuses a charge over the limit',
    expected: 'The charge is refused.',
    failure: 'A charge over the limit would go through.',
  },
  {
    id: 'T2',
    requirementIds: ['R1'],
    action: 'strengthen',
    spec: STRENGTHENED,
    title: 'reads the limit',
    expected: 'The limit read is the configured one.',
    assertion: 'The limit equals the setting, not the default.',
  },
  {
    id: 'T3',
    requirementIds: ['R3'],
    action: 'reuse',
    spec: REUSED,
    title: 'refunds a charge',
    expected: 'The refund is recorded.',
  },
]);
const NOTHING_NEW = decisionOf([
  {
    id: 'T3',
    requirementIds: ['R1'],
    action: 'reuse',
    spec: REUSED,
    title: 'refunds a charge',
    expected: 'The refund is recorded.',
  },
]);

function context(
  prior: PriorOutputs,
  over: Partial<ReleasePlanGateContext> = {},
): ReleasePlanGateContext {
  const decisionSpecs = decisionSpecList(prior);
  return {
    requirementIds: ['R1', 'R2', 'R3'],
    detailedDesignTold: true,
    designFiles: designFileList(prior),
    beyondCodeList: designBeyondCode(prior),
    beyondCodeSource: 'detailed_design',
    riskIds: [],
    planningConditions: [],
    listing: null,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    ...(decisionSpecs !== null && { decisionSpecs }),
    ...over,
  };
}

type Phase = SubmitReleasePlanInput['phases'][number];
type PlanStep = Phase['steps'][number];

function plan(
  files: Phase['files'],
  over: Partial<Phase> = {},
  step: Partial<PlanStep> = {},
): SubmitReleasePlanInput {
  return {
    summary: ['Cap a charge.'],
    phases: [
      {
        id: 'P1',
        title: 'Cap a charge',
        delivers: ['A charge over the limit is refused.'],
        files,
        after: [],
        beyondCode: [],
        createsFunctionalAreas: [],
        satisfies: ['R1'],
        steps: [
          {
            id: 'S1',
            title: 'Cap the charge',
            does: ['Read the limit at the charge and refuse over it.'],
            files: files.map((file) => file.path),
            doneMeans: ['A charge over the limit is refused.'],
            after: [],
            ...step,
          },
        ],
        ...over,
      },
    ],
    documentConformance: [],
  };
}

const WITH_DECISION = { detailed_design: DESIGN, test_determination: DECISION };
const PLACED: Phase['files'] = [
  { path: CODE, status: 'existing' },
  { path: ADDED, status: 'new' },
  { path: STRENGTHENED, status: 'existing' },
];

describe('the planner is handed the decision', () => {
  it('by a directive of its own, shown through the brief and not as a record', () => {
    expect(releasePlanner.contextRequirements).toContainEqual({
      kind: 'prior_output',
      activity_type: 'test_determination',
      required: false,
    });
    expect(releasePlanner.priorOutputPrompt?.['test_determination']).toEqual({
      payload: [],
      hoisted: [],
    });
  });

  it('reads the files the decision adds or strengthens, each once; a reused test is no file', () => {
    expect(decisionSpecList(WITH_DECISION)).toMatchObject([
      { path: ADDED, status: 'new' },
      { path: STRENGTHENED, status: 'existing' },
    ]);
    expect(decisionSpecList({ detailed_design: DESIGN })).toBeNull();
    expect(decisionSpecList({ test_determination: NOTHING_NEW })).toEqual([]);
  });
});

describe('placing the decision’s spec files', () => {
  it('accepts a plan that places them, with no reason for a path the design does not list', () => {
    expect(releasePlanGateReason(plan(PLACED), context(WITH_DECISION))).toBeNull();
  });

  it('refuses a plan that leaves one out, whatever the design lists', () => {
    const reason = releasePlanGateReason(plan(PLACED.slice(0, 2)), context(WITH_DECISION));
    expect(reason).toBe(
      `The test decision adds or strengthens tests in ${STRENGTHENED} and no phase places it. Every spec file the decision changes lands in a phase, whether or not the detailed design lists it: add each to the files of the phase whose code it shows, with a step that names it, then re-submit.`,
    );
  });

  it('never asks for the file of a reused test', () => {
    expect(releasePlanGateReason(plan(PLACED), context(WITH_DECISION))).toBeNull();
    const reason = releasePlanGateReason(
      plan([...PLACED, { path: REUSED, status: 'existing' }]),
      context(WITH_DECISION),
    );
    expect(reason).toContain("Not on the detailed design's file list");
    expect(reason).toContain(REUSED);
  });

  it('keeps noTestReason for a phase that changes no test, where the decision adds none', () => {
    const prior = { detailed_design: DESIGN, test_determination: NOTHING_NEW };
    const code: Phase['files'] = [{ path: CODE, status: 'existing' }];
    expect(releasePlanGateReason(plan(code), context(prior))).toContain('names no test');
    expect(
      releasePlanGateReason(
        plan(code, { noTestReason: 'An existing test already shows the refusal.' }),
        context(prior),
      ),
    ).toBeNull();
  });

  it('a definition from before the step is held to the design’s list alone', () => {
    const legacy = context({ detailed_design: DESIGN });
    expect(legacy.decisionSpecs).toBeUndefined();
    expect(
      releasePlanGateReason(
        plan([{ path: CODE, status: 'existing' }], { noTestReason: 'No test changes.' }),
        legacy,
      ),
    ).toBeNull();
  });
});

describe('the manifest entry, by what the repository runs after delivery', () => {
  it('is owed where the repository runs specs after delivery', () => {
    const after = context(WITH_DECISION, { specsRunAfterDelivery: true });
    expect(releasePlanGateReason(plan(PLACED), after)).toBe(
      `This repository runs specs after the developer delivers, and no step lists ${ADDED}, ${STRENGTHENED} in its verifiedBy.specs. List each spec file the test decision adds or strengthens in the verifiedBy.specs of the step that writes it, then re-submit.`,
    );
    expect(
      releasePlanGateReason(
        plan(PLACED, {}, { verifiedBy: { specs: [ADDED, STRENGTHENED] } }),
        after,
      ),
    ).toBeNull();
  });

  it('is not owed, and is refused, where nothing runs a spec after delivery', () => {
    const sandbox = context(WITH_DECISION, { specsRunAfterDelivery: false });
    expect(releasePlanGateReason(plan(PLACED), sandbox)).toBeNull();
    expect(
      releasePlanGateReason(plan(PLACED, {}, { verifiedBy: { specs: [ADDED] } }), sandbox),
    ).toContain('no required verification script');
  });

  it('is not owed where the repository’s settings could not be read', () => {
    expect(releasePlanGateReason(plan(PLACED), context(WITH_DECISION))).toBeNull();
  });
});

describe('the planner’s brief', () => {
  const run = { activityType: 'release_planner', stepParameters: { detailedDesign: true } };
  const required = [{ name: 'browser-smoke', command: 'pnpm e2e:smoke', aliases: [] }];

  it('lists the decision’s files with their cases, and says a reused test is no file', () => {
    const brief = renderReleasePlanBrief(WITH_DECISION, run);
    expect(brief).toContain("## The test decision's spec files — every one lands in a phase");
    expect(brief).toContain(
      `- \`${ADDED}\` (new) — "refuses a charge over the limit" (add, R1, R2)`,
    );
    expect(brief).toContain(
      `- \`${STRENGTHENED}\` (existing) — "reads the limit" (strengthen, R1)`,
    );
    expect(brief).not.toContain(REUSED);
    expect(brief).not.toContain('verifiedBy.specs');
  });

  it('asks for the manifest entry only where the repository runs specs after delivery', () => {
    const brief = renderReleasePlanBrief(WITH_DECISION, { ...run, requiredVerification: required });
    expect(brief).toContain(
      'This repository runs specs after the developer delivers: also list each path in the `verifiedBy.specs` of the step that writes it.',
    );
  });

  it('says so where the decision adds nothing, and nothing where no decision was handed', () => {
    const none = renderReleasePlanBrief(
      { detailed_design: DESIGN, test_determination: NOTHING_NEW },
      run,
    );
    expect(none).toContain('The test decision adds and strengthens no test: no spec file is owed.');
    expect(renderReleasePlanBrief({ detailed_design: DESIGN }, run)).not.toContain(
      'The test decision',
    );
  });
});
