import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
// Activity panels in the workflow (_plans/review-panels.md, Phase 4): one step, several
// agents, one consolidator. Driven like `gate-verify-before-review.spec.ts` — `runGateCycle` and
// `runActivity` on scripted execute results, a patch check and an injected `resolvePanels`,
// no Temporal; the scope is a fake. The sim that proved a real workflow's cancellation semantics
// for a panel's scope ran a review panel through the real CR workflow, which no type reaches since
// 5.2 — it went, and returns with a producer panel's marker (`_plans/design-panel.md`).
//
// Pinned:
//   - the frozen panel-capable sets hold the two designs under `design-panel` (mvp-rework 09), as
//     the live constant does: a review runs one reviewer (obligation-list-review-and-scoped-revision
//     5.2) and asks no marker; the review machinery is driven below on the review types the retired
//     `activity-panel` marker held, through the frozen-set seam;
//   - the design panel on its real marker (09): members kept across a park — the consolidator
//     alone re-runs on the same records, a failed member alone re-runs, a seat whose agent or key
//     changed runs again, a success clears what was kept; a consolidator that asks the person (05)
//     waits for the answer and runs alone again on the same records — and the gate's revise turn
//     runs the consolidator alone, with no members;
//   - a panel on `design_review_l2` with single lenses, on the design gate as a CR frozen with
//     its lenses runs it (`designGateWithLenses`; every lens it names runs, single — nothing
//     picks lenses since obligation-list-review 5.1): two members (each its own key, agent,
//     the gate's step id and cycle), then one consolidator from the bound panel with the
//     members' records — one verdict at the gate, and one comment set for the producer;
//   - no panel configured: the execute inputs are today's, call for call;
//   - a refused panel parks with nothing run; a member with no verdict parks naming it, with
//     no consolidator; a blocked member blocks; the members' records never reach the gate's
//     records, so an override writes into the consolidator's folder only;
//   - the panel stops its other members on a failure and waits for them; a cancel it did not
//     ask for unwinds; a pending redo stops it before its consolidator;
//   - a sibling validator's session cap or redo unwinds the round: the running member is
//     cancelled and settled before the gate rethrows, and no consolidator follows;
//   - a TEST-ONLY panel-capable plain step and producer, through the frozen-set seam: the
//     `runActivity` path, its level, and both `reviseBy` values.

import { CancelledFailure } from '@temporalio/common';
import { describe, expect, it, vi } from 'vitest';
import { activityStepId, stepKey } from '../../../src/change-requests/core/deliverables/layout.js';
import type { PanelResolution } from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  PANEL_CAPABLE_ACTIVITIES,
  type Panel,
} from '../../../src/change-requests/core/domain/activity-panel.js';
import type {
  StepExecutionResult,
  WorkflowStepRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { lastCycleReviewerStepKeys } from '../../../src/change-requests/features/override-review.js';
import type {
  ExecuteActivityFnInput,
  ExecuteActivityFnResult,
  ResolvePanelsFnInput,
  ResolvePanelsFnResult,
} from '../../../src/change-requests/infrastructure/temporal/activities/index.js';
import {
  type HumanStepResolver,
  PANEL_CAPABLE_BY_MARKER,
  type PanelDeps,
  type PanelScope,
  type PatchCheck,
  runActivity,
} from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  RedoRequested,
  SessionCapped,
} from '../../../src/change-requests/infrastructure/temporal/workflows/workflow-state.js';
import { designGateWithLenses } from '../../_helpers/design-gate-with-lenses.js';

type Json = Record<string, unknown>;

const PANEL_MARKER = 'activity-panel';

const NO_HUMAN: HumanStepResolver = {
  awaitVerdict: () => Promise.reject(new Error('unexpected human wait')),
  clearVerdicts: () => {
    // nothing to clear: no person waits in these runs
  },
};

const APPROVED: Json = { decision: 'approved', payload: { verdict: 'approve' } };
const REVISE: Json = {
  decision: 'rejected',
  comments: 'the rollback order is not stated',
  payload: { verdict: 'revise' },
};

interface Scripted {
  status: 'success' | 'failed' | 'blocked';
  outputData?: Json | null;
  errorMessage?: string;
}

const ok = (outputData: Json): Scripted => ({ status: 'success', outputData });

// Who a call is: its type, and for a panel run its seat — `design_review_l2~m1`,
// `design_review_l2#consolidator`.
function seatOf(input: ExecuteActivityFnInput): string {
  if (input.panel?.role === 'member') return `${input.activityType}~${input.panel.key}`;
  if (input.panel?.role === 'consolidator') return `${input.activityType}#consolidator`;
  return input.activityType;
}

// Each seat answers from its own list, one entry per call; the last entry repeats. An unscripted
// seat approves; the design producer revises into the design it started from. A `pending` seat
// never answers on its own (see `cancellableExec`).
function scriptedExec(script: Record<string, Scripted[]>) {
  const bySeat = new Map<string, Scripted[]>([
    ['solution_architect', [ok(designOutput(true))]],
    ...Object.entries(script),
  ]);
  const calls: ExecuteActivityFnInput[] = [];
  const exec = vi.fn((input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
    const seat = seatOf(input);
    const n = calls.filter((c) => seatOf(c) === seat).length;
    calls.push(input);
    const list = bySeat.get(seat) ?? [ok(APPROVED)];
    const r = list.at(Math.min(n, list.length - 1)) ?? ok(APPROVED);
    return Promise.resolve({
      activityRecordId: `${seat}-${String(n + 1)}`,
      result: {
        status: r.status,
        outputData: (r.outputData ?? null) as never,
        ...(r.errorMessage !== undefined && { errorMessage: r.errorMessage }),
        artifacts: [],
      },
    });
  });
  return {
    exec,
    calls,
    seats: (cycle?: number) =>
      calls.filter((c) => cycle === undefined || c.cycle === cycle).map((c) => seatOf(c)),
    ofSeat: (seat: string) => calls.filter((c) => seatOf(c) === seat),
  };
}

// ── the design gate, with its lenses ──────────────────────────────────────

// The design gate with its concern lenses at L2/L3 — the gate a CR frozen before one reviewer
// per level runs; since Phase 5 the workflow runs every validator it names, lenses included.
function designGate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return designGateWithLenses();
}

function phaseCodeGate(): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  const gate = buildDefaultDefinition('phase').steps.find(
    (s) => s.kind === 'gate_cycle' && s.config.producerActivityType === 'developer',
  );
  if (gate?.kind !== 'gate_cycle') throw new Error('the phase table has no code gate');
  return gate;
}

// A design with an interface and a data-model change (it once asked the security and ops lenses
// and left the cost lens out; nothing picks lenses now).
function designOutput(changes: boolean): Json {
  return {
    shape: 'structured',
    contractId: 'solution_design@1',
    payload: {
      depth: 'minimal',
      components: [{ name: 'Summary', change: 'modified', areas: ['reporting'] }],
      mapProposal: [],
      interfaceChanges: changes ? [{ name: 'POST /payments', change: 'new', citations: [] }] : [],
      dataModelChanges: changes ? [{ name: 'Invoice.payments', change: 'new', citations: [] }] : [],
      decisions: [{ id: 'dd-1', reversibility: 'two_way', areas: [], tags: [] }],
    },
    documents: [],
    depth: 'minimal',
    oneWayDoor: false,
  };
}

function succeeded(outputData: Json): StepExecutionResult {
  return { status: 'success', activityRecordIds: [], outputData };
}

function triage(level: 1 | 2 | 3): StepExecutionResult {
  return succeeded({
    shape: 'structured',
    contractId: 'design_triage@1',
    payload: {
      rigor: { readings: [{ area: 'reporting', rigor: null }], judgedWithoutDeclaredClass: true },
      requiredAnalyses: [],
      risks: [],
      decisions: [],
    },
    documents: [],
    depth: 'minimal',
    assuranceLevel: level,
  });
}

function crCtx(level: 1 | 2 | 3 = 2) {
  return {
    correlationId: 'corr-panel',
    changeRequestId: 'cr-panel',
    currentPhaseId: null,
    cyclesUsedByStep: new Map<number, number>(),
    stepResults: new Map<number, StepExecutionResult>([
      [1, triage(level)],
      [2, succeeded(designOutput(true))],
    ]),
  };
}

const PANEL: Panel = {
  assignmentId: 'row-design-review-l2',
  consolidatorAgentId: 'agent-consolidator',
  members: [
    { key: 'm1', agentId: 'agent-claude', family: 'anthropic' },
    { key: 'm2', agentId: 'agent-gpt', family: 'openai' },
  ],
  reviseBy: 'panel',
};

// `resolvePanels` answering a panel for the named types and single for every other.
function resolver(panels: Record<string, PanelResolution> = {}) {
  const named = new Map(Object.entries(panels));
  return vi.fn(
    (input: ResolvePanelsFnInput): Promise<ResolvePanelsFnResult> =>
      Promise.resolve(
        Object.fromEntries(
          input.activityTypes.map((type) => [type, named.get(type) ?? { kind: 'single' }]),
        ),
      ),
  );
}

const onDesignReview = (panel: Panel = PANEL) => ({
  design_review_l2: { kind: 'panel', panel } as const,
});

function eventsOf(publish: ReturnType<typeof vi.fn>): { type: string; data: Json }[] {
  return publish.mock.calls.map((c) => c[0] as { type: string; data: Json });
}

async function designRun(script: Record<string, Scripted[]>, deps: PanelDeps) {
  const run = scriptedExec(script);
  const publish = vi.fn().mockResolvedValue(null);
  const out = await runGateCycle(
    crCtx(),
    designGate(),
    run.exec,
    publish,
    NO_HUMAN,
    () => true,
    deps,
  );
  return { ...run, out, publish };
}

// ── the frozen set ───────────────────────────────────────────────────────

// The set the `activity-panel` marker froze: the review types. A review runs one reviewer
// (obligation-list-review-and-scoped-revision 5.2), so the marker and its set went with the
// workflow version bump, and the live constant is empty. The machinery below stays, dormant, for
// a producer panel (`_plans/design-panel.md`): these specs drive it on the review types through
// the frozen-set seam (`PanelDeps.frozenSets`), as the test-only ones further down are.
const REVIEW_PANEL_SETS: Readonly<Record<string, ReadonlySet<string>>> = {
  [PANEL_MARKER]: new Set([
    'design_review_l1',
    'design_review_l2',
    'design_review_l3',
    'plan_review_l1',
    'plan_review_l2',
    'plan_review_l3',
    'code_review_l1',
    'code_review_l2',
    'code_review_l3',
    'cr_reviewer',
  ]),
};

describe('the panel-capable sets the workflow freezes per marker', () => {
  it('are the two designs under `design-panel` and the test determination under its own marker, as the live constant is: no review', () => {
    expect(Object.keys(PANEL_CAPABLE_BY_MARKER)).toEqual([
      'design-panel',
      'test-determination-panel',
    ]);
    expect([...(PANEL_CAPABLE_BY_MARKER['test-determination-panel'] ?? [])]).toEqual([
      'test_determination',
    ]);
    expect([...(PANEL_CAPABLE_BY_MARKER['design-panel'] ?? [])]).toEqual([
      'solution_architect',
      'detailed_design',
    ]);
    expect([...PANEL_CAPABLE_ACTIVITIES]).toEqual([
      'solution_architect',
      'detailed_design',
      'test_determination',
    ]);
  });

  it('so a review asks no marker and resolves nothing, a panel configured or not', async () => {
    const resolve = resolver(onDesignReview());
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const run = scriptedExec({});
    const out = await runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      patched,
      { resolve },
    );
    expect(out.status).toBe('success');
    expect(patched).not.toHaveBeenCalledWith(PANEL_MARKER);
    expect(resolve).not.toHaveBeenCalled();
    for (const call of run.calls) expect(Object.keys(call)).not.toContain('panel');
  });
});

// ── a gate's validators ─────────────────────────────────────────────────

describe('runGateCycle — a panel on design_review_l2, single lenses', () => {
  it('resolves once per round at the effective level, runs two members then one consolidator', async () => {
    const resolve = resolver(onDesignReview());
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const run = scriptedExec({});
    const out = await runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      patched,
      { resolve, frozenSets: REVIEW_PANEL_SETS },
    );

    expect(out.status).toBe('success');
    expect(patched).toHaveBeenCalledWith(PANEL_MARKER);
    expect(resolve).toHaveBeenCalledTimes(1);
    const asked = resolve.mock.calls[0]?.[0];
    expect(asked?.level).toBe(2);
    expect(asked?.correlationId).toBe('corr-panel');
    expect(asked?.changeRequestId).toBe('cr-panel');
    // A retired lens is in no panel-capable set: only the level reviewer is resolved.
    expect(asked?.activityTypes).toEqual(['design_review_l2']);

    const gateId = designGate().id;
    const demand = { producerActivityType: 'solution_architect' };
    const [m1, m2] = [run.ofSeat('design_review_l2~m1'), run.ofSeat('design_review_l2~m2')];
    expect(m1).toHaveLength(1);
    expect(m2).toHaveLength(1);
    for (const [call, key, agentId] of [
      [m1[0], 'm1', 'agent-claude'],
      [m2[0], 'm2', 'agent-gpt'],
    ] as const) {
      expect(call).toMatchObject({
        activityType: 'design_review_l2',
        stepId: gateId,
        cycle: 1,
        independence: demand,
        panel: { role: 'member', key, agentId },
        parameters: { assuranceLevel: 2 },
      });
    }
    const consolidator = run.ofSeat('design_review_l2#consolidator');
    expect(consolidator).toHaveLength(1);
    expect(consolidator[0]).toMatchObject({
      activityType: 'design_review_l2',
      stepId: gateId,
      cycle: 1,
      independence: demand,
      panel: {
        role: 'consolidator',
        agentId: 'agent-consolidator',
        assignmentId: 'row-design-review-l2',
        level: 2,
        memberRecordIds: ['design_review_l2~m1-1', 'design_review_l2~m2-1'],
        panelKeys: ['m1', 'm2'],
      },
    });
    // The consolidator starts only once both members are done.
    const seats = run.seats();
    expect(seats.indexOf('design_review_l2#consolidator')).toBeGreaterThan(
      Math.max(seats.indexOf('design_review_l2~m1'), seats.indexOf('design_review_l2~m2')),
    );
    // The lenses a frozen definition names run single, every one of them: nothing picks them now.
    for (const lens of ['design_review_security', 'design_review_ops', 'design_review_cost']) {
      expect(run.ofSeat(lens)).toHaveLength(1);
      expect(Object.keys(run.ofSeat(lens)[0] ?? {})).not.toContain('panel');
    }
    // The gate's records: the consolidator's and the lenses' — never a member's.
    expect([...out.activityRecordIds].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'design_review_cost-1',
      'design_review_l2#consolidator-1',
      'design_review_ops-1',
      'design_review_security-1',
    ]);
  });

  it("a member's rejection, carried by the consolidator, reaches the producer as one comment set", async () => {
    const { out, ofSeat, publish } = await designRun(
      {
        'design_review_l2~m2': [ok(REVISE), ok(APPROVED)],
        'design_review_l2#consolidator': [
          ok({ ...REVISE, comments: 'm2 (openai): the rollback order is not stated' }),
          ok(APPROVED),
        ],
      },
      { frozenSets: REVIEW_PANEL_SETS, resolve: resolver(onDesignReview()) },
    );

    expect(out.status).toBe('success');
    const revise = ofSeat('solution_architect');
    expect(revise).toHaveLength(1);
    expect(revise[0]).toMatchObject({ stepId: designGate().id, cycle: 2 });
    expect(revise[0]?.priorComments).toEqual([
      '[cycle 1][design_review_l2] m2 (openai): the rollback order is not stated',
    ]);
    // One verdict per validator that ran — the panel is one.
    const iterated = eventsOf(publish).find((e) => e.type === 'cr.gate.cycle.iterated');
    expect(iterated?.data['decisions']).toEqual(['rejected', 'approved', 'approved', 'approved']);
    // The second round resolves again and runs the whole panel again, under cycle 2.
    expect(ofSeat('design_review_l2~m1').map((c) => c.cycle)).toEqual([1, 2]);
    expect(ofSeat('design_review_l2#consolidator').map((c) => c.cycle)).toEqual([1, 2]);
  });

  it('the consolidator runs on unanimous approval too', async () => {
    const { out, ofSeat } = await designRun(
      {},
      { frozenSets: REVIEW_PANEL_SETS, resolve: resolver(onDesignReview()) },
    );
    expect(out.status).toBe('success');
    expect(ofSeat('design_review_l2#consolidator')).toHaveLength(1);
  });
});

// The same gate run twice on the same script: as before panels (no panel deps), and with the
// given ones.
async function twice(
  gate: Extract<WorkflowStepRow, { kind: 'gate_cycle' }>,
  ctx: () => Parameters<typeof runGateCycle>[0],
  script: Record<string, Scripted[]>,
  deps: PanelDeps,
  patched: PatchCheck = () => true,
) {
  const without = scriptedExec(script);
  const plain = await runGateCycle(
    ctx(),
    gate,
    without.exec,
    vi.fn().mockResolvedValue(null),
    NO_HUMAN,
    () => true,
  );
  const withDeps = scriptedExec(script);
  const resolved = await runGateCycle(
    ctx(),
    gate,
    withDeps.exec,
    vi.fn().mockResolvedValue(null),
    NO_HUMAN,
    patched,
    deps,
  );
  return { plain, without, resolved, withDeps };
}

// A phase's code gate context, at the level the CR handed it.
function phaseCtx() {
  return {
    correlationId: 'corr-panel',
    changeRequestId: 'cr-panel',
    currentPhaseId: 'phase-panel',
    cyclesUsedByStep: new Map<number, number>(),
    inheritedAssurance: { assuranceLevel: 2, assuranceLevelPinned: false },
    stepResults: new Map([[1, succeeded({ shape: 'code_change', summary: 'done' })]]),
  };
}

describe('runGateCycle — no panel configured: the execute inputs are today’s', () => {
  const designScript = {
    design_review_l2: [ok(REVISE), ok(APPROVED)],
  };

  it('the design gate over two cycles, every type resolved single', async () => {
    const resolve = resolver();
    const run = await twice(designGate(), () => crCtx(), designScript, {
      resolve,
      frozenSets: REVIEW_PANEL_SETS,
    });
    expect(run.withDeps.calls).toEqual(run.without.calls);
    expect(run.resolved).toEqual(run.plain);
    for (const call of run.withDeps.calls) expect(Object.keys(call)).not.toContain('panel');
    // One resolution per round; the producer is not panel-capable and asks nothing.
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('the code gate in a phase: the verifier is never resolved', async () => {
    const resolve = resolver();
    const run = await twice(
      phaseCodeGate(),
      phaseCtx,
      {
        local_verification: [
          ok({ shape: 'system_result', summary: 'verification passed', decision: 'approved' }),
        ],
      },
      { resolve, frozenSets: REVIEW_PANEL_SETS },
    );
    expect(run.withDeps.calls).toEqual(run.without.calls);
    expect(run.resolved).toEqual(run.plain);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0]?.[0].activityTypes).toEqual(['code_review_l2']);
  });

  it('a history without the marker never resolves — a panel configured or not', async () => {
    const resolve = resolver(onDesignReview());
    const patched = vi.fn<PatchCheck>((marker) => marker !== PANEL_MARKER);
    const run = await twice(
      designGate(),
      () => crCtx(),
      designScript,
      { resolve, frozenSets: REVIEW_PANEL_SETS },
      patched,
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(run.withDeps.calls).toEqual(run.without.calls);
    expect(run.resolved).toEqual(run.plain);
  });
});

describe('runGateCycle — a panel that cannot run, or stops on a member', () => {
  it('a refused panel parks the gate on its reason, and nothing runs', async () => {
    const { out, calls } = await designRun(
      {},
      {
        frozenSets: REVIEW_PANEL_SETS,
        resolve: resolver({
          design_review_l2: { kind: 'refused', reason: "Member 'Ada' is a person." },
        }),
      },
    );
    expect(out).toEqual({
      parkOutcome: { kind: 'failure', reason: 'infrastructure' },
      status: 'blocked',
      activityRecordIds: [],
      outputData: null,
      errorMessage: "design_review_l2 cannot run as a panel: Member 'Ada' is a person.",
    });
    expect(calls).toHaveLength(0);
  });

  it('a member with no verdict parks the gate naming it — no consolidator', async () => {
    const { out, ofSeat } = await designRun(
      {
        'design_review_l2~m2': [
          { status: 'failed', errorMessage: 'no submit before the turn cap' },
        ],
      },
      { frozenSets: REVIEW_PANEL_SETS, resolve: resolver(onDesignReview()) },
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe(
      'design_review_l2 panel member m2 produced no verdict: no submit before the turn cap',
    );
    expect(ofSeat('design_review_l2#consolidator')).toHaveLength(0);
    // The lenses' records stand for the round; no member's does.
    expect(out.activityRecordIds.filter((id) => id.includes('~m'))).toEqual([]);
  });

  it('a blocked member blocks the round, naming it', async () => {
    const { out, ofSeat } = await designRun(
      { 'design_review_l2~m1': [{ status: 'blocked', errorMessage: 'push rejected' }] },
      { frozenSets: REVIEW_PANEL_SETS, resolve: resolver(onDesignReview()) },
    );
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe('design_review_l2 panel member m1 blocked: push rejected');
    expect(ofSeat('design_review_l2#consolidator')).toHaveLength(0);
  });

  it("an exhausted gate's records hold no member's, so an override writes into the consolidator's folder only", async () => {
    const { out, calls } = await designRun(
      { 'design_review_l2#consolidator': [ok(REVISE)] },
      { frozenSets: REVIEW_PANEL_SETS, resolve: resolver(onDesignReview()) },
    );
    expect(out.status).toBe('blocked');
    // The records the executor would have written, each under its own step key: a member's
    // `<step>--<type>~m<k>/cycle-<n>`, everyone else's `<step>--<type>/cycle-<n>`.
    const records = calls.map((c, i) => {
      const seat = seatOf(c);
      const n = calls.slice(0, i + 1).filter((d) => seatOf(d) === seat).length;
      const stepId = activityStepId(c.stepId ?? '', c.activityType);
      const member = c.panel?.role === 'member' ? `~${c.panel.key}` : '';
      return {
        id: `${seat}-${String(n)}`,
        activityType: c.activityType,
        inputData: { stepKey: stepKey(`${stepId}${member}`, c.cycle ?? 1) },
      };
    });
    const gate = {
      stepIndex: designGate().stepIndex,
      phaseId: null,
      producer: 'solution_architect',
      activityRecordIds: out.activityRecordIds,
    };
    const keys = lastCycleReviewerStepKeys(gate, records);
    const gateId = designGate().id;
    expect(keys.toSorted((a, b) => a.localeCompare(b))).toEqual([
      `${gateId}--design_review_cost/cycle-5`,
      `${gateId}--design_review_l2/cycle-5`,
      `${gateId}--design_review_ops/cycle-5`,
      `${gateId}--design_review_security/cycle-5`,
    ]);
    // Had the members' records been the gate's, their folders would have been written too.
    const everyRecord = { ...gate, activityRecordIds: records.map((r) => r.id) };
    expect(lastCycleReviewerStepKeys(everyRecord, records).some((k) => k.includes('~m'))).toBe(
      true,
    );
  });
});

// ── the panel's own scope (review-panels 4.9) ────────────────────────────────

// A scope whose cancel rejects every member call still outstanding with a cancellation, as a
// workflow's cancellation scope would once the cancelled activity settles.
function cancellableExec(script: Record<string, Scripted[]>, pendingSeats: string[]) {
  const base = scriptedExec(script);
  const outstanding = new Map<string, (error: Error) => void>();
  const settledSeats: string[] = [];
  const exec = vi.fn((input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
    const seat = seatOf(input);
    if (!pendingSeats.includes(seat)) return base.exec(input);
    base.calls.push(input);
    return new Promise((_, reject) => {
      outstanding.set(seat, (error) => {
        settledSeats.push(seat);
        reject(error);
      });
    });
  });
  const scope: PanelScope & { cancelled: number } = {
    cancelled: 0,
    run: (fn) => fn(),
    cancel() {
      this.cancelled += 1;
      for (const [seat, reject] of outstanding) {
        outstanding.delete(seat);
        reject(new CancelledFailure('cancelled by the panel'));
      }
    },
  };
  return { ...base, exec, scope, outstanding, settledSeats };
}

describe('runGateCycle — the panel stops its own members', () => {
  it('the first no-verdict cancels the member still running, and waits for it to settle', async () => {
    const run = cancellableExec(
      { 'design_review_l2~m1': [{ status: 'failed', errorMessage: 'm1 timed out' }] },
      ['design_review_l2~m2'],
    );
    const out = await runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      () => true,
      {
        frozenSets: REVIEW_PANEL_SETS,
        resolve: resolver(onDesignReview()),
        scope: () => run.scope,
      },
    );
    expect(run.scope.cancelled).toBe(1);
    expect(run.settledSeats).toEqual(['design_review_l2~m2']);
    expect(out.status).toBe('blocked');
    expect(out.errorMessage).toBe(
      'design_review_l2 panel member m1 produced no verdict: m1 timed out',
    );
    expect(run.ofSeat('design_review_l2#consolidator')).toHaveLength(0);
  });

  it('a cancel the panel did not ask for — the workflow’s — unwinds', async () => {
    const run = cancellableExec({}, ['design_review_l2~m2']);
    const gate = runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      () => true,
      {
        frozenSets: REVIEW_PANEL_SETS,
        resolve: resolver(onDesignReview()),
        scope: () => run.scope,
      },
    );
    // The workflow's cancel reaches the member through the scope's parent, not through
    // the panel.
    await vi.waitFor(() => {
      expect(run.outstanding.has('design_review_l2~m2')).toBe(true);
    });
    run.outstanding.get('design_review_l2~m2')?.(new CancelledFailure('workflow cancelled'));
    await expect(gate).rejects.toBeInstanceOf(CancelledFailure);
    expect(run.scope.cancelled).toBe(0);
  });

  it('a redo pending once the members are done stops the panel before its consolidator', async () => {
    const run = scriptedExec({});
    const gate = runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      () => true,
      {
        frozenSets: REVIEW_PANEL_SETS,
        resolve: resolver(onDesignReview()),
        redoPending: () => true,
      },
    );
    await expect(gate).rejects.toBeInstanceOf(RedoRequested);
    expect(run.ofSeat('design_review_l2~m1')).toHaveLength(1);
    expect(run.ofSeat('design_review_l2#consolidator')).toHaveLength(0);
  });
});

// ── a sibling unwinds the round (review-panels 4.9) ──────────────────────────

// The security lens waits on a person, and `design_review_l2~m2` runs until it is cancelled or
// delivers. A cancel settles the member only on a later turn of the event loop — the way a
// workflow's does once the cancelled run has stopped (`WAIT_CANCELLATION_COMPLETED`) — so a round
// that rethrew without waiting for it would be seen to. Everything that happens goes on `log`.
const PERSON_LENS = 'design_review_security';
const RUNNING_MEMBER = 'design_review_l2~m2';

interface RunningMember {
  deliver?: () => void;
  cancel?: () => void;
}

// The running member's call: an approval once the spec delivers it, unless a cancel came first —
// and a cancel settles it only on a later turn of the event loop.
function runningMember(
  seat: string,
  log: string[],
  running: RunningMember,
): Promise<ExecuteActivityFnResult> {
  return new Promise((resolve, reject) => {
    let cancelled = false;
    running.deliver = () => {
      if (cancelled) return;
      resolve({
        activityRecordId: `${seat}-1`,
        result: { status: 'success', outputData: APPROVED as never, artifacts: [] },
      });
    };
    running.cancel = () => {
      cancelled = true;
      setTimeout(() => {
        log.push(`${seat}:settled`);
        reject(new CancelledFailure('cancelled by the round'));
      }, 5);
    };
  });
}

function siblingRun() {
  const log: string[] = [];
  const base = scriptedExec({});
  const running: RunningMember = {};
  const exec = vi.fn((input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
    const seat = seatOf(input);
    if (seat === PERSON_LENS) {
      base.calls.push(input);
      return Promise.resolve({
        activityRecordId: `${seat}-1`,
        result: {
          status: 'waiting',
          waiting: {
            ticketId: 'ticket-1',
            slot: {
              changeRequestId: 'cr-panel',
              phaseId: null,
              activityType: seat,
              stepKey: `${designGate().id}--${seat}/cycle-1`,
            },
          },
          outputData: null,
          artifacts: [],
        },
      });
    }
    if (seat !== RUNNING_MEMBER) return base.exec(input);
    base.calls.push(input);
    return runningMember(seat, log, running);
  });
  const scope: PanelScope & { cancelled: number } = {
    cancelled: 0,
    run: (fn) => fn(),
    cancel() {
      this.cancelled += 1;
      log.push('scope:cancel');
      running.cancel?.();
    },
  };
  // The person's wait: it ends only when the spec ends it, with the error a session cap or a
  // redo throws out of `awaitVerdict`.
  const person: { end?: (error: Error) => void } = {};
  const human: HumanStepResolver = {
    awaitVerdict: () =>
      new Promise((_, reject) => {
        log.push(`${PERSON_LENS}:waiting`);
        person.end = reject;
      }),
    clearVerdicts: () => {
      // a round that unwinds never reaches a revise turn
    },
  };
  return { ...base, exec, scope, running, person, human, log };
}

describe('runGateCycle — a sibling’s session cap or redo unwinds the panel beside it', () => {
  const cap = new SessionCapped(
    { reason: 'budget', activityType: PERSON_LENS, phaseId: null, stepKey: null },
    'budget',
  );
  it.each([
    ['a session cap', cap],
    ['a redo', new RedoRequested()],
  ])('%s: the running member is cancelled and settled before the rethrow, and no consolidator follows', async (_, thrown) => {
    const run = siblingRun();
    // No `redoPending` and no `condition`: only the round can stop this panel — on a cap there
    // is no redo, and on a redo `applyRedo` has cleared it before the members settle.
    const gate = runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      run.human,
      () => true,
      {
        frozenSets: REVIEW_PANEL_SETS,
        resolve: resolver(onDesignReview()),
        scope: () => run.scope,
      },
    ).then(
      () => {
        run.log.push('gate:resolved');
        return null;
      },
      (error: unknown) => {
        run.log.push('gate:rejected');
        return error;
      },
    );
    await vi.waitFor(() => {
      expect(run.running.deliver).toBeDefined();
      expect(run.person.end).toBeDefined();
    });
    run.person.end?.(thrown);

    expect(await gate).toBe(thrown);
    expect(run.scope.cancelled).toBe(1);
    expect(run.log).toEqual([
      `${PERSON_LENS}:waiting`,
      'scope:cancel',
      `${RUNNING_MEMBER}:settled`,
      'gate:rejected',
    ]);
    // A member left running would deliver now, and its panel would go on to its consolidator.
    run.running.deliver?.();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(run.ofSeat('design_review_l2~m1')).toHaveLength(1);
    expect(run.ofSeat('design_review_l2#consolidator')).toHaveLength(0);
  });

  it('with no panel in the round, the cap unwinds as it always did and cancels nothing', async () => {
    const run = siblingRun();
    const gate = runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      run.human,
      () => true,
      { frozenSets: REVIEW_PANEL_SETS, resolve: resolver(), scope: () => run.scope },
    );
    await vi.waitFor(() => {
      expect(run.person.end).toBeDefined();
    });
    run.person.end?.(cap);
    await expect(gate).rejects.toBe(cap);
    expect(run.scope.cancelled).toBe(0);
    expect(run.calls.some((c) => c.panel !== undefined)).toBe(false);
  });
});

// ── a test-only panel-capable plain step and producer ────────────────────────

// The seam: the frozen sets a spec reads in place of the production ones. Neither the
// production set nor the live constant names these types.
const TEST_SETS = { 'test-panel': new Set(['test_step', 'test_producer']) };

const TEST_PANEL: Panel = {
  assignmentId: 'row-test',
  consolidatorAgentId: 'agent-test-consolidator',
  members: [
    { key: 'm1', agentId: 'agent-test-1', family: 'anthropic' },
    { key: 'm2', agentId: 'agent-test-2', family: 'openai' },
  ],
  reviseBy: 'panel',
};

function plainStep(): Extract<WorkflowStepRow, { kind: 'activity' }> {
  return {
    id: 'step-test',
    stepIndex: 4,
    nextStepIndex: null,
    kind: 'activity',
    activityType: 'test_step',
    config: { parameters: { told: true } },
  };
}

// A context the last gate left its step and cycle on — which a plain step's panel must not read.
function staleCtx(over: Json = {}) {
  return {
    correlationId: 'corr-test',
    changeRequestId: 'cr-test',
    currentPhaseId: null,
    currentStepId: 'stale-gate',
    currentCycle: 7,
    stepResults: new Map<number, StepExecutionResult>(),
    ...over,
  };
}

describe('runActivity — a test-only panel-capable plain step', () => {
  it('runs its members and consolidator under its own step id and cycle 1', async () => {
    const run = scriptedExec({ 'test_step#consolidator': [ok({ merged: true })] });
    const resolve = resolver({ test_step: { kind: 'panel', panel: TEST_PANEL } });
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const out = await runActivity(staleCtx(), plainStep(), run.exec, NO_HUMAN, patched, {
      resolve,
      frozenSets: TEST_SETS,
    });

    expect(patched).toHaveBeenCalledWith('test-panel');
    expect(resolve).toHaveBeenCalledWith({
      correlationId: 'corr-test',
      changeRequestId: 'cr-test',
      activityTypes: ['test_step'],
      level: 2,
    });
    expect(run.seats()).toEqual(['test_step~m1', 'test_step~m2', 'test_step#consolidator']);
    for (const call of run.calls) {
      expect(call).toMatchObject({ stepId: 'step-test', cycle: 1, parameters: { told: true } });
      expect(Object.keys(call)).not.toContain('independence');
    }
    expect(run.ofSeat('test_step#consolidator')[0]?.panel).toEqual({
      role: 'consolidator',
      agentId: 'agent-test-consolidator',
      assignmentId: 'row-test',
      level: 2,
      memberRecordIds: ['test_step~m1-1', 'test_step~m2-1'],
      panelKeys: ['m1', 'm2'],
    });
    expect(out).toEqual({
      status: 'success',
      activityRecordIds: ['test_step#consolidator-1'],
      outputData: { merged: true },
    });
  });

  it('resolves at the level a gate on the same state would: hoisted, inherited, one-way door, floor', async () => {
    const levelFor = async (ctx: ReturnType<typeof staleCtx>): Promise<unknown> => {
      const resolve = resolver();
      await runActivity(ctx, plainStep(), scriptedExec({}).exec, NO_HUMAN, () => true, {
        resolve,
        frozenSets: TEST_SETS,
      });
      return resolve.mock.calls[0]?.[0].level;
    };
    expect(await levelFor(staleCtx())).toBe(2);
    expect(await levelFor(staleCtx({ stepResults: new Map([[1, triage(3)]]) }))).toBe(3);
    expect(await levelFor(staleCtx({ inheritedAssurance: { assuranceLevel: 1 } }))).toBe(1);
    expect(
      await levelFor(
        staleCtx({
          stepResults: new Map([
            [1, triage(1)],
            [2, succeeded({ oneWayDoor: true })],
          ]),
        }),
      ),
    ).toBe(3);
  });

  it('a member with no verdict fails the step, naming it; a refusal parks it', async () => {
    const failing = scriptedExec({ 'test_step~m1': [{ status: 'failed', errorMessage: 'boom' }] });
    const failed = await runActivity(staleCtx(), plainStep(), failing.exec, NO_HUMAN, () => true, {
      resolve: resolver({ test_step: { kind: 'panel', panel: TEST_PANEL } }),
      frozenSets: TEST_SETS,
    });
    expect(failed).toEqual({
      parkOutcome: { kind: 'failure', reason: 'crash' },
      status: 'failed',
      activityRecordIds: [],
      failedRecordIds: ['test_step~m1-1'],
      outputData: null,
      errorMessage: 'test_step panel member m1 produced no verdict: boom',
    });
    expect(failing.ofSeat('test_step#consolidator')).toHaveLength(0);

    const refusing = scriptedExec({});
    const refused = await runActivity(
      staleCtx(),
      plainStep(),
      refusing.exec,
      NO_HUMAN,
      () => true,
      {
        resolve: resolver({ test_step: { kind: 'refused', reason: 'no consolidator' } }),
        frozenSets: TEST_SETS,
      },
    );
    expect(refused).toEqual({
      parkOutcome: { kind: 'failure', reason: 'infrastructure' },
      status: 'blocked',
      activityRecordIds: [],
      outputData: null,
      errorMessage: 'test_step cannot run as a panel: no consolidator',
    });
    expect(refusing.calls).toHaveLength(0);
  });

  it('a type outside every frozen set asks no marker and runs as before', async () => {
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const resolve = resolver();
    const withDeps = scriptedExec({});
    const without = scriptedExec({});
    const step = { ...plainStep(), activityType: 'design_triage' };
    const a = await runActivity(staleCtx(), step, withDeps.exec, NO_HUMAN, patched, { resolve });
    const b = await runActivity(staleCtx(), step, without.exec, NO_HUMAN);
    expect(patched).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    expect(withDeps.calls).toEqual(without.calls);
    expect(a).toEqual(b);
  });
});

// A gate whose producer is the test-only panel-capable type and whose reviewer is not.
function testGate(maxCycles = 2): Extract<WorkflowStepRow, { kind: 'gate_cycle' }> {
  return {
    id: 'gate-test',
    stepIndex: 6,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'test_producer',
      validatorActivityTypes: ['test_reviewer'],
      maxCycles,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      onExhausted: 'block',
    },
  };
}

// The test gate: its reviewer rejects (once per `reviseBy` given), its panel producer revises
// as each turn's binding says, and the reviewer approves the last revision. The producer's
// panel is resolved afresh for every turn, carrying the `reviseBy` of that turn.
async function reviseRun(...reviseBys: Panel['reviseBy'][]) {
  const rejections = reviseBys.map((_, i) =>
    ok({ decision: 'rejected', comments: `fix it (${String(i + 1)})` }),
  );
  const run = scriptedExec({ test_reviewer: [...rejections, ok(APPROVED)] });
  const turns = [...reviseBys];
  const resolve = vi.fn(
    (input: ResolvePanelsFnInput): Promise<ResolvePanelsFnResult> =>
      Promise.resolve(
        Object.fromEntries(
          input.activityTypes.map((type) => [
            type,
            { kind: 'panel', panel: { ...TEST_PANEL, reviseBy: turns.shift() ?? 'panel' } },
          ]),
        ),
      ),
  );
  const out = await runGateCycle(
    staleCtx({ cyclesUsedByStep: new Map<number, number>() }),
    testGate(reviseBys.length + 1),
    run.exec,
    vi.fn().mockResolvedValue(null),
    NO_HUMAN,
    () => true,
    { resolve, frozenSets: TEST_SETS },
  );
  return { ...run, out, resolve };
}

describe('runGateCycle — a test-only panel producer revises as its contract says', () => {
  it('`panel`: every member revises against the comments, then the consolidator merges again', async () => {
    const { out, seats, ofSeat, resolve } = await reviseRun('panel');
    expect(out.status).toBe('success');
    expect(seats(2)).toEqual([
      'test_producer~m1',
      'test_producer~m2',
      'test_producer#consolidator',
      'test_reviewer',
    ]);
    const comments = ['[cycle 1][test_reviewer] fix it (1)'];
    for (const seat of ['test_producer~m1', 'test_producer~m2', 'test_producer#consolidator']) {
      expect(ofSeat(seat)[0]).toMatchObject({
        stepId: 'gate-test',
        cycle: 2,
        priorComments: comments,
      });
    }
    expect(ofSeat('test_producer#consolidator')[0]?.panel).toMatchObject({
      role: 'consolidator',
      memberRecordIds: ['test_producer~m1-1', 'test_producer~m2-1'],
    });
    // The reviewer is outside the test set: only the producer was resolved, at the gate's level.
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0]?.[0]).toMatchObject({
      activityTypes: ['test_producer'],
      level: 2,
    });
    // The producer's record stands for its turn; its members' do not.
    expect(out.activityRecordIds).toContain('test_producer#consolidator-1');
    expect(out.activityRecordIds.filter((id) => id.includes('~m'))).toEqual([]);
  });

  it("`consolidator` after a members' turn in the gate: it merges that run's members again", async () => {
    const { out, seats, ofSeat } = await reviseRun('panel', 'consolidator');
    expect(out.status).toBe('success');
    expect(seats(2)).toEqual([
      'test_producer~m1',
      'test_producer~m2',
      'test_producer#consolidator',
      'test_reviewer',
    ]);
    expect(seats(3)).toEqual(['test_producer#consolidator', 'test_reviewer']);
    const second = ofSeat('test_producer#consolidator')[1];
    expect(second).toMatchObject({
      stepId: 'gate-test',
      cycle: 3,
      priorComments: ['[cycle 1][test_reviewer] fix it (1)', '[cycle 2][test_reviewer] fix it (2)'],
    });
    expect(second?.panel).toEqual({
      role: 'consolidator',
      agentId: 'agent-test-consolidator',
      assignmentId: 'row-test',
      level: 2,
      memberRecordIds: ['test_producer~m1-1', 'test_producer~m2-1'],
      panelKeys: ['m1', 'm2'],
    });
  });
});

// ── the design panel, on its real marker (mvp-rework 09) ──────────────────

const DESIGN_PANEL: Panel = {
  assignmentId: 'row-design',
  consolidatorAgentId: 'agent-opus',
  members: [
    { key: 'm1', agentId: 'agent-opus', family: 'anthropic' },
    { key: 'm2', agentId: 'agent-sol-low', family: 'openai' },
  ],
  reviseBy: 'consolidator',
};

function designStep(): Extract<WorkflowStepRow, { kind: 'activity' }> {
  return {
    id: 'step-design',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'activity',
    activityType: 'solution_architect',
    config: { parameters: {} },
  };
}

// The CR's state as the workflow keeps it: the carry map on it, across attempts of the step.
function designState() {
  return {
    ...staleCtx(),
    panelCarry: new Map<number, readonly { key: string; agentId: string; recordId: string }[]>(),
  };
}

// One attempt of the design step on the real marker, with the panel bound as given.
async function designAttempt(
  state: ReturnType<typeof designState>,
  run: ReturnType<typeof scriptedExec>,
  panel: Panel = DESIGN_PANEL,
) {
  const patched = vi.fn<PatchCheck>().mockReturnValue(true);
  const out = await runActivity(state, designStep(), run.exec, NO_HUMAN, patched, {
    resolve: resolver({ solution_architect: { kind: 'panel', panel } }),
  });
  return { out, patched };
}

const CONSOLIDATOR = 'solution_architect#consolidator';

// The carry the first attempt leaves when its consolidator fails.
async function parkedOnConsolidator() {
  const state = designState();
  const run = scriptedExec({
    [CONSOLIDATOR]: [{ status: 'failed', errorMessage: 'gave up' }, ok(designOutput(false))],
  });
  await designAttempt(state, run);
  return { state, run };
}

describe('runActivity — the design panel on `design-panel` (09)', () => {
  it('runs two members then the consolidator with their records, and keeps nothing', async () => {
    const state = designState();
    const run = scriptedExec({ [CONSOLIDATOR]: [ok(designOutput(false))] });
    const { out, patched } = await designAttempt(state, run);
    expect(patched).toHaveBeenCalledWith('design-panel');
    expect(run.seats()).toEqual(['solution_architect~m1', 'solution_architect~m2', CONSOLIDATOR]);
    expect(run.ofSeat(CONSOLIDATOR)[0]?.panel).toMatchObject({
      role: 'consolidator',
      memberRecordIds: ['solution_architect~m1-1', 'solution_architect~m2-1'],
      panelKeys: ['m1', 'm2'],
    });
    expect(out.status).toBe('success');
    expect(out.activityRecordIds).toEqual([`${CONSOLIDATOR}-1`]);
    expect(state.panelCarry.size).toBe(0);
  });

  it.each([
    ['failed', { status: 'failed', errorMessage: 'the model gave up' }],
    ['blocked (stepped in)', { status: 'blocked', errorMessage: 'stepped in' }],
  ] as const)('a %s consolidator parks; the next attempt runs the consolidator alone on the same records', async (_, stopped) => {
    const state = designState();
    const run = scriptedExec({ [CONSOLIDATOR]: [stopped, ok(designOutput(false))] });
    const first = await designAttempt(state, run);
    expect(first.out.status).toBe(stopped.status);
    expect(state.panelCarry.get(2)).toEqual([
      { key: 'm1', agentId: 'agent-opus', recordId: 'solution_architect~m1-1' },
      { key: 'm2', agentId: 'agent-sol-low', recordId: 'solution_architect~m2-1' },
    ]);

    const second = await designAttempt(state, run);
    expect(second.out.status).toBe('success');
    // No member ran again: the second attempt is the consolidator's one call.
    expect(run.seats()).toEqual([
      'solution_architect~m1',
      'solution_architect~m2',
      CONSOLIDATOR,
      CONSOLIDATOR,
    ]);
    expect(run.ofSeat(CONSOLIDATOR)[1]?.panel).toMatchObject({
      memberRecordIds: ['solution_architect~m1-1', 'solution_architect~m2-1'],
      panelKeys: ['m1', 'm2'],
    });
    // A success clears what was kept.
    expect(state.panelCarry.has(2)).toBe(false);
  });

  it('a consolidator that asks waits for the answer, then runs alone again on the same records (05)', async () => {
    const state = designState();
    const run = scriptedExec({ [CONSOLIDATOR]: [ok(designOutput(false))] });
    // The consolidator's first call asks the person; the call the answer starts delivers.
    const exec = vi.fn((input: ExecuteActivityFnInput): Promise<ExecuteActivityFnResult> => {
      if (seatOf(input) === CONSOLIDATOR && input.answerTo === undefined) {
        run.calls.push(input);
        return Promise.resolve({
          activityRecordId: 'consolidator-asked',
          result: {
            status: 'waiting',
            outputData: null as never,
            artifacts: [],
            waiting: {
              ticketId: 'ticket-ask-1',
              slot: {
                changeRequestId: 'cr-panel',
                phaseId: null,
                activityType: 'solution_architect',
                stepKey: 'step-design--solution_architect/cycle-1',
              },
              ask: { askId: 'ask-1' },
            },
          },
        });
      }
      return run.exec(input);
    });
    const waited: [string, string][] = [];
    const human: HumanStepResolver = {
      ...NO_HUMAN,
      awaitAnswer: (stepKey, askId) => {
        waited.push([stepKey, askId]);
        return Promise.resolve();
      },
    };
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const out = await runActivity(state, designStep(), exec, human, patched, {
      resolve: resolver({ solution_architect: { kind: 'panel', panel: DESIGN_PANEL } }),
    });

    expect(waited).toEqual([['step-design--solution_architect/cycle-1', 'ask-1']]);
    // Two members, then the consolidator twice — no member ran again for the answer.
    expect(run.seats()).toEqual([
      'solution_architect~m1',
      'solution_architect~m2',
      CONSOLIDATOR,
      CONSOLIDATOR,
    ]);
    const [asking, answered] = run.ofSeat(CONSOLIDATOR);
    expect(answered?.answerTo).toBe('ask-1');
    // The same call again: same seat, same step id and cycle, the same member records.
    expect(answered).toEqual({ ...asking, answerTo: 'ask-1' });
    expect(answered?.panel).toMatchObject({
      role: 'consolidator',
      memberRecordIds: ['solution_architect~m1-1', 'solution_architect~m2-1'],
      panelKeys: ['m1', 'm2'],
    });
    expect(out.status).toBe('success');
    // The step names the asking attempt and the one that delivered.
    // (The scripted exec numbers a seat's records by its calls: the delivering one is its second.)
    expect(out.activityRecordIds).toEqual(['consolidator-asked', `${CONSOLIDATOR}-2`]);
    expect(state.panelCarry.size).toBe(0);
  });

  it('a failed member alone runs again; its failed record is never kept', async () => {
    const state = designState();
    const run = scriptedExec({
      'solution_architect~m2': [{ status: 'failed', errorMessage: 'boom' }, ok(designOutput(true))],
      [CONSOLIDATOR]: [ok(designOutput(false))],
    });
    const first = await designAttempt(state, run);
    expect(first.out).toMatchObject({
      status: 'failed',
      errorMessage: 'solution_architect panel member m2 produced no verdict: boom',
    });
    expect(state.panelCarry.get(2)).toEqual([
      { key: 'm1', agentId: 'agent-opus', recordId: 'solution_architect~m1-1' },
    ]);
    const second = await designAttempt(state, run);
    expect(second.out.status).toBe('success');
    expect(run.seats().slice(2)).toEqual(['solution_architect~m2', CONSOLIDATOR]);
    expect(run.ofSeat(CONSOLIDATOR)[0]?.panel).toMatchObject({
      memberRecordIds: ['solution_architect~m1-1', 'solution_architect~m2-2'],
      panelKeys: ['m1', 'm2'],
    });
  });

  it('the panel row changed while parked: a replaced, moved or added seat runs; a kept one does not', async () => {
    // m2's agent replaced: m2 runs again, m1 is kept.
    const replaced = await parkedOnConsolidator();
    await designAttempt(replaced.state, replaced.run, {
      ...DESIGN_PANEL,
      members: [
        { key: 'm1', agentId: 'agent-opus', family: 'anthropic' },
        { key: 'm2', agentId: 'agent-grok', family: 'xai' },
      ],
    });
    expect(replaced.run.seats().slice(3)).toEqual(['solution_architect~m2', CONSOLIDATOR]);

    // Reordered: both seats changed agent, so both run.
    const reordered = await parkedOnConsolidator();
    await designAttempt(reordered.state, reordered.run, {
      ...DESIGN_PANEL,
      members: [
        { key: 'm1', agentId: 'agent-sol-low', family: 'openai' },
        { key: 'm2', agentId: 'agent-opus', family: 'anthropic' },
      ],
    });
    expect(reordered.run.seats().slice(3)).toEqual([
      'solution_architect~m1',
      'solution_architect~m2',
      CONSOLIDATOR,
    ]);

    // An added seat runs; the kept two do not, and the consolidator gets all three in order.
    const added = await parkedOnConsolidator();
    await designAttempt(added.state, added.run, {
      ...DESIGN_PANEL,
      members: [...DESIGN_PANEL.members, { key: 'm3', agentId: 'agent-grok', family: 'xai' }],
    });
    expect(added.run.seats().slice(3)).toEqual(['solution_architect~m3', CONSOLIDATOR]);
    expect(added.run.ofSeat(CONSOLIDATOR)[1]?.panel).toMatchObject({
      memberRecordIds: [
        'solution_architect~m1-1',
        'solution_architect~m2-1',
        'solution_architect~m3-1',
      ],
      panelKeys: ['m1', 'm2', 'm3'],
    });
  });

  it('a seat removed while parked is not handed to the consolidator, and nothing runs', async () => {
    const state = designState();
    const run = scriptedExec({
      [CONSOLIDATOR]: [{ status: 'failed', errorMessage: 'gave up' }, ok(designOutput(false))],
    });
    const three: Panel = {
      ...DESIGN_PANEL,
      members: [...DESIGN_PANEL.members, { key: 'm3', agentId: 'agent-grok', family: 'xai' }],
    };
    await designAttempt(state, run, three);
    expect(state.panelCarry.get(2)).toHaveLength(3);
    // The row lost m3 while the step was parked.
    await designAttempt(state, run, DESIGN_PANEL);
    expect(run.seats().slice(4)).toEqual([CONSOLIDATOR]);
    expect(run.ofSeat(CONSOLIDATOR)[1]?.panel).toMatchObject({
      memberRecordIds: ['solution_architect~m1-1', 'solution_architect~m2-1'],
      panelKeys: ['m1', 'm2'],
    });
  });

  it('no carry on the state (a phase, or a history driven without one): every member runs', async () => {
    const run = scriptedExec({
      [CONSOLIDATOR]: [{ status: 'failed', errorMessage: 'gave up' }, ok(designOutput(false))],
    });
    const patched = vi.fn<PatchCheck>().mockReturnValue(true);
    const deps = {
      resolve: resolver({ solution_architect: { kind: 'panel', panel: DESIGN_PANEL } }),
    };
    await runActivity(staleCtx(), designStep(), run.exec, NO_HUMAN, patched, deps);
    await runActivity(staleCtx(), designStep(), run.exec, NO_HUMAN, patched, deps);
    expect(run.ofSeat('solution_architect~m1')).toHaveLength(2);
  });

  it('a history without the marker never resolves the design: it runs its one agent', async () => {
    const state = designState();
    const run = scriptedExec({});
    const resolve = resolver({ solution_architect: { kind: 'panel', panel: DESIGN_PANEL } });
    const out = await runActivity(state, designStep(), run.exec, NO_HUMAN, () => false, {
      resolve,
    });
    expect(resolve).not.toHaveBeenCalled();
    expect(run.seats()).toEqual(['solution_architect']);
    expect(out.status).toBe('success');
  });
});

describe('runGateCycle — the design gate revises with the consolidator alone (09)', () => {
  it('one consolidator call, no members: it revises as a single doer', async () => {
    const run = scriptedExec({
      design_review_l2: [ok(REVISE), ok(APPROVED)],
      [CONSOLIDATOR]: [ok(designOutput(true))],
    });
    const out = await runGateCycle(
      crCtx(),
      designGate(),
      run.exec,
      vi.fn().mockResolvedValue(null),
      NO_HUMAN,
      () => true,
      { resolve: resolver({ solution_architect: { kind: 'panel', panel: DESIGN_PANEL } }) },
    );
    expect(out.status).toBe('success');
    const revise = run.ofSeat(CONSOLIDATOR);
    expect(revise).toHaveLength(1);
    // The gate's turn: its step, the next cycle, the round's comments.
    expect(revise[0]).toMatchObject({
      stepId: designGate().id,
      cycle: 2,
      priorComments: ['[cycle 1][design_review_l2] the rollback order is not stated'],
    });
    // From the binding — its agent, row and level — never a second resolution.
    expect(revise[0]?.panel).toEqual({
      role: 'consolidator',
      agentId: 'agent-opus',
      assignmentId: 'row-design',
      level: 2,
      memberRecordIds: [],
      panelKeys: [],
    });
    expect(run.seats().filter((seat) => seat.includes('~m'))).toEqual([]);
  });
});
