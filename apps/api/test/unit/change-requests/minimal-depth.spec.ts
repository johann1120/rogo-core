// design-levels-adoption Phase 9 — the detailed design skipped at depth `minimal`, outside the
// workflow (the workflow side is `test/sim/minimal-skips-detail.sim.spec.ts`):
//
//   9.1  the default table says it — rows 4, 5 and 6 (the detailed design, its review and the test
//        decision) skip at `minimal`, a frozen row never does;
//   9.2  the planner's third mode — told `detailedDesign: 'skipped'`, it places the high-level
//        design's components, takes its work beyond code from them and the design's risks, traces
//        to the architect, and stamps the mode for its revise; a `full` planner is unchanged;
//   9.3  each step's `verifies` reaches plan.yaml and the central requirement-spec check, which
//        catches a requirement with no spec and one whose spec runs on no manifest.

import type { PlanFile } from '@rogo/api-schemas';
import { planFileSchema, readDoerDelivery, submitReleasePlanSchema } from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { renderReleasePlanBrief } from '../../../src/change-requests/core/activities/release-plan/brief.js';
import {
  designComponentList,
  plannerModeOf,
  solutionDesignBeyondCode,
} from '../../../src/change-requests/core/activities/release-plan/design-files.js';
import {
  type ReleasePlanGateContext,
  releasePlanGateReason,
  releasePlanRecordedChecks,
  releasePlanTraceContext,
} from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { renderReleasePlanDocs } from '../../../src/change-requests/core/activities/release-plan/renderers.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import { planLinksOf } from '../../../src/change-requests/core/activities/requirement-spec-links.js';
import {
  verificationDeliveryOf,
  verificationSourcesOf,
} from '../../../src/change-requests/core/activities/requirement-specs-facts.js';
import { nullDesignPayload } from '../../../src/change-requests/core/activities/solution-design/null-payload.js';
import { createLevelRegistry } from '../../../src/change-requests/core/doer-reviewer/registry.js';
import {
  parametersAtDepth,
  skippedAtDepth,
  skipsActivityAtDepth,
  stepDepthOf,
} from '../../../src/change-requests/core/domain/step-depth.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import {
  activityStepConfigSchema,
  gateCycleStepConfigSchema,
} from '../../../src/change-requests/core/domain/workflow-config-schemas.js';
import { LEVELS } from '../../../src/change-requests/core/levels/levels.js';
import { LEVEL_REGISTRY } from '../../../src/change-requests/core/levels/registry.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { requirementSpecsCheck } from '../../../src/change-requests/core/structured-contract/checks/requirement-specs.js';
import type { GateContextInput } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

beforeAll(() => {
  registerActivityContracts();
});

// ── 9.1: the table ────────────────────────────────────────────────────────

describe('the default table skips the detailed design at minimal (9.1)', () => {
  const steps = buildDefaultDefinition('cr').steps;
  const at = (index: number): WorkflowStepRow => {
    const row = steps.find((step) => step.stepIndex === index);
    if (row === undefined) throw new Error(`no step ${String(index)}`);
    return row;
  };

  it('rows 4, 5 and 6 skip at minimal, read off the triage (step 1); every other row runs', () => {
    expect(skippedAtDepth(at(4), 'minimal')).toBe(true);
    expect(skippedAtDepth(at(5), 'minimal')).toBe(true);
    expect(at(6).activityType).toBe('test_determination');
    expect(skippedAtDepth(at(6), 'minimal')).toBe(true);
    for (const row of steps) {
      expect(skippedAtDepth(row, 'full')).toBe(false);
      expect(skippedAtDepth(row, null)).toBe(false);
      if (![4, 5, 6].includes(row.stepIndex)) {
        expect(skippedAtDepth(row, 'minimal')).toBe(false);
      }
    }
    expect(skipsActivityAtDepth(steps, 'detailed_design', 'minimal')).toBe(true);
    expect(skipsActivityAtDepth(steps, 'detailed_design', 'full')).toBe(false);
    expect(skipsActivityAtDepth(steps, 'test_determination', 'minimal')).toBe(true);
    expect(skipsActivityAtDepth(steps, 'test_determination', 'full')).toBe(false);
  });

  it('the planner is told `skipped` at minimal, its own `true` otherwise', () => {
    const planner = at(7);
    if (planner.kind !== 'activity' || planner.activityType !== 'release_planner') {
      throw new Error('step 7 is the planner');
    }
    const told = (depth: string | null) =>
      parametersAtDepth(planner, (index) => (index === 1 ? { depth } : null));
    expect(told('minimal')).toEqual({ detailedDesign: 'skipped' });
    expect(told('full')).toEqual({ detailedDesign: true });
    expect(told(null)).toEqual({ detailedDesign: true });
  });

  it('a row frozen before 9.1 names no skip and is told its parameters alone', () => {
    const frozen = activityStepConfigSchema.parse({
      status_on_entry: 'planning',
      parameters: { detailedDesign: true },
    });
    const row: WorkflowStepRow = {
      id: 'x',
      stepIndex: 6,
      nextStepIndex: null,
      kind: 'activity',
      activityType: 'release_planner',
      config: frozen,
    };
    expect(skippedAtDepth(row, 'minimal')).toBe(false);
    expect(parametersAtDepth(row, () => ({ depth: 'minimal' }))).toEqual({ detailedDesign: true });
    expect(stepDepthOf({ depth: 'shallow' })).toBeNull();
  });

  // Plan 2.4: the depth reads through `projectStepOutput` — forWorkflow first, the top level after.
  it('reads the depth from a forWorkflow part first, a flat record after', () => {
    expect(stepDepthOf({ forWorkflow: { depth: 'minimal' } })).toBe('minimal');
    expect(stepDepthOf({ depth: 'full', forWorkflow: { depth: 'minimal' } })).toBe('minimal');
    expect(stepDepthOf({ depth: 'full', forWorkflow: { oneWayDoor: true } })).toBe('full');
    expect(stepDepthOf({ depth: 'full', forWorkflow: { depth: 'shallow' } })).toBeNull();
    expect(stepDepthOf(null)).toBeNull();
  });

  it('the config schemas carry the skip and the told parameters camel-cased', () => {
    expect(
      activityStepConfigSchema.parse({
        skip_at_depth: { source_step: 1, depths: ['minimal'] },
        depth_parameters: { source_step: 1, minimal: { detailedDesign: 'skipped' } },
      }),
    ).toEqual({
      skipAtDepth: { sourceStep: 1, depths: ['minimal'] },
      depthParameters: { sourceStep: 1, minimal: { detailedDesign: 'skipped' } },
    });
    const gate = gateCycleStepConfigSchema.parse({
      producer_activity_type: 'detailed_design',
      validator_activity_types: ['r'],
      on_exhausted: 'block',
      skip_at_depth: { source_step: 1, depths: ['minimal'] },
    });
    expect(gate.skipAtDepth).toEqual({ sourceStep: 1, depths: ['minimal'] });
  });
});

// ── 9.2: the planner's third mode ─────────────────────────────────────────

const ARCHITECT = {
  payload: {
    components: [
      {
        key: 'P1',
        name: 'Status section',
        kind: 'service',
        change: 'modified',
        responsibility: ['Writes the README status section.'],
        areas: ['docs'],
      },
      {
        key: 'P2',
        name: 'Stamp setting',
        kind: 'config',
        change: 'new',
        responsibility: ['Names the stamp the section carries.'],
        areas: ['docs', 'unmapped'],
      },
    ],
    risks: [
      {
        id: 'RK1',
        risk: 'The stamp drifts from the release',
        severity: 'low',
        accepted: false,
        mitigation: 'Re-stamp on every release',
        owner: 'operator',
        trigger: 'a release ships',
      },
      {
        id: 'RK2',
        risk: 'A heading clash',
        severity: 'low',
        accepted: true,
        owner: 'design',
        trigger: 'two Status headings',
      },
    ],
  },
};
const PRIOR = {
  solution_architect: ARCHITECT,
  request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }] } },
};

function input(
  stepParameters: Record<string, unknown>,
  revise?: GateContextInput['revise'],
): GateContextInput {
  return {
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    changeRequestId: 'cr-1',
    activityRecordId: 'record-1',
    persister: new FakeArtifactPersister(createInMemoryStore()),
    phaseId: null,
    planPhaseId: null,
    stepParameters,
    priorOutputs: PRIOR,
    ...(revise !== undefined && { revise }),
  };
}

function plan(over: { components?: string[]; verifies?: string[] } = {}): SubmitReleasePlanInput {
  return submitReleasePlanSchema.parse({
    summary: ['Refresh the README status.'],
    phases: [
      {
        id: 'P1',
        title: 'Refresh the status',
        delivers: ['The README carries the status section.'],
        files: [
          { path: 'README.md', status: 'new' },
          { path: 'test/readme.spec.ts', status: 'new' },
        ],
        beyondCode: ['BC1', 'BC2'],
        satisfies: ['R1', 'R2'],
        ...(over.components !== undefined && { components: over.components }),
        steps: [
          {
            id: 'S1',
            title: 'Write the section',
            does: ['Write the status section and its spec.'],
            files: ['README.md', 'test/readme.spec.ts'],
            doneMeans: ['The spec shows the section.'],
            ...(over.verifies !== undefined && { verifies: over.verifies }),
          },
        ],
      },
    ],
  });
}

async function ctxOf(parameters: Record<string, unknown>): Promise<ReleasePlanGateContext> {
  return releasePlanContract.buildGateContext(input(parameters));
}

describe('the planner with no detailed design places components (9.2)', () => {
  beforeEach(() => {
    registerDecisionMemory(new FakeDecisionMemory());
  });
  afterEach(() => {
    resetDecisionMemory();
  });

  it('reads the mode it is told: true, skipped, or nothing (a frozen pre-08 table)', () => {
    expect(plannerModeOf({ detailedDesign: true })).toBe('detailed_design');
    expect(plannerModeOf({ detailedDesign: 'skipped' })).toBe('solution_design');
    expect(plannerModeOf({ detailedDesign: false })).toBe('planning_triage');
    expect(plannerModeOf({ cycle: 2 })).toBeNull();
  });

  it('builds on the high-level design: its components, its config work and operator risks', async () => {
    const ctx = await ctxOf({ detailedDesign: 'skipped' });
    expect(ctx.plannerMode).toBe('solution_design');
    expect(ctx.detailedDesignTold).toBe(false);
    expect(ctx.designComponents?.map((component) => component.key)).toEqual(['P1', 'P2']);
    expect(ctx.designComponents).toEqual(designComponentList(PRIOR));
    expect(ctx.beyondCodeSource).toBe('solution_design');
    expect(ctx.beyondCodeList).toEqual(solutionDesignBeyondCode(PRIOR));
    expect(ctx.beyondCodeList).toEqual([
      {
        id: 'BC1',
        text: 'config: Stamp setting — Names the stamp the section carries.',
        hint: 'P2, docs',
      },
      {
        id: 'BC2',
        text: 'rollout: The stamp drifts from the release — Re-stamp on every release',
        hint: 'RK1',
      },
    ]);
  });

  it('refuses a plan that leaves a component unplaced, and takes its own files with no reason', async () => {
    const ctx = await ctxOf({ detailedDesign: 'skipped' });
    const normalised = (p: SubmitReleasePlanInput) =>
      releasePlanContract.normalise?.(p, ctx) as unknown as SubmitReleasePlanInput;
    expect(releasePlanGateReason(normalised(plan({ components: ['P1'] })), ctx)).toBe(
      "The high-level design's component(s) P2 land in no phase. No detailed design ran, so the plan places the high-level design's components: add each key to the components of the phase that builds it, then re-submit.",
    );
    expect(
      releasePlanGateReason(
        normalised(plan({ components: ['P1', 'P2'], verifies: ['R1', 'R2'] })),
        ctx,
      ),
    ).toBeNull();
  });

  it('traces a phase to the architect: an unknown component is recorded, never refused', async () => {
    const ctx = await ctxOf({ detailedDesign: 'skipped' });
    const payload = releasePlanContract.normalise?.(
      plan({ components: ['P1', 'P2', 'P9'] }),
      ctx,
    ) as unknown as SubmitReleasePlanInput;
    expect(releasePlanGateReason(payload, ctx)).toBeNull();
    // Every check of the gate is recorded (plan-review-on-the-shared-doer-reviewer-base 4.1); the
    // trace check's result, in full:
    const trace = releasePlanRecordedChecks(payload, ctx).find(
      (check) => check.checkId === 'design.trace',
    );
    expect(trace?.checkId).toBe('design.trace');
    expect(trace?.codes).toEqual(['trace_unknown']);
    expect(trace?.items).toEqual([
      { kind: 'part', id: 'phase P1', outcome: 'flagged', codes: ['trace_unknown'] },
    ]);
    expect(releasePlanTraceContext(ctx)).toEqual({
      parentLevel: 'architect',
      parentIds: { component: ['P1', 'P2'] },
    });
    // A full CR's plan traces to the detailed design, by file.
    expect(releasePlanTraceContext({ ...ctx, plannerMode: 'detailed_design' }).parentLevel).toBe(
      'detailed_design',
    );
  });

  it('stamps `skipped` on its output, and a revise of it is told the same', async () => {
    const ctx = await ctxOf({ detailedDesign: 'skipped' });
    const output = releasePlanContract.toOutput(plan({ components: ['P1', 'P2'] }), ctx);
    expect(readDoerDelivery(output).forWorkflow.toldParameters).toEqual({
      detailedDesign: 'skipped',
    });
    const revised = await releasePlanContract.buildGateContext(
      input({ cycle: 2 }, {
        baseParameters: { detailedDesign: 'skipped' },
      } as unknown as GateContextInput['revise']),
    );
    expect(revised.plannerMode).toBe('solution_design');
  });

  it('a full CR is unchanged: told true, no components asked, the detail’s rules', async () => {
    const ctx = await ctxOf({ detailedDesign: true });
    expect(ctx.plannerMode).toBe('detailed_design');
    expect(ctx.detailedDesignTold).toBe(true);
    expect(ctx.designComponents).toEqual([]);
    expect(ctx.beyondCodeSource).toBe('detailed_design');
    expect(
      readDoerDelivery(releasePlanContract.toOutput(plan(), ctx)).forWorkflow.toldParameters,
    ).toEqual({
      detailedDesign: true,
    });
    expect(
      renderReleasePlanBrief(PRIOR, {
        activityType: 'release_planner',
        stepParameters: { detailedDesign: true },
      }),
    ).not.toContain("high-level design's components");
  });

  it('the brief lists the components and asks for `verifies`; a revise reads it off the records', () => {
    const brief = renderReleasePlanBrief(PRIOR, {
      activityType: 'release_planner',
      stepParameters: { detailedDesign: 'skipped' },
    });
    expect(brief).toContain("## The high-level design's components — every one lands in a phase");
    expect(brief).toContain(
      '- `P1` Status section (modified, service) — docs: Writes the README status section.',
    );
    expect(brief).toContain('`verifies`');
    expect(brief).toContain("## Work beyond code — the high-level design's list");
    expect(brief).toContain('- `BC2` — rollout: The stamp drifts from the release');
    expect(
      renderReleasePlanBrief(PRIOR, {
        activityType: 'release_planner',
        stepParameters: { cycle: 2 },
      }),
    ).toBe(brief);
  });

  it('the canned plan passes its own gate in this mode', async () => {
    const ctx = await ctxOf({ detailedDesign: 'skipped' });
    const canned = nullReleasePlanPayload('minimal', ctx);
    expect(canned.phases[0]?.components).toEqual(['P1', 'P2']);
    expect(canned.phases[0]?.steps[0]?.verifies).toEqual(['R1', 'R2']);
    expect(releasePlanGateReason(canned, ctx)).toBeNull();
  });
});

// The Null pipeline at `minimal` (formerly design-stage-depth.e2e): the canned minimal design
// and the canned plan, paired as the run pairs them — no detailed design, so the planner places
// every component the Null design names, and the plan passes its gate.
describe('the Null planner on the Null minimal design (9.2)', () => {
  beforeEach(() => {
    registerDecisionMemory(new FakeDecisionMemory());
  });
  afterEach(() => {
    resetDecisionMemory();
  });

  it('places every component the minimal Null design names, and passes its own gate', async () => {
    const design = nullDesignPayload('minimal', ['R1', 'R2']);
    const ctx = await releasePlanContract.buildGateContext({
      ...input({ detailedDesign: 'skipped' }),
      priorOutputs: {
        solution_architect: { shape: 'structured', payload: design },
        request_intake: PRIOR.request_intake,
      },
    });
    expect(ctx.plannerMode).toBe('solution_design');
    // Every component the Null design names is keyed: the key is what a phase places.
    const keys = design.components.flatMap((component) =>
      component.key === undefined ? [] : [component.key],
    );
    expect(keys.length).toBe(design.components.length);
    expect(keys.length).toBeGreaterThan(0);
    expect(ctx.designComponents?.map((component) => component.key)).toEqual(keys);

    const canned = nullReleasePlanPayload('minimal', ctx);
    const placed = new Set(canned.phases.flatMap((phase) => phase.components ?? []));
    expect(keys.filter((key) => !placed.has(key))).toEqual([]);
    expect(releasePlanGateReason(canned, ctx)).toBeNull();
  });
});

describe('the level the planner traces to (9.2)', () => {
  it('is its parent when that ran, the architect when the table skipped it', () => {
    expect(LEVEL_REGISTRY.effectiveParentOf('planner', true)?.id).toBe('detailed_design');
    expect(LEVEL_REGISTRY.effectiveParentOf('planner', false)?.id).toBe('architect');
    // A level that names no fallback keeps its parent.
    expect(LEVEL_REGISTRY.effectiveParentOf('detailed_design', false)?.id).toBe('architect');
  });

  it('refuses a fallback no level declares', () => {
    const levels = LEVELS.map((level) =>
      level.id === 'planner' ? { ...level, parentWhenSkipped: 'nobody' } : level,
    );
    expect(() => createLevelRegistry(levels, LEVEL_REGISTRY.checks)).toThrow(
      /names "nobody" for a skipped parent/,
    );
  });
});

// ── 9.3: requirement → spec at minimal ────────────────────────────────────

// The developer's verification source declared at `levelId` (5.1).
function sourceOf(levelId: string) {
  const found = verificationSourcesOf('developer').find((entry) => entry.level.id === levelId);
  if (found === undefined) throw new Error(`no verification source at ${levelId}`);
  return found;
}

// The developer's verification sources by their levels (5.1): the planner's record (its plan
// payload; told the detailed design was skipped where `skipped`) and the detailed design's.
function fromPlan(payload: unknown, skipped = false) {
  return verificationDeliveryOf(sourceOf('planner'), {
    payload,
    ...(skipped && { toldParameters: { detailedDesign: 'skipped' } }),
  });
}
function fromDesign(payload: unknown) {
  return verificationDeliveryOf(sourceOf('detailed_design'), { payload });
}

describe('each plan step names the requirements its specs show (9.3)', () => {
  it('plan.yaml carries `verifies`, and its reader keeps it', () => {
    const [doc] = renderReleasePlanDocs({
      crNumber: 1,
      crSlug: 'x',
      crTitle: 'X',
      payload: plan({ components: ['P1', 'P2'], verifies: ['R1'] }),
    });
    const file = planFileSchema.parse(parse(doc?.content ?? ''));
    expect(file.phases[0]?.steps[0]?.verifies).toEqual(['R1']);
  });

  const UNIT = 'test/readme.spec.ts';
  const E2E = 'test/e2e/readme.e2e.spec.ts';

  // R1 by a unit spec in the step's files, R2 by an e2e spec in `verifiedBy`, R3 satisfied and
  // verified by no step.
  const minimalPlan = {
    version: 1,
    cr: 'CR-1',
    summary: 'README.',
    status: 'planned',
    phases: [
      {
        id: 'P1',
        title: 'Status',
        status: 'pending',
        satisfies: ['R1', 'R2', 'R3'],
        files: ['README.md', UNIT, E2E],
        beyondCode: [],
        steps: [
          {
            id: 'S1',
            title: 'Unit',
            does: ['Write it.'],
            files: ['README.md', UNIT],
            doneMeans: ['Written.'],
            after: [],
            verifies: ['R1'],
            status: 'pending',
          },
          {
            id: 'S2',
            title: 'E2E',
            does: ['Write it.'],
            files: [E2E],
            doneMeans: ['Written.'],
            after: [],
            verifiedBy: { specs: [E2E] },
            verifies: ['R2'],
            status: 'pending',
          },
        ],
      },
    ],
  } satisfies PlanFile;

  it('links each requirement to its step’s specs, and an unverified one to none', () => {
    expect(planLinksOf(minimalPlan)).toEqual([
      { requirementId: 'R1', specs: [UNIT] },
      { requirementId: 'R2', specs: [E2E] },
      { requirementId: 'R3', specs: [] },
    ]);
    // No detailed design ran: the plan is the source, named by the planner's level.
    expect(fromPlan(minimalPlan)?.source).toBe('planner');
  });

  it('a current minimal plan omitting every link still reports every unverified requirement', () => {
    const unlinked = {
      ...minimalPlan,
      phases: minimalPlan.phases.map((phase) => ({
        ...phase,
        steps: phase.steps.map(({ verifies: _verifies, ...step }) => step),
      })),
    };
    const delivery = fromPlan(unlinked, true);
    if (delivery === null) throw new Error('no links');
    const result = requirementSpecsCheck.run(delivery, {
      lastPhase: true,
      pathExists: () => true,
      manifest: new Set([E2E]),
    });
    expect(result.items).toEqual(
      ['R1', 'R2', 'R3'].map((id) => ({
        kind: 'part',
        id,
        outcome: 'flagged',
        codes: ['requirement_spec_unnamed'],
      })),
    );
    expect(result.findings).toEqual([]);
    // An unstamped legacy plan still owes no links; a detailed design remains the source.
    expect(fromPlan(unlinked)).toBeNull();
    expect(fromDesign({ verification: [{ requirementId: 'R1', specs: [UNIT] }] })).toEqual({
      source: 'detailed_design',
      links: [{ requirementId: 'R1', specs: [UNIT] }],
    });
  });

  it('catches, at the last phase, a requirement with no spec and one whose spec runs on no manifest', () => {
    const delivery = fromPlan(minimalPlan);
    if (delivery === null) throw new Error('no links');
    const result = requirementSpecsCheck.run(delivery, {
      lastPhase: true,
      pathExists: () => true,
      // The required script runs the plan's `verifiedBy.specs`: the e2e, not the unit spec.
      manifest: new Set([E2E]),
    });
    expect(result.items).toEqual([
      { kind: 'part', id: 'R1', outcome: 'not_checked', codes: ['not_on_a_manifest'] },
      { kind: 'part', id: 'R2', outcome: 'clear' },
      { kind: 'part', id: 'R3', outcome: 'flagged', codes: ['requirement_spec_unnamed'] },
    ]);
    // Reported for the reviewer, never a finding code review refuses on (C11 is the missing spec).
    expect(result.findings).toEqual([]);
  });

  it('a named spec missing from the work is still the finding C11 refuses on', () => {
    const delivery = fromPlan(minimalPlan);
    if (delivery === null) throw new Error('no links');
    const result = requirementSpecsCheck.run(delivery, {
      lastPhase: true,
      pathExists: (path) => path !== E2E,
      manifest: new Set([E2E]),
    });
    expect(result.findings).toEqual([
      {
        rule: 'requirement_spec_missing',
        source: 'planner',
        missing: [{ requirementId: 'R2', path: E2E }],
      },
    ]);
  });

  it('a detailed design’s requirement without specs is not flagged (analysis, inspection)', () => {
    const result = requirementSpecsCheck.run(
      { source: 'detailed_design', links: [{ requirementId: 'R1', specs: [] }] },
      { lastPhase: true, pathExists: () => true, manifest: new Set() },
    );
    expect(result.items).toEqual([]);
  });
});
