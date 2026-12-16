// The plan-review coverage gate (design-stage req §13) — the last place a
// requirement can fall out of the pipeline unnoticed.
//
// The rule under test is asymmetric on purpose: a reviewer may still call a
// requirement out of scope, but only by naming it and giving a reason, which
// lands in the record. What they cannot do is approve without noticing.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/contract.js';
import type { PlanReviewGateContext } from '../../../src/change-requests/core/activities/plan-review/gate.js';
import { planReviewGateReason } from '../../../src/change-requests/core/activities/plan-review/gate.js';
import { nullPlanReviewPayload } from '../../../src/change-requests/core/activities/plan-review/null-payload.js';
import { renderPlanReviewDocs } from '../../../src/change-requests/core/activities/plan-review/renderers.js';
import { planReviewProtocol } from '../../../src/change-requests/core/activities/plan-review/review-protocol.js';
import type { SubmitPlanReviewInput } from '../../../src/change-requests/core/activities/plan-review/schema.js';
import { submitPlanReviewSchema } from '../../../src/change-requests/core/activities/plan-review/schema.js';
import type {
  ContractScenario,
  PriorOutputs,
} from '../../../src/change-requests/core/structured-contract/index.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { blockedReviewCompletionReasons } from '../../_helpers/completion-handoff.js';

function ctx(over: Partial<PlanReviewGateContext> = {}): PlanReviewGateContext {
  return {
    uncoveredRequirementIds: [],
    requirementIds: ['R1', 'R2', 'D1'],
    phaseIds: ['P1', 'P2'],
    // L1 unless a test says otherwise — the level the gate would tell a
    // review that runs outside a level-selecting gate.
    assuranceLevel: 1,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    attestation: { producers: [], pathExists: null },
    ...over,
  };
}

function payload(over: Partial<SubmitPlanReviewInput> = {}): SubmitPlanReviewInput {
  return submitPlanReviewSchema.parse({
    verdict: 'approve',
    comments: [],
    acceptedOutOfScope: [],
    ...over,
  });
}

describe('the schema', () => {
  it('requires a domain comment or prepared completion reason for revise at the gate', () => {
    const empty = submitPlanReviewSchema.parse({ verdict: 'revise' });
    expect(planReviewGateReason(empty, ctx())).toContain('requires a comment');
    expect(
      planReviewGateReason(empty, ctx({ completionReasons: blockedReviewCompletionReasons() })),
    ).toBeNull();
  });
});

describe('C3 — the coverage gate', () => {
  it('passes an approval when every requirement lands in a phase', () => {
    expect(planReviewGateReason(payload(), ctx())).toBeNull();
  });

  it('refuses an approval that would leave a requirement unbuilt', () => {
    const reason = planReviewGateReason(payload(), ctx({ uncoveredRequirementIds: ['R2', 'D1'] }));
    expect(reason).toMatch(/R2, D1/);
    expect(reason).toMatch(/nobody would build them/);
  });

  it('passes when every uncovered id is consciously accepted as out of scope', () => {
    const p = payload({
      acceptedOutOfScope: [{ id: 'R2', reason: 'Shipping it separately in CR-14.' }],
    });
    expect(planReviewGateReason(p, ctx({ uncoveredRequirementIds: ['R2'] }))).toBeNull();
  });

  it('still refuses when only SOME of the uncovered ids were accounted for', () => {
    const p = payload({ acceptedOutOfScope: [{ id: 'R2', reason: 'Later.' }] });
    const reason = planReviewGateReason(p, ctx({ uncoveredRequirementIds: ['R2', 'D1'] }));
    expect(reason).toMatch(/D1/);
    expect(reason).not.toMatch(/R2, D1/);
  });

  it('lets a revise through uncovered — the plan is going back to be re-sliced', () => {
    const p = payload({
      verdict: 'revise',
      comments: [{ id: 'c1', comment: ['Split P1.'], kind: 'must_fix' }],
    });
    expect(planReviewGateReason(p, ctx({ uncoveredRequirementIds: ['R2'] }))).toBeNull();
  });
});

describe('C1/C2 — out-of-scope acceptances have to be real', () => {
  it('rejects an acceptance naming a requirement that does not exist', () => {
    const p = payload({ acceptedOutOfScope: [{ id: 'R99', reason: 'Nope.' }] });
    expect(planReviewGateReason(p, ctx({ uncoveredRequirementIds: ['R99'] }))).toMatch(/R99/);
  });

  it('cannot check an acceptance when nothing upstream recorded a requirement set', () => {
    // The one membership rule (`unknownRequirementIds`): an unknown set skips
    // C1 — "we failed to look" is not evidence the id is invented. C2 and C3
    // still judge the acceptance against what planning left uncovered.
    const p = payload({ acceptedOutOfScope: [{ id: 'R9', reason: 'Later.' }] });
    expect(
      planReviewGateReason(p, ctx({ requirementIds: [], uncoveredRequirementIds: ['R9'] })),
    ).toBeNull();
  });

  it('rejects accepting a requirement some phase already covers', () => {
    const p = payload({ acceptedOutOfScope: [{ id: 'R1', reason: 'Out of scope.' }] });
    const reason = planReviewGateReason(p, ctx({ uncoveredRequirementIds: [] }));
    expect(reason).toMatch(/already covered by a phase/);
  });
});

describe('C4/C5 — comments', () => {
  it('allows a comment anchored to a declared phase', () => {
    const p = payload({
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P2', comment: ['Too big.'], kind: 'must_fix' }],
    });
    expect(planReviewGateReason(p, ctx())).toBeNull();
  });

  it('rejects a comment about a phase the plan never declared', () => {
    const p = payload({
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P9', comment: ['Too big.'], kind: 'must_fix' }],
    });
    expect(planReviewGateReason(p, ctx())).toMatch(/P9/);
  });

  // design-review-convergence 8.2: a plan's anchors are phases AND steps — a comment may point
  // at one step of a phase (`P2.S1`), the key the thread fold and the brief use.
  it('allows a comment anchored to a declared step, and anchors it as `<phase>.<step>`', () => {
    const p = payload({
      verdict: 'revise',
      comments: [
        { id: 'c1', phaseId: 'P2', stepId: 'S1', comment: ['No test.'], kind: 'must_fix' },
      ],
    });
    expect(planReviewGateReason(p, ctx({ stepIds: ['P2.S1'] }))).toBeNull();
    expect(planReviewProtocol.findingsOf(p).map((f) => f.anchor)).toEqual(['P2.S1']);
    const docs = renderPlanReviewDocs({ crNumber: 7, crSlug: 'x', crTitle: 'X', payload: p });
    expect(docs[0]?.content).toContain('**c1** (P2.S1)');
  });

  it('rejects a comment about a step the plan never declared, or a step with no phase', () => {
    const unknown = payload({
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P2', stepId: 'S9', comment: ['X.'], kind: 'must_fix' }],
    });
    expect(planReviewGateReason(unknown, ctx({ stepIds: ['P2.S1'] }))).toMatch(/P2\.S9/);
    const orphan = payload({
      verdict: 'revise',
      comments: [{ id: 'c1', stepId: 'S1', comment: ['X.'], kind: 'must_fix' }],
    });
    expect(planReviewGateReason(orphan, ctx({ stepIds: ['P2.S1'] }))).toMatch(/\(no phase\)\.S1/);
    // Not told the plan's steps (an older context): a step anchor is not checked.
    expect(planReviewGateReason(unknown, ctx())).toBeNull();
  });

  it('rejects two comments sharing an id', () => {
    const p = payload({
      verdict: 'revise',
      comments: [
        { id: 'c1', comment: ['A'], kind: 'must_fix' },
        { id: 'c1', comment: ['B'], kind: 'must_fix' },
      ],
    });
    expect(planReviewGateReason(p, ctx())).toMatch(/Duplicate comment id/);
  });
});

describe('renderers', () => {
  it('records what a human accepted as out of scope, and why', () => {
    const docs = renderPlanReviewDocs({
      crNumber: 7,
      crSlug: 'add-subtract',
      crTitle: 'Add subtract',
      payload: payload({
        acceptedOutOfScope: [{ id: 'R2', reason: 'Shipping separately in CR-14.' }],
      }),
    });
    expect(docs[0]?.relativePath).toBe(
      '_rogo/change-requests/CR-7-add-subtract/planning/review.md',
    );
    expect(docs[0]?.content).toContain('**R2** — Shipping separately in CR-14.');
  });

  it('says so plainly when nothing was left out', () => {
    const docs = renderPlanReviewDocs({
      crNumber: 7,
      crSlug: 'x',
      crTitle: 'X',
      payload: payload(),
    });
    expect(docs[0]?.content).toContain('None — every requirement lands in a phase.');
  });
});

describe('null payload', () => {
  const scenarios: ContractScenario[] = ['minimal', 'full'];

  it.each(scenarios)('%s parses and passes its own gate', (scenario) => {
    const canned = nullPlanReviewPayload(scenario);
    expect(submitPlanReviewSchema.safeParse(canned).success).toBe(true);
    expect(planReviewGateReason(canned, ctx())).toBeNull();
  });
});

// The coverage plan review's gate context reads off these prior outputs.
async function uncoveredFrom(priorOutputs: PriorOutputs): Promise<string[]> {
  const gateCtx = await planReviewContract.buildGateContext({
    worktreePath: '/nonexistent/worktree',
    crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
    changeRequestId: 'cr-1',
    activityRecordId: 'record-1',
    persister: new FakeArtifactPersister(createInMemoryStore()),
    phaseId: null,
    planPhaseId: null,
    stepParameters: { cycle: 1, assuranceLevel: 1 },
    priorOutputs,
  });
  return gateCtx.uncoveredRequirementIds;
}

// A plan record as stored, with `hoisted` beside its payload.
function storedPlan(hoisted: Record<string, unknown>): Record<string, unknown> {
  return {
    payload: { phases: [{ id: 'P1', steps: [] }] },
    ...hoisted,
  };
}

// Where coverage comes from (_plans/mvp-rework/08-planner.md): the planner hoists the requirements
// no phase covers; a plan from before the planner sliced has none, and the triage's still count.
describe('plan review reads coverage from the plan', () => {
  beforeEach(() => {
    registerDecisionMemory(new FakeDecisionMemory());
  });
  afterEach(() => {
    resetDecisionMemory();
  });

  it("reads the planner's hoist, over the triage's", async () => {
    expect(
      await uncoveredFrom({
        release_planner: storedPlan({ uncoveredRequirementIds: ['R2'] }),
        planning_triage: { payload: {}, uncoveredRequirementIds: ['R1', 'R2'] },
      }),
    ).toEqual(['R2']);
    expect(
      await uncoveredFrom({ release_planner: storedPlan({ uncoveredRequirementIds: [] }) }),
    ).toEqual([]);
  });

  it("falls back to the triage's for a plan stored before the planner hoisted it", async () => {
    expect(
      await uncoveredFrom({
        release_planner: storedPlan({}),
        planning_triage: { payload: {}, uncoveredRequirementIds: ['R1'] },
      }),
    ).toEqual(['R1']);
  });
});
