// The phase rules (_plans/mvp-rework/06-phase-rules.md, built in 08's sub-step 4) through the
// planner's real gate: 06's sample plans (`test/fixtures/phase-rules/*.json`), each with the
// finding codes it must get — none for a plan that passes. The area samples carry a code map with
// one `rigor: full` folder (`src/billing/`); the revise samples a base from before the rules.
// Samples 10 and 11 are the rig's CR-3 plan, built here from its stored fixture.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompiledArea, CompiledAreaIndex, SubmitReleasePlanInput } from '@rogo/api-schemas';
import { storedReleasePlanSchema, submitReleasePlanSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import {
  releasePlanGateFindings,
  releasePlanGateReason,
} from '../../../src/change-requests/core/activities/release-plan/gate.js';
import {
  judgedPhaseIds,
  renderPhaseRuleFinding,
} from '../../../src/change-requests/core/activities/release-plan/phase-rules.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures');
const SAMPLES = path.join(FIXTURES, 'phase-rules');

interface Sample {
  name: string;
  map?: boolean;
  base?: unknown;
  plan: unknown;
  expected: string[];
}

function readJson(file: string): unknown {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- repo-constant fixture path
  return JSON.parse(readFileSync(file, 'utf8')) as unknown;
}

const samples = readdirSync(SAMPLES)
  .filter((file) => file.endsWith('.json'))
  .toSorted((a, b) => a.localeCompare(b))
  .map((file) => readJson(path.join(SAMPLES, file)) as Sample);

const BILLING: CompiledArea = {
  dir: 'src/billing',
  areas: [],
  area: 'billing',
  coversSubfolders: true,
  name: 'billing',
  purpose: '',
  features: [],
  sensitivity: 'normal',
  rigor: 'full',
  maturity: 'mature',
  contractSurface: false,
  risk: 'low',
  parent: null,
  crossCutting: false,
  depth: 0,
  sourceFile: 'src/billing/_rogo/policy.yaml',
};

function areaIndex(mapped: boolean): CompiledAreaIndex {
  return {
    format: mapped ? 'folders' : 'none',
    areas: mapped ? [BILLING] : [],
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
}

function ctx(sample: Pick<Sample, 'map' | 'base'>): ReleasePlanGateContext {
  return {
    requirementIds: ['R1'],
    detailedDesignTold: false,
    designFiles: [],
    beyondCodeList: [],
    beyondCodeSource: 'planning_triage',
    riskIds: [],
    planningConditions: [],
    listing: null,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    areaIndex: areaIndex(sample.map === true),
    ...(sample.base !== undefined && {
      revise: {
        baseRecordId: 'record-base',
        baseDigest: 'digest',
        basePayload: storedReleasePlanSchema.parse(sample.base),
        failedList: [],
      },
    }),
  };
}

function codes(plan: SubmitReleasePlanInput, context: ReleasePlanGateContext): string[] {
  return releasePlanGateFindings(plan, context).map((finding) => finding.code);
}

describe("06's sample plans through the planner's gate", () => {
  it('reads every sample', () => {
    expect(samples.map((sample) => sample.name)).toHaveLength(16);
  });

  for (const sample of samples) {
    it(`${sample.name}: ${sample.expected.length === 0 ? 'passes' : sample.expected.join(', ')}`, () => {
      const plan = submitReleasePlanSchema.parse(sample.plan);
      expect(codes(plan, ctx(sample))).toEqual(sample.expected);
    });
  }
});

// A phase's test is the shared classifier's (one-citation-reader-and-shared-helpers 7.1): sample 03's
// one code file, with one more file beside it — a test by the repository's spec patterns (an
// `*.e2e.*` script among the defaults, as the developer's `deferredSpecs` take it), a test of
// another language, or neither.
describe('which file is a phase test is the shared classifier’s (7.1)', () => {
  const sample = samples.find((one) => one.name.startsWith('03-'));
  const withFile = (extra: string): SubmitReleasePlanInput => {
    if (sample === undefined) throw new Error('sample 03 missing');
    const plan = submitReleasePlanSchema.parse(sample.plan);
    return {
      ...plan,
      phases: plan.phases.map((phase) => ({
        ...phase,
        files: [...phase.files, { path: extra, status: 'new' as const }],
        steps: phase.steps.map((step) => ({ ...step, files: [...step.files, extra] })),
      })),
    };
  };

  it.each([
    'e2e/login.e2e.ts',
    'src/a.spec.ts',
    'test/helpers/run.ts',
    'tests/test_a.py',
    'pkg/a_test.go',
  ])('%s with code in one phase: no phase_without_test', (extra) => {
    expect(codes(withFile(extra), ctx({}))).toEqual([]);
  });

  it('a file that is no test leaves the phase without one', () => {
    expect(codes(withFile('docs/a.md'), ctx({}))).toEqual(['phase_without_test']);
  });

  it("the repository's own spec patterns decide what a JS/TS test is", () => {
    const own = { ...ctx({}), specPatterns: ['**/*.check.ts'] };
    expect(codes(withFile('src/a.check.ts'), own)).toEqual([]);
    expect(codes(withFile('e2e/login.e2e.ts'), own)).toEqual(['phase_without_test']);
  });
});

// Samples 10 and 11's world (`release-plan-fuller-phases.spec.ts`, CR-3): every path there, no
// requirement universe, no listed work beyond code.
function cr3(): ReleasePlanGateContext {
  return {
    ...ctx({}),
    requirementIds: [],
    beyondCodeList: [],
  };
}

// ── samples 10 and 11: the rig's CR-3 plan ──────────────────────────────────

describe("the rig's CR-3 plan, closeout merged away", () => {
  const stored = submitReleasePlanSchema.parse(
    readJson(path.join(FIXTURES, 'release-plan/cr-3-release-plan.json')),
  );
  const merged: SubmitReleasePlanInput = {
    ...stored,
    phases: stored.phases.filter((phase) => phase.id !== 'closeout'),
  };
  // Its own world (`release-plan-fuller-phases.spec.ts`, CR-3): every path there, its own
  // requirements, its work beyond code carried as stored.
  const withoutBeyondCode = (plan: SubmitReleasePlanInput): SubmitReleasePlanInput => ({
    ...plan,
    phases: plan.phases.map((phase) => ({ ...phase, beyondCode: [] })),
  });

  it('10: a layer split with no reason, and a web phase with no test', () => {
    expect(codes(withoutBeyondCode(merged), cr3())).toEqual([
      'split_unreasoned',
      'phase_without_test',
    ]);
    const reason = releasePlanGateReason(withoutBeyondCode(merged), cr3()) ?? '';
    expect(reason).toMatch(
      /Phase web-ui changes code \(src\/invoices\/getting-paid\/RecordPaymentForm\.tsx/,
    );
  });

  it('11: both phases risk_first, server-core proving its riskiest part, web-ui with its spec', () => {
    const spec = 'src/invoices/getting-paid/RecordPaymentForm.test.tsx';
    const fixed: SubmitReleasePlanInput = {
      ...merged,
      phases: merged.phases.map((phase) =>
        phase.id === 'server-core'
          ? {
              ...phase,
              splitReason: { kind: 'risk_first', why: 'The payment mutation is proven first.' },
              riskiestPart: 'Recording a payment without losing the stored invoices.',
            }
          : {
              ...phase,
              splitReason: { kind: 'risk_first', why: 'The form builds on the proven route.' },
              after: [{ phaseId: 'server-core', why: 'It posts to the route server-core adds.' }],
              files: [...phase.files, { path: spec, status: 'new' }],
              steps: phase.steps.map((step, index) =>
                index === 0 ? { ...step, files: [...step.files, spec] } : step,
              ),
            },
      ),
    };
    expect(codes(withoutBeyondCode(fixed), cr3())).toEqual([]);
  });
});

// ── what each rule says ─────────────────────────────────────────────────────

describe('each new rule names the phase and the fix', () => {
  it('after_forward', () => {
    expect(renderPhaseRuleFinding({ rule: 'after_forward', phaseId: 'P1', later: ['P2'] })).toBe(
      'Phase P1 waits on P2, which runs after it — phases run in the order listed. Move P2 above P1, or drop the entry, then re-submit.',
    );
  });

  it('split_unreasoned', () => {
    expect(renderPhaseRuleFinding({ rule: 'split_unreasoned', phaseIds: ['P2'], phases: 2 })).toBe(
      'A plan of 2 phases names why each is a phase of its own, and P2 does not. Add splitReason (risk_first, stricter_review or one_run, with why) — or merge them into a neighbour; one phase is a complete plan. Then re-submit.',
    );
  });

  it('risk_first_unsupported, either half', () => {
    expect(
      renderPhaseRuleFinding({
        rule: 'risk_first_unsupported',
        phaseIds: ['P1'],
        missing: 'dependant',
      }),
    ).toMatch(
      /^This plan splits risk_first but no later phase builds on P1\. .*the after of the later risk_first phases/,
    );
    expect(
      renderPhaseRuleFinding({
        rule: 'risk_first_unsupported',
        phaseIds: ['P1', 'P2'],
        missing: 'riskiestPart',
      }),
    ).toMatch(/^This plan splits risk_first but no phase names the riskiestPart it proves\./);
  });

  it('stricter_review_unsupported, either half', () => {
    expect(
      renderPhaseRuleFinding({
        rule: 'stricter_review_unsupported',
        phaseIds: ['P1', 'P2'],
        missing: 'full_area',
      }),
    ).toMatch(
      /^This plan splits stricter_review \(P1, P2\) but no phase holds a file under a rigor: full folder\./,
    );
    expect(
      renderPhaseRuleFinding({
        rule: 'stricter_review_unsupported',
        phaseIds: ['P1', 'P2'],
        missing: 'rest',
      }),
    ).toMatch(/but no phase is left without one\./);
  });

  it('phase_without_test', () => {
    expect(
      renderPhaseRuleFinding({
        rule: 'phase_without_test',
        phaseIds: ['P2'],
        code: { P2: ['src/b.ts'] },
      }),
    ).toBe(
      "Phase P2 changes code (src/b.ts) and names no test. The tests for a phase's code are in the phase: add the spec it writes or changes to its files and steps — or, if no test changes, say why in noTestReason. Then re-submit.",
    );
  });
});

describe('a legacy revise judges only the phases it changed', () => {
  const base = samples.find((sample) => sample.name.startsWith('15-'));

  it('a base that met the rules is judged whole', () => {
    if (base === undefined) throw new Error('sample 15 missing');
    const plan = submitReleasePlanSchema.parse(base.plan);
    const reasoned = {
      ...plan,
      phases: plan.phases.map((phase) => ({
        ...phase,
        splitReason: { kind: 'one_run' as const, why: 'Too big for one run.' },
      })),
    };
    const context = ctx({ base: reasoned });
    expect(judgedPhaseIds(reasoned, context)).toEqual(new Set(['P1', 'P2', 'P3']));
  });

  it('a step edit leaves its phase as accepted; a phase edit, or a new phase, is judged', () => {
    if (base === undefined) throw new Error('sample 15 missing');
    const context = ctx({ base: base.base });
    const plan = submitReleasePlanSchema.parse(base.plan);
    expect([...judgedPhaseIds(plan, context)]).toEqual([]);
    const renamed = {
      ...plan,
      phases: plan.phases.map((p) => (p.id === 'P2' ? { ...p, title: 'Renamed' } : p)),
    };
    expect([...judgedPhaseIds(renamed, context)]).toEqual(['P2']);
    const added = {
      ...plan,
      phases: [...plan.phases, { ...plan.phases[2], id: 'P4' }],
    } as SubmitReleasePlanInput;
    expect([...judgedPhaseIds(added, context)]).toEqual(['P4']);
  });
});
