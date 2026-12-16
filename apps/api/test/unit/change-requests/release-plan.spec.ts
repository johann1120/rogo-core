// The `release_plan@1` contract: every gate rule R1–R16 with one accepting and
// one rejecting fixture, the rendered `plan.yaml` (the path four downstream
// steps read, via `plan_doc`), the phase hoisting `PhaseSynthesizer` consumes,
// and the canned Null payloads asserted to pass their OWN schema and their OWN
// gate — a fake that skips the gate is an LSP violation, not a shortcut.

import type { SubmitReleasePlanInput } from '@rogo/api-schemas';
import {
  PLAN_FILE_SUMMARY_MAX,
  planFileSchema,
  storedReleasePlanSchema,
  submitReleasePlanSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanGateReason } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { renderReleasePlanDocs } from '../../../src/change-requests/core/activities/release-plan/renderers.js';
import type { ContractScenario } from '../../../src/change-requests/core/structured-contract/index.js';
import { listingOf } from '../../_helpers/citation-fixtures.js';

// ── fixtures ───────────────────────────────────────────────────────────────

function ctx(overrides: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  return {
    requirementIds: ['R1', 'R2', 'D1'],
    // A planner on a frozen pre-08 table: not told, its work beyond code the triage's. The told
    // world (placement, the detailed design's list) is `planner-file-placement.spec.ts`'s.
    detailedDesignTold: false,
    designFiles: [],
    beyondCodeList: [{ id: 'BC1', text: 'Update the library README.', hint: 'triage P1' }],
    beyondCodeSource: 'planning_triage',
    riskIds: [],
    planningConditions: [],
    listing: listingOf(['src/existing.ts']),
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    ...overrides,
  };
}

type Phase = SubmitReleasePlanInput['phases'][number];
type Step = Phase['steps'][number];

// The accepting fixture (08 sub-step 0, 06 step 0): two phases, each naming at least
// `MIN_FILES_PER_PHASE` distinct paths with a spec among them, P2 after P1 — a plan today's gate
// passes with nothing for the small-phase rule to refuse. Every rejecting case below breaks ONE
// thing on it.
const P1_FILES = ['src/existing.ts', 'src/existing.spec.ts', 'src/helper.ts'];
const P2_FILES = ['src/new.ts', 'src/new.spec.ts', 'src/validate.ts'];

function stepOne(overrides: Partial<Step> = {}): Step {
  return {
    id: 'S1',
    title: 'Add the operation',
    does: ['Implement the operation end to end.'],
    files: P1_FILES,
    doneMeans: ['The operation is callable and returns the documented result.'],
    after: [],
    ...overrides,
  };
}

function stepTwo(overrides: Partial<Step> = {}): Step {
  return {
    id: 'S2',
    title: 'Harden the input handling',
    does: ['Validate the input the design derived.'],
    files: P2_FILES,
    doneMeans: ['Invalid input is rejected with a clear error.'],
    after: [],
    ...overrides,
  };
}

// P1's files with its one existing path swapped for `path` — the file-rule cases' world.
function p1FilesWith(path: string, status: 'existing' | 'new'): Phase['files'] {
  return [
    { path, status },
    { path: 'src/existing.spec.ts', status: 'new' },
    { path: 'src/helper.ts', status: 'new' },
  ];
}

// Named rather than indexed out of a fixture array: every rejecting case below
// mutates ONE phase, and `payload().phases[0]` needs a non-null assertion to
// say so.
function phaseOne(overrides: Partial<Phase> = {}): Phase {
  return {
    id: 'P1',
    title: 'Add the operation',
    delivers: ['The whole path from entry point to printed output.'],
    files: p1FilesWith('src/existing.ts', 'existing'),
    // 06: a plan of two phases names the reason for the boundary on both — P1 proves the
    // operation's riskiest part, P2 builds on it.
    splitReason: {
      kind: 'risk_first',
      why: 'The operation is proven before validation builds on it.',
    },
    riskiestPart: 'The operation end to end through the existing entry point.',
    after: [],
    beyondCode: ['Update the library README.'],
    createsFunctionalAreas: [],
    satisfies: ['R1'],
    steps: [stepOne()],
    ...overrides,
  };
}

function phaseTwo(overrides: Partial<Phase> = {}): Phase {
  return {
    id: 'P2',
    title: 'Harden the input handling',
    delivers: ['The validation the design derived.'],
    files: P2_FILES.map((path) => ({ path, status: 'new' as const })),
    splitReason: { kind: 'risk_first', why: 'Builds on the operation P1 proves.' },
    after: [{ phaseId: 'P1', why: 'The operation must exist first.' }],
    beyondCode: [],
    createsFunctionalAreas: [],
    satisfies: ['D1'],
    steps: [stepTwo()],
    ...overrides,
  };
}

function payload(overrides: Partial<SubmitReleasePlanInput> = {}): SubmitReleasePlanInput {
  return {
    summary: ['Add the operation end to end, then harden the derived input handling.'],
    phases: [phaseOne(), phaseTwo()],
    documentConformance: [],
    ...overrides,
  };
}

// One phase replaced, everything else as the accepting fixture has it.
function withPhases(phases: Phase[], overrides: Partial<SubmitReleasePlanInput> = {}) {
  return payload({ phases, ...overrides });
}

describe('release_plan@1 gate', () => {
  it('accepts a plan that keeps the triage slicing', () => {
    expect(releasePlanGateReason(payload(), ctx())).toBeNull();
  });

  // The summary is display prose (pipeline-efficiency #1c): a list that
  // outgrows plan.yaml's 500 is cut by the renderer, never refused — CR-2's
  // 502/500 cost a full regeneration.
  it('accepts a summary whose joined entries outgrow plan.yaml', () => {
    const long = Array.from({ length: 5 }, () => 'x'.repeat(120));
    expect(releasePlanGateReason(payload({ summary: long }), ctx())).toBeNull();
  });

  // R1
  it('rejects duplicate phase ids', () => {
    const plan = withPhases([phaseOne({ id: 'P2' }), phaseTwo()]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/ids must be unique/i);
  });

  // The planner slices (08): the triage's fidelity rules are gone — a plan whose ids, phase
  // count and coverage owe the planning triage nothing passes, with no deviation declared.
  it("accepts a plan with its own phase ids, none of them the triage's", () => {
    const plan = withPhases([
      phaseOne({ id: 'core' }),
      phaseTwo({
        id: 'edge',
        after: [{ phaseId: 'core', why: 'The operation must exist first.' }],
      }),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toBeNull();
  });

  it('accepts fewer phases than the triage sliced, and more', () => {
    expect(
      releasePlanGateReason(withPhases([phaseOne({ satisfies: ['R1', 'D1'] })]), ctx()),
    ).toBeNull();
    const three = withPhases([phaseOne(), phaseTwo(), phaseTwo({ id: 'P3' })]);
    expect(releasePlanGateReason(three, ctx())).toBeNull();
  });

  it('accepts a plan that covers less than the triage did — plan review judges coverage', () => {
    const plan = withPhases([phaseOne(), phaseTwo({ satisfies: ['R1'] })]);
    expect(releasePlanGateReason(plan, ctx())).toBeNull();
  });

  // R4
  it('rejects a phase that follows itself', () => {
    const plan = withPhases([phaseOne(), phaseTwo({ after: [{ phaseId: 'P2', why: 'loop' }] })]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/cannot follow itself/);
  });

  it('rejects an unknown after target', () => {
    const plan = withPhases([phaseOne(), phaseTwo({ after: [{ phaseId: 'P9', why: 'ghost' }] })]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/never declared/);
  });

  // 06 sample 8: the cycle case, now `after_forward` — `after` names only phases above, so the
  // ordering can no longer cycle (`after_cycle` retired).
  it('rejects an after that names a phase below — after_forward', () => {
    const plan = withPhases([
      phaseOne({ after: [{ phaseId: 'P2', why: 'circular' }] }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(
      /Phase P1 waits on P2, which runs after it — phases run in the order listed\./,
    );
  });

  // R5
  it('rejects a phantom requirement id', () => {
    const plan = withPhases([phaseOne({ satisfies: ['R99'] }), phaseTwo()]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/requirement id\(s\) that do not exist/);
  });

  it('skips the requirement check when no universe was recorded', () => {
    const plan = withPhases([phaseOne({ satisfies: ['R99'] }), phaseTwo()]);
    const reason = releasePlanGateReason(plan, ctx({ requirementIds: [] }));
    expect(reason).toBeNull();
  });

  // R7 — a phase names files.
  it('rejects a phase that names no files', () => {
    const plan = withPhases([phaseOne(), phaseTwo({ files: [], beyondCode: [] })]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/Phase P2 names no files/);
  });

  // R8
  it('rejects an existing file that is not in the repository', () => {
    const plan = withPhases([
      phaseOne({ files: [{ path: 'src/ghost.ts', status: 'existing' }] }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/not in the repository/);
  });

  it('never checks a path declared new', () => {
    const plan = withPhases([
      phaseOne({
        files: p1FilesWith('src/ghost.ts', 'new'),
        steps: [stepOne({ files: ['src/ghost.ts', ...P1_FILES.slice(1)] })],
      }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toBeNull();
  });

  it('is permissive when the worktree snapshot could not be taken', () => {
    const plan = withPhases([
      phaseOne({
        files: p1FilesWith('src/ghost.ts', 'existing'),
        steps: [stepOne({ files: ['src/ghost.ts', ...P1_FILES.slice(1)] })],
      }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx({ listing: null }))).toBeNull();
  });

  // one-citation-reader-and-shared-helpers 4.6: the file rule's paths go through
  // `normalizeRepoPath`, and an existing one is looked up in the listing (`lookup`).
  it('reads `./`, `\\` and `//` spellings of an existing file as that file', () => {
    for (const path of ['./src/existing.ts', String.raw`src\existing.ts`, 'src//existing.ts']) {
      const plan = withPhases([
        phaseOne({
          files: p1FilesWith(path, 'existing'),
          steps: [stepOne({ files: [path, ...P1_FILES.slice(1)] })],
        }),
        phaseTwo(),
      ]);
      expect(releasePlanGateReason(plan, ctx()), path).toBeNull();
    }
  });

  it('refuses an absolute path, a drive and `..` as not repository-relative, new or existing', () => {
    for (const path of ['/src/existing.ts', String.raw`C:\src\existing.ts`, '../src/existing.ts']) {
      for (const status of ['existing', 'new'] as const) {
        const plan = withPhases([
          phaseOne({
            files: p1FilesWith(path, status),
            steps: [stepOne({ files: [path, ...P1_FILES.slice(1)] })],
          }),
          phaseTwo(),
        ]);
        const reason = releasePlanGateReason(plan, ctx());
        expect(reason, `${path} ${status}`).toMatch(/not repository-relative/);
        expect(reason, `${path} ${status}`).not.toMatch(/not in the repository/);
      }
    }
  });

  // R9
  it('rejects a plan that drops the work beyond code the triage named', () => {
    const plan = withPhases([phaseOne({ beyondCode: [] }), phaseTwo({ beyondCode: [] })]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/named work beyond code/);
  });

  it('does not demand work beyond code the triage never named', () => {
    const plan = withPhases([phaseOne({ beyondCode: [] }), phaseTwo({ beyondCode: [] })]);
    expect(releasePlanGateReason(plan, ctx({ beyondCodeList: [] }))).toBeNull();
  });

  it('holds a one-phase plan with its own id to nothing more', () => {
    const reason = releasePlanGateReason(withPhases([phaseOne({ id: 'X1' })]), ctx());
    expect(reason).toBeNull();
  });

  // R10
  it('rejects a phase with no steps', () => {
    const plan = withPhases([phaseOne({ steps: [] }), phaseTwo()]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/declares no steps/);
  });

  // R11
  it('rejects duplicate step ids within a phase', () => {
    const plan = withPhases([
      phaseOne({ steps: [stepOne(), stepOne({ id: 'S1', title: 'Second' })] }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/duplicated step id/);
  });

  it('allows the same step id reused across different phases', () => {
    const plan = withPhases([
      phaseOne({ steps: [stepOne({ id: 'S1' })] }),
      phaseTwo({ steps: [stepTwo({ id: 'S1' })] }),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toBeNull();
  });

  // R12
  it('rejects a step naming a file its phase does not claim', () => {
    const plan = withPhases([
      phaseOne({ steps: [stepOne({ files: ['src/existing.ts', 'src/ghost.ts'] })] }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/does not claim/);
  });

  // R13
  it('rejects a phase file no step names', () => {
    const plan = withPhases([
      phaseOne({
        files: [
          { path: 'src/existing.ts', status: 'existing' },
          { path: 'src/other.ts', status: 'new' },
        ],
      }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/no step names/);
  });

  // R14
  it('rejects a step that waits on an id from another phase', () => {
    const plan = withPhases([phaseOne(), phaseTwo({ steps: [stepTwo({ after: ['S1'] })] })]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/not other steps in this phase/);
  });

  it('rejects a step that waits on itself', () => {
    const plan = withPhases([phaseOne({ steps: [stepOne({ after: ['S1'] })] }), phaseTwo()]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/not other steps in this phase/);
  });

  // R15
  it('rejects a cycle in the step ordering', () => {
    const plan = withPhases([
      phaseOne({
        steps: [
          stepOne({ id: 'S1', after: ['S2'] }),
          stepOne({ id: 'S2', after: ['S1'], files: [] }),
        ],
      }),
      phaseTwo(),
    ]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/step ordering contains a cycle/);
  });

  // R16
  it('rejects a step with no doneMeans', () => {
    const plan = withPhases([phaseOne({ steps: [stepOne({ doneMeans: [] })] }), phaseTwo()]);
    expect(releasePlanGateReason(plan, ctx())).toMatch(/names no way to confirm it is done/);
  });
});

describe('release_plan@1 renderer', () => {
  it('writes plan.yaml at the CR docs root — the path plan_doc reads', () => {
    const [doc] = renderReleasePlanDocs({
      crNumber: 4,
      crSlug: 'add-license-file',
      crTitle: 'add license file',
      payload: payload(),
    });
    expect(doc?.relativePath.endsWith('/plan.yaml')).toBe(true);
    expect(doc?.artifactType).toBe('release_plan_doc');
  });

  it('renders a plan.yaml planFileSchema parses, every phase and step pending', () => {
    const [doc] = renderReleasePlanDocs({
      crNumber: 4,
      crSlug: 'add-license-file',
      crTitle: 'add license file',
      payload: payload(),
    });
    const parsed = planFileSchema.parse(parseYaml(doc?.content ?? ''));
    expect(parsed.version).toBe(1);
    expect(parsed.cr).toBe('CR-4');
    expect(parsed.summary).toBe(payload().summary.join(' '));
    expect(parsed.status).toBe('planned');
    expect(parsed.phases.map((p) => p.id)).toEqual(['P1', 'P2']);
    expect(parsed.phases.every((p) => p.status === 'pending')).toBe(true);
    expect(parsed.phases.flatMap((p) => p.steps).every((s) => s.status === 'pending')).toBe(true);
    expect(parsed.phases[0]?.files).toEqual(P1_FILES);
    expect(parsed.phases[1]?.files).toEqual(P2_FILES);
    expect(parsed.phases[0]?.steps[0]?.id).toBe('S1');
  });

  // Display prose past plan.yaml's 500: cut at the last entry that fits,
  // marked, and still a file planFileSchema parses (the render used to throw
  // here after the submit was accepted — cr:test CR-4).
  it('cuts a summary that outgrows plan.yaml at an entry, with a marker', () => {
    const summary = [`${'a'.repeat(300)}.`, `${'b'.repeat(199)}.`];
    const [doc] = renderReleasePlanDocs({
      crNumber: 4,
      crSlug: 'add-license-file',
      crTitle: 'add license file',
      payload: payload({ summary }),
    });
    const parsed = planFileSchema.parse(parseYaml(doc?.content ?? ''));
    expect(parsed.summary).toBe(`${'a'.repeat(300)}. […]`);
    expect(parsed.summary.length).toBeLessThanOrEqual(PLAN_FILE_SUMMARY_MAX);
  });

  it('keeps a summary that fits exactly as it was written', () => {
    const summary = ['x'.repeat(249), 'y'.repeat(250)];
    const [doc] = renderReleasePlanDocs({
      crNumber: 4,
      crSlug: 'add-license-file',
      crTitle: 'add license file',
      payload: payload({ summary }),
    });
    expect(planFileSchema.parse(parseYaml(doc?.content ?? '')).summary).toBe(summary.join(' '));
  });

  // planFileSchema round-trip: object → yaml → object identical
  // (plan-phases-and-steps.md Verification).
  it('round-trips through the file exactly — object, then yaml, then the same object', () => {
    const [doc] = renderReleasePlanDocs({
      crNumber: 4,
      crSlug: 'add-license-file',
      crTitle: 'add license file',
      payload: payload(),
    });
    const once = planFileSchema.parse(parseYaml(doc?.content ?? ''));
    const twice = planFileSchema.parse(parseYaml(stringifyYaml(once)));
    expect(twice).toEqual(once);
  });
});

describe('release_plan@1 output', () => {
  it('hoists phases in the shape PhaseSynthesizer creates rows from', () => {
    const out = releasePlanContract.toOutput(payload(), ctx());
    expect(out.contractId).toBe('release_plan@1');
    expect(out['phases']).toEqual([
      {
        name: 'P1 — Add the operation',
        description: 'The whole path from entry point to printed output.',
      },
      { name: 'P2 — Harden the input handling', description: 'The validation the design derived.' },
    ]);
  });

  // 08: the planner hoists what no phase covers (the triage did before), and says so in its
  // summary — computed against the requirement universe, never asserted.
  it('summarises phases, files and coverage, and hoists the uncovered ids', () => {
    const out = releasePlanContract.toOutput(payload(), ctx());
    expect(out.summary).toBe('Plan: 2 phase(s), 6 file(s) — uncovered: R2');
    expect(out['uncoveredRequirementIds']).toEqual(['R2']);
    const all = releasePlanContract.toOutput(
      withPhases([phaseOne({ satisfies: ['R1', 'R2'] }), phaseTwo()]),
      ctx(),
    );
    expect(all.summary).toBe('Plan: 2 phase(s), 6 file(s) — all requirements covered');
    expect(all['uncoveredRequirementIds']).toEqual([]);
  });
});

// A plan stored before 08 (the triage sliced, the planner declared departures) and one stored
// before 06 (a small phase's `standaloneReason`) still read whole through the stored schema.
describe('release_plan@1 stored plans', () => {
  it('reads a stored plan with deviations', () => {
    const stored = storedReleasePlanSchema.parse({
      ...payload(),
      deviations: [{ fromTriage: ['P2'], to: [], why: 'Merged into P1.' }],
    });
    expect(stored.deviations).toEqual([{ fromTriage: ['P2'], to: [], why: 'Merged into P1.' }]);
    expect(storedReleasePlanSchema.parse(payload()).deviations).toEqual([]);
  });

  it('reads a stored plan with a standaloneReason', () => {
    const stored = storedReleasePlanSchema.parse(
      withPhases([{ ...phaseOne(), standaloneReason: 'Its migration lands first.' }, phaseTwo()]),
    );
    expect(stored.phases[0]?.standaloneReason).toBe('Its migration lands first.');
  });

  it('asks a submit for no deviations', () => {
    const parsed = submitReleasePlanSchema.parse({
      ...payload(),
      deviations: [{ fromTriage: ['P2'], to: [], why: 'Merged into P1.' }],
    });
    expect(parsed).not.toHaveProperty('deviations');
  });
});

describe('release_plan@1 null payloads', () => {
  const scenarios: ContractScenario[] = ['minimal', 'full'];

  for (const scenario of scenarios) {
    it(`${scenario}: passes its own schema and its own gate`, () => {
      const context = ctx();
      const canned = nullReleasePlanPayload(scenario, context);
      expect(submitReleasePlanSchema.safeParse(canned).success).toBe(true);
      expect(releasePlanGateReason(canned, context)).toBeNull();
    });

    // The hermetic pipeline's shape depends on this: the plan's phases become
    // the CR's phase rows, so a canned plan with N phases makes every e2e run
    // N phases. One phase keeps the Null pipeline single-phase.
    it(`${scenario}: plans one phase`, () => {
      const context = ctx();
      const canned = nullReleasePlanPayload(scenario, context);
      expect(canned.phases).toHaveLength(1);
      expect(canned.phases[0]?.id).toBe('P1');
      expect(canned).not.toHaveProperty('deviations');
    });

    it(`${scenario}: passes the gate with no world to derive from`, () => {
      const bare = ctx({ requirementIds: [], beyondCodeList: [] });
      const canned = nullReleasePlanPayload(scenario, bare);
      expect(submitReleasePlanSchema.safeParse(canned).success).toBe(true);
      expect(releasePlanGateReason(canned, bare)).toBeNull();
    });
  }
});
