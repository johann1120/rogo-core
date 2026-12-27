// The `planning_triage@1` contract (design-stage activity doc §3): every gate
// rule P1–P6 with one accepting and one rejecting fixture, the rendered
// document in full (including the design-skipped banner and the
// uncovered-requirements variant), and the canned Null payloads asserted to
// pass their OWN schema and their OWN gate — a fake that skips the gate is an
// LSP violation, not a shortcut.

import type { SubmitPlanningTriageInput } from '@rogo/api-schemas';
import { submitPlanningTriageSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { PlanningTriageGateContext } from '../../../src/change-requests/core/activities/planning-triage/gate.js';
import { planningTriageGateReason } from '../../../src/change-requests/core/activities/planning-triage/gate.js';
import { planningTriageContract } from '../../../src/change-requests/core/activities/planning-triage/index.js';
import { nullPlanningTriagePayload } from '../../../src/change-requests/core/activities/planning-triage/null-payload.js';
import { renderPlanningTriageDocs } from '../../../src/change-requests/core/activities/planning-triage/renderers.js';
import type { ContractScenario } from '../../../src/change-requests/core/structured-contract/index.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// Planning triage never reads its own record; the input shape still names one.
const PERSISTER = new FakeArtifactPersister(createInMemoryStore());

// ── fixtures ───────────────────────────────────────────────────────────────

function ctx(overrides: Partial<PlanningTriageGateContext> = {}): PlanningTriageGateContext {
  return {
    requirementIds: ['R1', 'R2', 'D1'],
    designWasSkipped: false,
    riskIds: ['RISK-1', 'RISK-2'],
    planningConditions: [],
    ...overrides,
  };
}

function payload(overrides: Partial<SubmitPlanningTriageInput> = {}): SubmitPlanningTriageInput {
  return {
    request: { restated: ['Add a second arithmetic operation to the sample library.'] },
    designWasSkipped: false,
    phases: [
      {
        id: 'P1',
        goal: 'Add the operation end to end.',
        satisfies: ['R1'],
        after: [],
        riskiestPart: 'Keeping the printed output byte-identical.',
        beyondCode: ['Update the library README.'],
        revisitsRisks: ['RISK-1'],
        addressesConditions: [],
      },
      {
        id: 'P2',
        goal: 'Harden the derived input handling.',
        satisfies: ['D1'],
        after: [{ phaseId: 'P1', why: 'The operation must exist first.' }],
        beyondCode: [],
        revisitsRisks: [],
        addressesConditions: [],
      },
    ],
    thinnestSlice: { phaseId: 'P1', why: ['It exercises the whole path.'] },
    carriedQuestions: [
      { question: 'Should it appear in the summary?', owner: 'requester', blocking: false },
    ],
    ...overrides,
  };
}

// A phase with every list defaulted — keeps the rule fixtures to the one
// field each rule is about.
function phase(
  overrides: Partial<SubmitPlanningTriageInput['phases'][number]> & { id: string },
): SubmitPlanningTriageInput['phases'][number] {
  return {
    goal: 'Do the work.',
    satisfies: ['R1'],
    after: [],
    beyondCode: [],
    revisitsRisks: [],
    addressesConditions: [],
    ...overrides,
  };
}

// ── P1 satisfies grounded ──────────────────────────────────────────────────

describe('gate P1 — satisfies grounded', () => {
  it('cannot check ids when nothing upstream recorded a requirement set', () => {
    // A degraded intake, or a pipeline running without one. "We failed to
    // look" is not evidence a phase invented its justification.
    expect(planningTriageGateReason(payload(), ctx({ requirementIds: [] }))).toBeNull();
  });

  it('allows phases whose satisfies ids all exist', () => {
    expect(planningTriageGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a phase satisfying a requirement nobody wrote', () => {
    const bad = payload({
      phases: [phase({ id: 'P1' }), phase({ id: 'P2', satisfies: ['R9', 'D7'] })],
    });
    const reason = planningTriageGateReason(bad, ctx());
    expect(reason).toContain('Phase P2 satisfies requirement id(s) that do not exist: R9, D7');
    expect(reason).toContain('R1, R2, D1');
    expect(reason).toContain('re-submit');
  });
});

// ── P2 thinnest slice is first ─────────────────────────────────────────────

describe('gate P2 — thinnest slice is first and depends on nothing', () => {
  it('allows the first phase named as the thinnest slice with no after', () => {
    expect(planningTriageGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a thinnest slice that is not the first phase', () => {
    const bad = payload({ thinnestSlice: { phaseId: 'P2', why: ['it feels smaller'] } });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      'thinnestSlice names P2, but the first phase is P1',
    );
  });

  it('rejects a first phase that waits on another phase', () => {
    const bad = payload({
      phases: [
        phase({ id: 'P1', after: [{ phaseId: 'P2', why: 'schema first' }] }),
        phase({ id: 'P2' }),
      ],
    });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      'The first phase P1 waits on P2 — the thinnest end-to-end slice cannot depend on anything',
    );
  });
});

// ── P3 ordering valid ──────────────────────────────────────────────────────

describe('gate P3 — ordering valid', () => {
  it('allows a one-way ordering over unique ids', () => {
    expect(planningTriageGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects duplicate phase ids', () => {
    const bad = payload({ phases: [phase({ id: 'P1' }), phase({ id: 'P1' })] });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      'Phase ids must be unique — duplicated: P1',
    );
  });

  it('rejects an after target that was never declared', () => {
    const bad = payload({
      phases: [phase({ id: 'P1' }), phase({ id: 'P2', after: [{ phaseId: 'P9', why: 'x' }] })],
    });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      'Phase P2 waits on phase id(s) that were never declared: P9',
    );
  });

  it('rejects a phase following itself', () => {
    const bad = payload({
      phases: [phase({ id: 'P1' }), phase({ id: 'P2', after: [{ phaseId: 'P2', why: 'x' }] })],
    });
    expect(planningTriageGateReason(bad, ctx())).toContain('Phase P2 lists itself in after');
  });

  it('rejects a cycle in the after graph', () => {
    const bad = payload({
      phases: [
        phase({ id: 'P1' }),
        phase({ id: 'P2', after: [{ phaseId: 'P3', why: 'x' }] }),
        phase({ id: 'P3', after: [{ phaseId: 'P2', why: 'y' }] }),
      ],
    });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      'The phase ordering contains a cycle: P2 → P3 → P2',
    );
  });
});

// ── P4 told, not inferred ──────────────────────────────────────────────────

describe('gate P4 — told, not inferred', () => {
  it('allows the echo that matches what the router told planning', () => {
    const skipped = payload({
      designWasSkipped: true,
      phases: [phase({ id: 'P1' })],
      thinnestSlice: { phaseId: 'P1', why: ['single slice'] },
    });
    expect(
      planningTriageGateReason(skipped, ctx({ designWasSkipped: true, riskIds: [] })),
    ).toBeNull();
  });

  it('rejects a claimed design that never ran', () => {
    const bad = payload({
      phases: [phase({ id: 'P1' })],
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    expect(planningTriageGateReason(bad, ctx({ designWasSkipped: true, riskIds: [] }))).toContain(
      'designWasSkipped is false, but no design ran for this CR',
    );
  });

  it('rejects ignoring a design that did run', () => {
    const bad = payload({ designWasSkipped: true });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      'designWasSkipped is true, but a design DID run for this CR',
    );
  });
});

// ── P5 risk refs real ──────────────────────────────────────────────────────

describe('gate P5 — risk refs real', () => {
  it('cannot check refs when a design ran but registered no risks', () => {
    // An interactive design, or one predating the structured contract.
    const p = payload({
      phases: [phase({ id: 'P1', revisitsRisks: ['RISK-1'] })],
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    expect(planningTriageGateReason(p, ctx({ designWasSkipped: false, riskIds: [] }))).toBeNull();
  });

  it('allows a phase revisiting a registered risk', () => {
    expect(planningTriageGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a risk id the register does not carry', () => {
    const bad = payload({
      phases: [phase({ id: 'P1', revisitsRisks: ['RISK-9'] })],
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    expect(planningTriageGateReason(bad, ctx())).toContain(
      "Phase P1 revisits risk id(s) that are not in the design's risk register: RISK-9",
    );
  });

  it('rejects any risk reference when no design ran', () => {
    const bad = payload({
      designWasSkipped: true,
      phases: [phase({ id: 'P1', revisitsRisks: ['RISK-1'] })],
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    expect(planningTriageGateReason(bad, ctx({ designWasSkipped: true, riskIds: [] }))).toContain(
      'no design ran, so there is no risk register to revisit',
    );
  });
});

// ── P6 planning conditions placed ──────────────────────────────────────────

describe('gate P6 — planning conditions placed', () => {
  const conditions = [
    { id: 'cond-1', condition: 'Name the migration rollback.' },
    { id: 'cond-2', condition: 'State the rollout order.' },
  ];

  it('allows every planning condition landing in a phase', () => {
    const ok = payload({
      phases: [
        phase({ id: 'P1', addressesConditions: ['cond-1'] }),
        phase({
          id: 'P2',
          satisfies: ['D1'],
          after: [{ phaseId: 'P1', why: 'order' }],
          addressesConditions: ['cond-2'],
        }),
      ],
    });
    expect(planningTriageGateReason(ok, ctx({ planningConditions: conditions }))).toBeNull();
  });

  it('is a no-op when the review raised no planning conditions', () => {
    expect(planningTriageGateReason(payload(), ctx())).toBeNull();
  });

  it('rejects a condition no phase discharges', () => {
    const bad = payload({
      phases: [phase({ id: 'P1', addressesConditions: ['cond-1'] })],
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    expect(planningTriageGateReason(bad, ctx({ planningConditions: conditions }))).toContain(
      'Review condition(s) cond-2 are checked at planning and land in no phase',
    );
  });

  it('rejects a phase claiming a condition the review never raised', () => {
    const bad = payload({
      phases: [phase({ id: 'P1', addressesConditions: ['cond-1', 'cond-9'] })],
      thinnestSlice: { phaseId: 'P1', why: ['x'] },
    });
    const onlyFirst = conditions.slice(0, 1);
    expect(planningTriageGateReason(bad, ctx({ planningConditions: onlyFirst }))).toContain(
      'Phase P1 addresses condition id(s) the review never raised: cond-9',
    );
  });
});

// ── renderer ───────────────────────────────────────────────────────────────

const RENDER_BASE = {
  crNumber: 12,
  crSlug: 'arithmetic-op',
  crTitle: 'Add a second arithmetic operation',
};

describe('renderPlanningTriageDocs', () => {
  it('renders one planning/triage.md artifact', () => {
    const [doc] = renderPlanningTriageDocs({
      ...RENDER_BASE,
      payload: payload(),
      uncoveredRequirementIds: [],
    });
    expect(doc?.relativePath).toBe('_rogo/change-requests/CR-12-arithmetic-op/planning/triage.md');
    expect(doc?.artifactType).toBe('planning_triage_doc');
  });

  it('renders the full document — phases as sections, coverage clean, questions listed', () => {
    const [doc] = renderPlanningTriageDocs({
      ...RENDER_BASE,
      payload: payload(),
      uncoveredRequirementIds: [],
    });
    expect(doc?.content).toBe(`# Planning triage — CR-12 Add a second arithmetic operation

## Request

- Add a second arithmetic operation to the sample library.

## P1 — Add the operation end to end.

**Thinnest end-to-end slice** — It exercises the whole path.

satisfies: R1
riskiest part: Keeping the printed output byte-identical.
beyond code:
- Update the library README.
revisits risks: RISK-1

## P2 — Harden the derived input handling.

satisfies: D1
after: P1 (The operation must exist first.)

## Coverage

All requirements land in a phase.

## Carried questions

- Should it appear in the summary?
  - owner: requester
`);
  });

  it('renders the design-skipped banner and the uncovered-requirements coverage line', () => {
    const [doc] = renderPlanningTriageDocs({
      ...RENDER_BASE,
      payload: payload({
        designWasSkipped: true,
        phases: [phase({ id: 'P1', addressesConditions: ['cond-1'] })],
        thinnestSlice: { phaseId: 'P1', why: ['A single-file fix is already the thinnest slice.'] },
        carriedQuestions: [],
      }),
      uncoveredRequirementIds: ['R2', 'D1'],
    });
    expect(doc?.content).toBe(`# Planning triage — CR-12 Add a second arithmetic operation

## Request

- Add a second arithmetic operation to the sample library.

> **No design ran for this CR** (told by the router). Phases are sliced from the requirements alone.

## P1 — Do the work.

**Thinnest end-to-end slice** — A single-file fix is already the thinnest slice.

satisfies: R1
addresses conditions: cond-1

## Coverage

Not yet covered by any phase: R2, D1 — plan review will demand coverage.

## Carried questions

None survived the design boundary.
`);
  });

  it('names the requirements no phase covers', () => {
    const [doc] = renderPlanningTriageDocs({
      ...RENDER_BASE,
      payload: payload(),
      uncoveredRequirementIds: ['R2', 'D1'],
    });
    expect(doc?.content).toContain('R2, D1');
  });

  it('marks a blocking carried question', () => {
    const [doc] = renderPlanningTriageDocs({
      ...RENDER_BASE,
      payload: payload({
        carriedQuestions: [
          { question: 'Which rollout window?', owner: 'operator', blocking: true },
        ],
      }),
      uncoveredRequirementIds: [],
    });
    expect(doc?.content).toContain('  - owner: operator · **blocking**');
  });
});

// ── null payloads (conventions L) ──────────────────────────────────────────

// The context each hermetic scenario runs against: both carry the Null design
// payload's derived requirement and registered risk — a design always ran.
function scenarioContext(scenario: ContractScenario): PlanningTriageGateContext {
  switch (scenario) {
    case 'minimal': {
      return {
        requirementIds: ['R1'],
        designWasSkipped: false,
        riskIds: ['RISK-1'],
        planningConditions: [],
      };
    }
    // The reviewer's scenario, which a contract that does not declare it runs as `full`.
    case 'dispute':
    case 'fix':
    case 'full': {
      return {
        requirementIds: ['R1', 'D1'],
        designWasSkipped: false,
        riskIds: ['RISK-1'],
        planningConditions: [],
      };
    }
  }
}

describe('null payloads pass their own schema and their own gate', () => {
  for (const scenario of planningTriageContract.scenarios) {
    it(`${scenario}: parses and passes the real gate`, () => {
      const ctx = scenarioContext(scenario);
      const canned = nullPlanningTriagePayload(scenario, ctx);
      const parsed = submitPlanningTriageSchema.safeParse(canned);
      expect(parsed.success).toBe(true);
      if (!parsed.success) return;
      expect(planningTriageGateReason(parsed.data, ctx)).toBeNull();
      // Every requirement the world knows is in SOME phase — the canned plan
      // review approves on exactly that, whatever the intake recorded.
      const covered = new Set(parsed.data.phases.flatMap((p) => p.satisfies));
      for (const id of ctx.requirementIds) expect(covered.has(id), id).toBe(true);
    });

    it(`${scenario}: covers R-ids a real intake recorded, not just the canned D-ids`, () => {
      const ctx = { ...scenarioContext(scenario), requirementIds: ['R1', 'R2', 'D1'] };
      const canned = nullPlanningTriagePayload(scenario, ctx);
      expect(planningTriageGateReason(submitPlanningTriageSchema.parse(canned), ctx)).toBeNull();
      const covered = new Set(canned.phases.flatMap((p) => p.satisfies));
      expect([...covered].toSorted((a, b) => a.localeCompare(b))).toEqual(['D1', 'R1', 'R2']);
    });
  }

  it('declares both depth scenarios', () => {
    expect(planningTriageContract.scenarios).toEqual(['minimal', 'full']);
  });
});

// ── contract surface ───────────────────────────────────────────────────────

describe('planningTriageContract', () => {
  it('registers the documented ids and a read-only tool policy', () => {
    expect(planningTriageContract.id).toBe('planning_triage@1');
    expect(planningTriageContract.activityType).toBe('planning_triage');
    expect(planningTriageContract.serverName).toBe('rogo_planning_triage');
    expect(planningTriageContract.submitTool).toBe('submit_planning_triage');
    expect(planningTriageContract.allowedTools).toContain(
      'mcp__rogo_planning_triage__submit_planning_triage',
    );
    expect(planningTriageContract.disallowedTools).toContain('Write');
  });

  it('builds the gate context from prior outputs and the told design flag', async () => {
    const built = await planningTriageContract.buildGateContext({
      worktreePath: '/worktrees/cr-12',
      crDocsDir: '/worktrees/cr-12/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-12',
      activityRecordId: 'rec-1',
      persister: PERSISTER,
      priorOutputs: {
        request_intake: { submitted: { requirements: [{ id: 'R1' }, { id: 'R2' }] } },
        solution_architect: {
          payload: { derivedRequirements: [{ id: 'D1' }], risks: [{ id: 'RISK-1' }] },
        },
        design_review_l1: {
          structuredVerdict: {
            conditions: [
              { id: 'cond-1', condition: 'Name the rollback.', checkAt: 'planning' },
              { id: 'cond-2', condition: 'Re-check the budget.', checkAt: 'final_review' },
            ],
          },
        },
      },
      phaseId: null,
      planPhaseId: null,
      stepParameters: { designWasSkipped: false },
    });
    expect(built).toEqual({
      requirementIds: ['R1', 'R2', 'D1'],
      designWasSkipped: false,
      riskIds: ['RISK-1'],
      planningConditions: [{ id: 'cond-1', condition: 'Name the rollback.' }],
    });
  });

  it('ignores the design output entirely when the router says design was skipped', async () => {
    const built = await planningTriageContract.buildGateContext({
      worktreePath: '/worktrees/cr-12',
      crDocsDir: '/worktrees/cr-12/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-12',
      activityRecordId: 'rec-1',
      persister: PERSISTER,
      priorOutputs: {
        request_intake: { submitted: { requirements: [{ id: 'R1' }] } },
        solution_architect: {
          payload: { derivedRequirements: [{ id: 'D1' }], risks: [{ id: 'RISK-1' }] },
        },
      },
      phaseId: null,
      planPhaseId: null,
      stepParameters: { designWasSkipped: true },
    });
    expect(built).toEqual({
      requirementIds: ['R1'],
      designWasSkipped: true,
      riskIds: [],
      planningConditions: [],
    });
  });

  it('fails loud when the workflow never told planning whether design ran', async () => {
    await expect(
      planningTriageContract.buildGateContext({
        worktreePath: '/worktrees/cr-12',
        crDocsDir: '/worktrees/cr-12/_rogo/change-requests/CR-1-x',
        changeRequestId: 'cr-12',
        activityRecordId: 'rec-1',
        persister: PERSISTER,
        priorOutputs: { request_intake: { submitted: { requirements: [{ id: 'R1' }] } } },
        phaseId: null,
        planPhaseId: null,
        stepParameters: {},
      }),
    ).rejects.toThrow('requires stepParameters.designWasSkipped');
  });

  it('computes the uncovered requirement ids in toOutput, never in the payload', () => {
    const output = planningTriageContract.toOutput(payload(), ctx());
    expect(output.shape).toBe('structured');
    expect(output.contractId).toBe('planning_triage@1');
    expect(output.documents).toEqual([]);
    expect(output['uncoveredRequirementIds']).toEqual(['R2']);
    expect(output.summary).toContain('2 phase(s)');
    expect(output.summary).toContain('uncovered: R2');
  });

  it('renders through the contract seam', () => {
    const artifacts = planningTriageContract.render(
      payload(),
      { ...RENDER_BASE, degraded: false, today: '2026-08-24' },
      ctx(),
    );
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.relativePath).toBe(
      '_rogo/change-requests/CR-12-arithmetic-op/planning/triage.md',
    );
  });
});
