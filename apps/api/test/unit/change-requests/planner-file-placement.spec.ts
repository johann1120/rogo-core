// The planner places the detailed design's files (_plans/mvp-rework/08-planner.md, sub-step 3):
// the design's file list and its non-file work as the planner reads them (`design-files.ts`), the
// placement rules (`design_file_unplaced`, `file_outside_design`), the work beyond code switching
// on the TOLD flag, the brief, the canned plan, the told flag on a revise, the untold planner on
// a frozen pre-08 table through the gatherer, and planning conditions qualified by their reviewer.

import { readDoerDelivery, submitReleasePlanSchema } from '@rogo/api-schemas';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { AgentConfig } from '../../../src/agent-execution/core/domain/agent.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { triageBeyondCode } from '../../../src/change-requests/core/activities/release-plan/beyond-code.js';
import { renderReleasePlanBrief } from '../../../src/change-requests/core/activities/release-plan/brief.js';
import { releasePlanner } from '../../../src/change-requests/core/activities/release-plan/definition.js';
import {
  cutAtWord,
  designBeyondCode,
  designFileList,
} from '../../../src/change-requests/core/activities/release-plan/design-files.js';
import type { ReleasePlanGateContext } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanGateReason } from '../../../src/change-requests/core/activities/release-plan/gate.js';
import { releasePlanContract } from '../../../src/change-requests/core/activities/release-plan/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import type { SubmitReleasePlanInput } from '../../../src/change-requests/core/activities/release-plan/schema.js';
import { RELEASE_PLAN_CONTRACT_ID } from '../../../src/change-requests/core/activities/release-plan/tools.js';
import { getContextGatherer } from '../../../src/change-requests/core/ports/ContextGatherer.port.js';
import { getPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { GateDelivery } from '../../../src/change-requests/core/review-protocol/deliveries.js';
import type { FailedEntry } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { reviseBaseOf } from '../../../src/change-requests/core/review-protocol/revise-run.js';
import type {
  GateContextInput,
  PriorOutputs,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { contractPromptBrief } from '../../../src/change-requests/core/structured-contract/index.js';
import { priorOutputSectionText } from '../../../src/change-requests/infrastructure/agents/execution/prior-output-prompt.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import type { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { detailedDesignPrior } from '../../_helpers/detailed-design-record.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../../integration/_setup.js';

beforeAll(() => {
  registerActivityContracts();
});

// ── the world ───────────────────────────────────────────────────────────────

const DESIGN = detailedDesignPrior({
  files: [
    { path: 'src/billing/charge.ts', status: 'existing', areas: ['billing'] },
    { path: 'src/billing/charge.spec.ts', status: 'new', areas: ['billing'] },
    { path: './src/billing/legacy.ts', status: 'removed', areas: ['billing'] },
    { path: 'src/billing/charge.ts', status: 'existing', areas: ['billing'] },
  ],
  otherArtifacts: [
    {
      kind: 'setting',
      name: 'billing.maxCharge',
      change: ['A new limit on one charge, read at the charge.', 'Defaults to 10 000.'],
      components: ['P1'],
      areas: ['billing'],
    },
    { kind: 'doc', name: 'README', change: ['Name the new limit.'], components: ['P2'] },
  ],
});

const TRIAGE = {
  payload: { phases: [{ id: 'P1', beyondCode: ['Rollout note: the limit ships off.'] }] },
};

const DESIGN_PATHS = [
  'src/billing/charge.ts',
  'src/billing/charge.spec.ts',
  'src/billing/legacy.ts',
];

function told(over: Partial<ReleasePlanGateContext> = {}): ReleasePlanGateContext {
  const prior = { detailed_design: DESIGN };
  return {
    requirementIds: ['R1'],
    detailedDesignTold: true,
    designFiles: designFileList(prior),
    beyondCodeList: designBeyondCode(prior),
    beyondCodeSource: 'detailed_design',
    riskIds: [],
    planningConditions: [],
    listing: null,
    documents: { profile: null, pathExists: null, acceptedDecisionIds: [] },
    ...over,
  };
}

type Phase = SubmitReleasePlanInput['phases'][number];

// One phase over `paths` (each `existing`), one step naming them all, carrying every listed entry.
function onePhase(paths: string[], over: Partial<Phase> = {}): SubmitReleasePlanInput {
  const listed = designBeyondCode({ detailed_design: DESIGN }).map((entry) => entry.text);
  return {
    summary: ['Cap a charge.'],
    phases: [
      {
        id: 'P1',
        title: 'Cap a charge',
        delivers: ['A charge over the limit is refused.'],
        files: paths.map((path) => ({ path, status: 'existing' as const })),
        after: [],
        beyondCode: listed,
        createsFunctionalAreas: [],
        satisfies: ['R1'],
        steps: [
          {
            id: 'S1',
            title: 'Cap the charge',
            does: ['Read the limit at the charge and refuse over it.'],
            files: [...paths],
            doneMeans: ['The spec shows a charge over the limit refused.'],
            after: [],
          },
        ],
        ...over,
      },
    ],
    documentConformance: [],
  };
}

// ── helpers the cases share ─────────────────────────────────────────────────

function input(
  stepParameters: Record<string, unknown>,
  priorOutputs: PriorOutputs,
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
    priorOutputs,
    ...(revise !== undefined && { revise }),
  };
}

function delivery(
  id: string,
  inputData: Record<string, unknown>,
  outputData: Record<string, unknown>,
) {
  const at = new Date('2026-10-18T00:00:00.000Z');
  return {
    record: {
      id,
      activityType: 'release_planner',
      status: 'success',
      inputData,
      outputData,
      completedAt: at,
      createdAt: at,
    },
    payload: onePhase(DESIGN_PATHS),
    entry: { side: 'doer' },
  } as unknown as Pick<GateDelivery, 'record' | 'payload' | 'entry'>;
}

function cannedCtx(paths: string[]): ReleasePlanGateContext {
  const prior = {
    detailed_design: detailedDesignPrior({ files: paths.map((path) => ({ path })) }),
  };
  return told({ designFiles: designFileList(prior), beyondCodeList: designBeyondCode(prior) });
}

const verdict = (condition: string) => ({
  structuredVerdict: {
    conditions: [
      { id: 'cond-1', condition, checkAt: 'planning' },
      { id: 'cond-2', condition: 'Not for planning.', checkAt: 'final_review' },
    ],
  },
});

// ── what the planner reads ──────────────────────────────────────────────────

describe('the detailed design, as the planner reads it', () => {
  it('lists each file once, by its repo path, a removed file placed as existing', () => {
    expect(designFileList({ detailed_design: DESIGN })).toEqual([
      {
        path: 'src/billing/charge.ts',
        status: 'existing',
        designStatus: 'existing',
        areas: ['billing'],
      },
      {
        path: 'src/billing/charge.spec.ts',
        status: 'new',
        designStatus: 'new',
        areas: ['billing'],
      },
      {
        path: 'src/billing/legacy.ts',
        status: 'existing',
        designStatus: 'removed',
        areas: ['billing'],
      },
    ]);
    expect(designFileList({})).toEqual([]);
  });

  it('numbers the non-file work: kind, name and the first change, with its components and areas', () => {
    expect(designBeyondCode({ detailed_design: DESIGN })).toEqual([
      {
        id: 'BC1',
        text: 'setting: billing.maxCharge — A new limit on one charge, read at the charge.',
        hint: 'P1, billing',
      },
      { id: 'BC2', text: 'doc: README — Name the new limit.', hint: 'P2' },
    ]);
    expect(designBeyondCode({})).toEqual([]);
  });

  it('cuts an entry to the stored cap at a word', () => {
    const long = detailedDesignPrior({
      files: [{ path: 'src/a.ts' }],
      otherArtifacts: [{ kind: 'other', name: 'backfill', change: ['word '.repeat(60)] }],
    });
    const [entry] = designBeyondCode({ detailed_design: long });
    expect(entry?.text.length).toBeLessThanOrEqual(200);
    expect(entry?.text).toMatch(/^other: backfill — (word )*word$/);
    expect(cutAtWord('abc def ghi', 9)).toBe('abc def');
    expect(cutAtWord('abcdefghij', 4)).toBe('abcd');
  });
});

// ── the placement rules ─────────────────────────────────────────────────────

describe('placement, told', () => {
  it('accepts a plan that places every design file', () => {
    expect(releasePlanGateReason(onePhase(DESIGN_PATHS), told())).toBeNull();
  });

  it('refuses a design file no phase places — design_file_unplaced', () => {
    const reason = releasePlanGateReason(onePhase(DESIGN_PATHS.slice(0, 2)), told());
    expect(reason).toBe(
      "The detailed design lists src/billing/legacy.ts and no phase places it. Every file on the detailed design's list lands in a phase: add each to the files of the phase that changes it, with a step that names it, then re-submit.",
    );
  });

  it('refuses a path off the list without its reason — file_outside_design', () => {
    const reason = releasePlanGateReason(
      onePhase([...DESIGN_PATHS, 'src/billing/extra.ts']),
      told(),
    );
    expect(reason).toBe(
      "Not on the detailed design's file list: phase P1 names src/billing/extra.ts. Use the design's paths; a phase that must change a file the design did not list says why in that file's notInDesignReason, which plan review reads. Then re-submit.",
    );
  });

  it('accepts a path off the list that says why', () => {
    const plan = onePhase(DESIGN_PATHS);
    const [phase] = plan.phases;
    if (phase === undefined) throw new Error('no phase');
    phase.files.push({
      path: 'src/billing/extra.ts',
      status: 'new',
      notInDesignReason: 'The limit needs a constant the design did not name.',
    });
    phase.steps[0]?.files.push('src/billing/extra.ts');
    expect(releasePlanGateReason(plan, told())).toBeNull();
  });

  it('refuses a listed entry of work beyond code no phase carries', () => {
    const reason = releasePlanGateReason(onePhase(DESIGN_PATHS, { beyondCode: [] }), told());
    expect(reason).toBe(
      'The detailed design named work beyond code — BC1, BC2 — that no phase carries. Put each entry, by id, in the phase that owns the work, then re-submit.',
    );
  });

  it('compares paths as the worktree keys them', () => {
    expect(
      releasePlanGateReason(
        onePhase([
          './src/billing/charge.ts',
          'src/billing/charge.spec.ts',
          'src/billing/legacy.ts',
        ]),
        told(),
      ),
    ).toBeNull();
  });

  it('asks nothing of a design that listed no file', () => {
    const plan = onePhase(['docs/limits.md'], { beyondCode: [] });
    expect(releasePlanGateReason(plan, told({ designFiles: [], beyondCodeList: [] }))).toMatch(
      /not on the detailed design's file list: phase P1 names docs\/limits\.md/i,
    );
    const reasoned = onePhase(['docs/limits.md'], { beyondCode: [] });
    const [phase] = reasoned.phases;
    if (phase?.files[0] !== undefined) phase.files[0].notInDesignReason = 'A docs-only change.';
    expect(
      releasePlanGateReason(reasoned, told({ designFiles: [], beyondCodeList: [] })),
    ).toBeNull();
  });
});

// ── told or not: the gate context ──────────────────────────────────────────

describe('the told flag', () => {
  beforeEach(() => {
    registerDecisionMemory(new FakeDecisionMemory());
  });
  afterEach(() => {
    resetDecisionMemory();
  });

  const BOTH = { detailed_design: DESIGN, planning_triage: TRIAGE };

  it('told: the detailed design’s list, and the placement rules run', async () => {
    const ctx = await releasePlanContract.buildGateContext(input({ detailedDesign: true }, BOTH));
    expect(ctx.detailedDesignTold).toBe(true);
    expect(ctx.beyondCodeSource).toBe('detailed_design');
    expect(ctx.beyondCodeList.map((entry) => entry.text)).toEqual(
      designBeyondCode(BOTH).map((entry) => entry.text),
    );
    expect(releasePlanGateReason(onePhase(DESIGN_PATHS.slice(0, 1)), ctx)).toMatch(
      /no phase places them/,
    );
  });

  it('untold (a frozen pre-08 table): no placement rule, the work beyond code is the triage’s', async () => {
    const ctx = await releasePlanContract.buildGateContext(input({}, BOTH));
    expect(ctx.detailedDesignTold).toBe(false);
    expect(ctx.beyondCodeSource).toBe('planning_triage');
    expect(ctx.beyondCodeList).toEqual(triageBeyondCode(BOTH));
    const plan = onePhase(['src/anything.ts', 'src/anything.spec.ts'], {
      beyondCode: ['Rollout note: the limit ships off.'],
    });
    expect(releasePlanGateReason(plan, ctx)).toBeNull();
  });

  it('stamps what it was told on its output, and nothing when untold', async () => {
    const toldCtx = await releasePlanContract.buildGateContext(
      input({ detailedDesign: true }, BOTH),
    );
    expect(
      readDoerDelivery(releasePlanContract.toOutput(onePhase(DESIGN_PATHS), toldCtx)).forWorkflow
        .toldParameters,
    ).toEqual({ detailedDesign: true });
    const untold = await releasePlanContract.buildGateContext(input({}, BOTH));
    expect(
      readDoerDelivery(releasePlanContract.toOutput(onePhase(DESIGN_PATHS), untold)).forWorkflow,
    ).not.toHaveProperty('toldParameters');
  });

  // A revise turn is handed no row parameters (only the gate's `cycle`): the base it edits says
  // what it was told — on its record's parameters on cycle 2, on its stamped output on cycle 3.
  const FAILED: FailedEntry[] = [
    {
      id: 'reviewer:release_planner:rule.x#1',
      kind: 'dispute',
      reviewer: 'plan_review_l1',
      producer: 'release_planner',
      obligationId: 'rule.x#1',
      anchor: 'P1',
      text: 'P1 misses a case.',
    } as unknown as FailedEntry,
  ];

  async function reviseCtx(base: ReturnType<typeof delivery>, cycle: number) {
    const revise = reviseBaseOf({
      activityType: 'release_planner',
      activityRecordId: 'record-revise',
      records: [],
      deliveries: [base],
      failedList: FAILED,
    });
    return await releasePlanContract.buildGateContext(input({ cycle }, BOTH, revise));
  }

  it('a cycle-2 revise of a told plan is told, and stamps it again', async () => {
    const first = delivery(
      'record-1',
      { parameters: { detailedDesign: true } },
      { shape: 'structured', payload: onePhase(DESIGN_PATHS) },
    );
    const ctx = await reviseCtx(first, 2);
    expect(ctx.detailedDesignTold).toBe(true);
    expect(ctx.beyondCodeSource).toBe('detailed_design');
    expect(releasePlanGateReason(onePhase(DESIGN_PATHS.slice(0, 2)), ctx)).toMatch(
      /design_file_unplaced|no phase places it/,
    );
    const output = releasePlanContract.toOutput(onePhase(DESIGN_PATHS), ctx);
    expect(readDoerDelivery(output).forWorkflow.toldParameters).toEqual({ detailedDesign: true });

    // Cycle 3: its base is the cycle-2 revise, whose record carries only `cycle`.
    const second = delivery('record-2', { parameters: { cycle: 2 } }, { ...output });
    const third = await reviseCtx(second, 3);
    expect(third.detailedDesignTold).toBe(true);
    expect(third.revise?.baseParameters).toEqual({ detailedDesign: true });
  });

  it('a revise of an untold plan stays untold, and its base carries no cycle', async () => {
    const base = delivery('record-1', { parameters: { cycle: 1 } }, { shape: 'structured' });
    const ctx = await reviseCtx(base, 2);
    expect(ctx.detailedDesignTold).toBe(false);
    expect(ctx.revise?.baseParameters).toBeUndefined();
  });
});

// ── the brief ───────────────────────────────────────────────────────────────

describe('the planner is told the list', () => {
  it('told: every design file with its status and areas, then the detailed design’s work', () => {
    const brief = renderReleasePlanBrief(
      { detailed_design: DESIGN },
      { activityType: 'release_planner', stepParameters: { detailedDesign: true } },
    );
    expect(brief).toContain("## The detailed design's files — every one lands in a phase");
    expect(brief).toContain('- `src/billing/charge.ts` (existing) — billing');
    expect(brief).toContain('- `src/billing/charge.spec.ts` (new) — billing');
    expect(brief).toContain(
      '- `src/billing/legacy.ts` (existing (removed by the change)) — billing',
    );
    expect(brief).toContain("## Work beyond code — the detailed design's list");
    expect(brief).toContain(
      '- `BC1` — setting: billing.maxCharge — A new limit on one charge, read at the charge. (P1, billing)',
    );
    expect(brief).not.toContain('planning triage');
  });

  it('untold: the triage’s list and no file list — the brief the old table had', () => {
    const prior = { detailed_design: DESIGN, planning_triage: TRIAGE };
    const brief = renderReleasePlanBrief(prior, {
      activityType: 'release_planner',
      stepParameters: {},
    });
    expect(brief).toContain("## Work beyond code — the planning triage's list");
    expect(brief).not.toContain("detailed design's files");
    expect(
      contractPromptBrief(RELEASE_PLAN_CONTRACT_ID, prior, {
        activityType: 'release_planner',
        stepParameters: {},
      }),
    ).toBe(brief);
  });

  it('a revise run, handed only its cycle, reads a table without a triage as told', () => {
    const brief = renderReleasePlanBrief(
      { detailed_design: DESIGN },
      { activityType: 'release_planner', stepParameters: { cycle: 2 } },
    );
    expect(brief).toContain("## The detailed design's files — every one lands in a phase");
  });
});

// ── the canned plan ─────────────────────────────────────────────────────────

describe('the Null plan places every design file', () => {
  it.each([
    ['one design file', ['README.md']],
    [
      'five design files',
      ['src/P1.ts', 'src/P1.spec.ts', 'src/P2.ts', 'src/P2.spec.ts', 'docs/limits.md'],
    ],
  ])('%s: passes its own schema and gate, one phase, step files = phase files', (_, paths) => {
    const ctx = cannedCtx(paths);
    for (const scenario of ['minimal', 'full'] as const) {
      const canned = nullReleasePlanPayload(scenario, ctx);
      expect(submitReleasePlanSchema.safeParse(canned).success).toBe(true);
      expect(releasePlanGateReason(canned, ctx)).toBeNull();
      expect(canned.phases).toHaveLength(1);
      const [phase] = canned.phases;
      expect(phase?.files.map((file) => file.path)).toEqual(paths);
      expect(phase?.steps.flatMap((step) => step.files)).toEqual(paths);
    }
  });

  it('told with no design file: the fallback pair, each with its reason', () => {
    const ctx = told({ designFiles: [], beyondCodeList: [] });
    const canned = nullReleasePlanPayload('minimal', ctx);
    expect(releasePlanGateReason(canned, ctx)).toBeNull();
    const [phase] = canned.phases;
    expect(phase?.files.map((file) => file.path)).toEqual(['src/change.ts', 'src/change.spec.ts']);
    expect(phase?.files.every((file) => (file.notInDesignReason ?? '').trim() !== '')).toBe(true);
    expect(phase?.steps.flatMap((step) => step.files)).toEqual(
      phase?.files.map((file) => file.path),
    );
  });

  it('carries every listed entry and every planning condition', () => {
    const ctx = told({
      planningConditions: [{ id: 'design_review_l1:cond-1', condition: 'Cap it.' }],
    });
    const canned = nullReleasePlanPayload('full', ctx);
    expect(canned.phases[0]?.beyondCode).toEqual(ctx.beyondCodeList.map((entry) => entry.text));
    expect(canned.phases[0]?.addressesConditions).toEqual(['design_review_l1:cond-1']);
  });
});

// ── planning conditions, qualified ─────────────────────────────────────────

describe('planning conditions from both reviews', () => {
  beforeEach(() => {
    registerDecisionMemory(new FakeDecisionMemory());
  });
  afterEach(() => {
    resetDecisionMemory();
  });

  it('keeps the same id from two reviewers as two conditions, each by its reviewer', async () => {
    const ctx = await releasePlanContract.buildGateContext({
      worktreePath: '/nonexistent/worktree',
      crDocsDir: '/nonexistent/worktree/_rogo/change-requests/CR-1-x',
      changeRequestId: 'cr-1',
      activityRecordId: 'record-1',
      persister: new FakeArtifactPersister(createInMemoryStore()),
      phaseId: null,
      planPhaseId: null,
      stepParameters: { detailedDesign: true },
      priorOutputs: {
        design_review_l2: verdict('Cap the charge before it posts.'),
        detailed_design_review_l2: verdict('Name the limit in the README.'),
      },
    });
    expect(ctx.planningConditions).toEqual([
      { id: 'design_review_l2:cond-1', condition: 'Cap the charge before it posts.' },
      { id: 'detailed_design_review_l2:cond-1', condition: 'Name the limit in the README.' },
    ]);
    const brief = renderReleasePlanBrief(
      {
        design_review_l2: verdict('Cap the charge before it posts.'),
        detailed_design_review_l2: verdict('Name the limit in the README.'),
      },
      { activityType: 'release_planner', stepParameters: { detailedDesign: true } },
    );
    expect(brief).toContain('- `design_review_l2:cond-1` — Cap the charge before it posts.');
    expect(brief).toContain('- `detailed_design_review_l2:cond-1` — Name the limit in the README.');
  });
});

// ── through the gatherer, on a frozen pre-08 table ──────────────────────────

const STUB_CONFIG: AgentConfig = {
  id: 'agent-stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};

describe('the untold planner, through the gatherer', () => {
  afterEach(() => {
    resetAllPorts();
  });

  // The live activity row is today's definition (the seed rewrites it on every boot); the CR's
  // frozen table ran the triage and does not tell the planner a detailed design ran.
  it('gets the triage’s work beyond code, and no triage block in its prompt', async () => {
    const harness = buildTestApp();
    const activity = harness.store.activities.get('release_planner');
    if (activity === undefined) throw new Error('seed missing release_planner');
    harness.store.activities.set('release_planner', {
      ...activity,
      structuredContract: RELEASE_PLAN_CONTRACT_ID,
      contextRequirements: releasePlanner.contextRequirements as unknown as Record<string, unknown>,
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Old table', requirements: '' },
      'tester',
    );
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(cr.id, 'request_intake', { shape: 'document', submitted: { requirements: [] } });
    reader.set(cr.id, 'planning_triage', { shape: 'structured', ...TRIAGE });

    const ctx = await getContextGatherer().gather({
      correlationId: 'corr-1',
      activityType: 'release_planner',
      changeRequestId: cr.id,
      activityRecordId: 'record-1',
      stepKey: 'step-5',
      agentConfig: STUB_CONFIG,
    });

    expect(ctx.priorOutputs).toHaveProperty('planning_triage');
    const brief = contractPromptBrief(RELEASE_PLAN_CONTRACT_ID, ctx.priorOutputs, {
      activityType: 'release_planner',
      stepParameters: ctx.stepParameters,
    });
    expect(brief).toContain('- `BC1` — Rollout note: the limit ships off. (triage P1)');
    expect(priorOutputSectionText('release_planner', ctx.priorOutputs) ?? '').not.toContain(
      'planning_triage',
    );
  });
});
