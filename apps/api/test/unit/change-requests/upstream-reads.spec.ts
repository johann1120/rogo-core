// A level activity's upstream, read by id (plan-review-on-the-shared-doer-reviewer-base 3.2): the
// one read every preparation of a run goes through (`review-protocol/upstream-reads.ts`) and the
// gatherer's directive over it (`domain/prior-output.ts`). The patched path reads each id told,
// ownership checked and refusals naming the record (C17); a level it does not name is absent; the
// legacy converter reads only the producers it names; a run told none reads by recency.

import type { UpstreamRef } from '@rogo/api-schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  collectPriorOutput,
  priorOutputsByUpstream,
  type UpstreamReads,
} from '../../../src/change-requests/core/domain/prior-output.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  registerPriorOutputReader,
  resetPriorOutputReader,
} from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import {
  completionExecutionFactsIn,
  exactDesignRunReferences,
  reviewedRefIn,
  upstreamRefsIn,
} from '../../../src/change-requests/core/review-protocol/exact-design-delivery.js';
import {
  levelDoerTypes,
  runUpstreamOf,
  toldUpstream,
} from '../../../src/change-requests/core/review-protocol/upstream-reads.js';
import { resetStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { FakePriorOutputReader } from '../../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const CR = 'cr-up';
const at = new Date('2026-11-09T08:00:00.000Z');

function record(
  over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id' | 'activityType'>,
): ActivityRecordRow {
  return {
    changeRequestId: CR,
    phaseId: null,
    agentId: 'agent',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: { stepKey: `${over.id}/cycle-1` },
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}

// A doer's delivery as the writer lays it out: its contract, its level, its payload.
function delivery(contractId: string, levelId: string, summary: string): Record<string, unknown> {
  return {
    shape: 'structured',
    summary,
    contractId,
    identity: { side: 'doer', levelId },
    payload: { summary: [summary] },
    delivered: { documents: [] },
  };
}

const ARCHITECT = record({
  id: 'arch-1',
  activityType: 'solution_architect',
  outputData: delivery('solution_design@1', 'architect', 'accepted design'),
});
const PLANNER = record({
  id: 'plan-1',
  activityType: 'release_planner',
  outputData: delivery('release_plan@1', 'planner', 'accepted plan'),
});
const NEWER = record({
  id: 'arch-2',
  activityType: 'solution_architect',
  outputData: delivery('solution_design@1', 'architect', 'newer, never accepted'),
  completedAt: new Date('2026-11-09T09:00:00.000Z'),
});
const RECORDS = [ARCHITECT, PLANNER, NEWER];

function reads(
  told: { upstream?: UpstreamRef[]; reviewed?: UpstreamRef },
  records: readonly ActivityRecordRow[] = RECORDS,
): UpstreamReads {
  const run = runUpstreamOf(told, { changeRequestId: CR, records, definition: null });
  if (run === undefined) throw new Error('the run was told nothing');
  return run.reads;
}

// A `prior_output` directive on one activity type.
function directive(activityType: string, required = false) {
  return { activity_type: activityType, required };
}

beforeAll(() => {
  registerActivityContracts();
});
afterAll(() => {
  resetStructuredContracts();
});

describe('runUpstreamOf — the patched path', () => {
  it('reads each id told, by the activity type its record is of, and records the ancestors as told', () => {
    const upstream = [{ level: 'architect', recordId: 'arch-1' }];
    const reviewed = { level: 'planner', recordId: 'plan-1' };
    const run = runUpstreamOf(
      { upstream, reviewed },
      { changeRequestId: CR, records: RECORDS, definition: null },
    );
    expect([...(run?.reads.deliveries.keys() ?? [])]).toEqual([
      'solution_architect',
      'release_planner',
    ]);
    expect(run?.reads.deliveries.get('solution_architect')?.recordId).toBe('arch-1');
    expect(run?.recorded).toEqual(upstream);
  });

  it('knows every level’s doer from the registered contracts, none by name', () => {
    expect([...levelDoerTypes()].toSorted((a, b) => a.localeCompare(b))).toEqual([
      'detailed_design',
      'developer',
      'release_planner',
      'solution_architect',
    ]);
  });

  it.each([
    ['missing', [], 'is missing, foreign, or unsuccessful'],
    [
      'foreign',
      [{ ...ARCHITECT, changeRequestId: 'cr-other' }],
      'is missing, foreign, or unsuccessful',
    ],
    ['failed', [{ ...ARCHITECT, status: 'failed' }], 'is missing, foreign, or unsuccessful'],
    [
      'still running',
      [{ ...ARCHITECT, completedAt: null }],
      'is missing, foreign, or unsuccessful',
    ],
    [
      'a panel member',
      [{ ...ARCHITECT, inputData: { panel: { role: 'member', key: 'm1' } } }],
      'is a panel member',
    ],
    [
      'no doer’s',
      [{ ...ARCHITECT, outputData: { shape: 'structured', contractId: 'plan_review@1' } }],
      "is no doer's delivery",
    ],
    [
      'another level’s',
      [{ ...ARCHITECT, outputData: delivery('solution_design@1', 'planner', 'x') }],
      "is the planner level's",
    ],
  ] as const)('refuses a record that is %s, naming it', (_name, records, reason) => {
    expect(() =>
      reads({ upstream: [{ level: 'architect', recordId: 'arch-1' }] }, records),
    ).toThrow(`Upstream unavailable: upstream architect delivery (record arch-1) ${reason}`);
  });

  it('refuses two deliveries of one producer', () => {
    expect(() =>
      reads({
        upstream: [
          { level: 'architect', recordId: 'arch-1' },
          { level: 'architect', recordId: 'arch-2' },
        ],
      }),
    ).toThrow(/upstream names two solution_architect deliveries \(record arch-2\)/);
  });

  it('reads a persisted reference as stored, and refuses a malformed one', () => {
    expect(upstreamRefsIn()).toBeUndefined();
    expect(reviewedRefIn()).toBeUndefined();
    expect(upstreamRefsIn([{ level: 'architect', recordId: 'arch-1' }])).toEqual([
      { level: 'architect', recordId: 'arch-1' },
    ]);
    for (const bad of [null, {}, [{ level: '', recordId: 'arch-1' }], [{ recordId: 'arch-1' }]])
      expect(() => upstreamRefsIn(bad)).toThrow(/Upstream unavailable: upstream reference/);
    expect(() => reviewedRefIn({ level: 'planner' })).toThrow(/malformed/);
    expect(toldUpstream({})).toBe(false);
    expect(toldUpstream({ upstream: [] })).toBe(true);
  });
});

describe('a level doer’s prior output by id', () => {
  const store = createInMemoryStore();
  beforeAll(() => {
    for (const row of RECORDS) store.activityRecords.set(row.id, row);
    registerPriorOutputReader(new FakePriorOutputReader(store));
  });
  afterAll(() => {
    resetPriorOutputReader();
  });

  it('reads the accepted record, never the newer one, and by recency without an upstream', async () => {
    const byId: Record<string, Record<string, unknown>> = {};
    await collectPriorOutput(
      byId,
      directive('solution_architect'),
      'plan_review_l2',
      CR,
      reads({ upstream: [{ level: 'architect', recordId: 'arch-1' }] }),
    );
    expect(byId['solution_architect']?.['summary']).toBe('accepted design');
    const recency: Record<string, Record<string, unknown>> = {};
    await collectPriorOutput(recency, directive('solution_architect'), 'plan_review_l2', CR);
    expect(recency['solution_architect']?.['summary']).toBe('newer, never accepted');
  });

  it('a level its upstream does not name is absent, and a required one refuses', async () => {
    const told = reads({ upstream: [{ level: 'planner', recordId: 'plan-1' }] });
    const into: Record<string, Record<string, unknown>> = {};
    await collectPriorOutput(into, directive('solution_architect'), 'plan_review_l2', CR, told);
    expect(into).not.toHaveProperty('solution_architect');
    await expect(
      collectPriorOutput(into, directive('solution_architect', true), 'plan_review_l2', CR, told),
    ).rejects.toThrow(/requires the prior output of "solution_architect"/);
  });

  it('a directive on no level’s doer reads by recency still', async () => {
    store.activityRecords.set('intake', {
      ...record({ id: 'intake', activityType: 'request_intake' }),
      outputData: { shape: 'structured', summary: 'the intake', payload: {} },
    });
    const into: Record<string, Record<string, unknown>> = {};
    await collectPriorOutput(
      into,
      directive('request_intake'),
      'plan_review_l2',
      CR,
      reads({ upstream: [{ level: 'architect', recordId: 'arch-1' }] }),
    );
    expect(into['request_intake']?.['summary']).toBe('the intake');
  });

  it('a host’s prior outputs: each level doer’s entry is the accepted delivery or none', () => {
    const prior = {
      solution_architect: { summary: 'newer, never accepted' },
      detailed_design: { summary: 'a detail the upstream does not name' },
      request_intake: { summary: 'kept' },
      'developer@phase-1': { summary: 'kept: phase-scoped' },
    };
    const output = priorOutputsByUpstream(
      prior,
      reads({ upstream: [{ level: 'architect', recordId: 'arch-1' }] }),
    );
    expect(output['solution_architect']?.['summary']).toBe('accepted design');
    expect(output).not.toHaveProperty('detailed_design');
    expect(output['request_intake']).toEqual({ summary: 'kept' });
    expect(output['developer@phase-1']).toEqual({ summary: 'kept: phase-scoped' });
  });
});

// A developer delivery in a phase (null: at change-request scope), and a ref to one.
function developerAt(id: string, phaseId: string | null, summary: string): ActivityRecordRow {
  return record({
    id,
    activityType: 'developer',
    phaseId,
    outputData: { ...delivery('developer@1', 'developer', summary), functionalAreaCheck: summary },
  });
}
function ref(recordId: string): UpstreamRef {
  return { level: 'developer', recordId };
}

function phaseRefs(references: UpstreamRef[]) {
  return { upstream: [], phaseDeliveries: { level: 'developer', references } };
}

describe('declared completion reads', () => {
  const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
  const accepted = developerAt('accepted', 'phase-1', 'accepted');
  const newer = developerAt('newer', 'phase-1', 'newer but not accepted');
  const fix = developerAt('accepted-fix', null, 'accepted whole-change fix');
  const all = [...RECORDS, accepted, newer, fix];

  it('retains a phase delivery’s recorded plan revision beside a newer dispatch ancestor', () => {
    const oldPlan = {
      ...PLANNER,
      id: 'plan-old',
      outputData: delivery('release_plan@1', 'planner', 'original plan'),
    };
    const phase = {
      ...accepted,
      outputData: {
        ...accepted.outputData,
        upstream: [{ level: 'planner', recordId: oldPlan.id }],
      },
    };
    const run = runUpstreamOf(
      {
        upstream: [{ level: 'planner', recordId: PLANNER.id }],
        reviewed: ref(phase.id),
        phaseDeliveries: { level: 'developer', references: [ref(phase.id)] },
      },
      {
        changeRequestId: CR,
        records: [...all.filter((item) => item.id !== phase.id), oldPlan, phase],
        definition,
      },
    );
    expect(run?.reads.deliveries.get('release_planner')?.recordId).toBe('plan-1');
    expect(run?.reads.deliveriesById?.get('plan-old')?.output).toEqual(oldPlan.outputData);
    expect(run?.reads.deliveriesById?.get(phase.id)?.output).toEqual(phase.outputData);
  });

  it('refuses unreadable or missing transitive source references without selecting a newer plan', () => {
    const input = {
      upstream: [{ level: 'planner', recordId: PLANNER.id }],
      reviewed: ref(accepted.id),
      phaseDeliveries: { level: 'developer', references: [ref(accepted.id)] },
    };
    for (const upstream of [
      [{ level: 'planner', recordId: 'missing-old-plan' }],
      [{ level: 12 }],
    ]) {
      const broken = { ...accepted, outputData: { ...accepted.outputData, upstream } };
      expect(() =>
        runUpstreamOf(input, {
          changeRequestId: CR,
          records: [...all.filter((item) => item.id !== broken.id), broken],
          definition,
        }),
      ).toThrow(/missing|malformed/);
    }
  });

  it('keeps the exact current producer and prior phase view separate', () => {
    const run = runUpstreamOf(
      {
        upstream: [{ level: 'planner', recordId: PLANNER.id }],
        reviewed: ref(accepted.id),
        phaseDeliveries: { level: 'developer', references: [ref(accepted.id)] },
      },
      { changeRequestId: CR, records: all, definition, activityType: 'local_verification' },
    );
    expect(run?.reads.deliveries.get('developer')?.recordId).toBe('accepted');
    expect(run?.reads.acceptedPhases?.phases.map((phase) => phase.recordId)).toEqual(['accepted']);
    expect(run?.reads.deliveries.get('release_planner')?.recordId).toBe('plan-1');
    expect(run?.reads.aggregate).toBeUndefined();
  });

  it('the explicit system aggregate reads phases and exact fix without a reviewer contract', () => {
    const run = runUpstreamOf(
      {
        upstream: [ref(accepted.id), ref(fix.id)],
        aggregateLevel: 'developer',
        phaseDeliveries: { level: 'developer', references: [ref(accepted.id)] },
      },
      { changeRequestId: CR, records: all, definition, activityType: 'local_verification' },
    );
    expect(run?.reads.aggregate).toMatchObject({
      phases: [{ recordId: 'accepted' }],
      fix: { recordId: 'accepted-fix' },
    });
    expect(run?.reads.deliveries.has('developer')).toBe(false);
    expect(run?.reads.acceptedPhases?.fix).toBeNull();
  });

  it('retains an explicit empty accepted phase set instead of inventing recency content', () => {
    const run = runUpstreamOf(
      { upstream: [], phaseDeliveries: { level: 'developer', references: [] } },
      { changeRequestId: CR, records: all, definition },
    );
    expect(run?.reads.acceptedPhases).toEqual({
      level: 'developer',
      producer: 'developer',
      phases: [],
      fix: null,
    });
    expect(
      runUpstreamOf({ upstream: [] }, { changeRequestId: CR, records: all, definition })?.reads
        .acceptedPhases,
    ).toBeUndefined();
  });

  it('refuses phase refs that name a fix, another level, or an unavailable frozen owner', () => {
    expect(() =>
      runUpstreamOf(phaseRefs([ref(fix.id)]), { changeRequestId: CR, records: all, definition }),
    ).toThrow('change-request-scope fix');
    expect(() =>
      runUpstreamOf(phaseRefs([{ level: 'architect', recordId: ARCHITECT.id }]), {
        changeRequestId: CR,
        records: all,
        definition,
      }),
    ).toThrow('different level');
    expect(() =>
      runUpstreamOf(phaseRefs([]), { changeRequestId: CR, records: all, definition: null }),
    ).toThrow('frozen phase-level owner');
  });

  it('retains generation, policy and references on retry and rejects contradictory persisted inputs', () => {
    const fields = {
      completionInput: { level: 'developer', aggregate: true },
      completionGeneration: 0,
      completionPolicy: { revision: 'completion-v1', sources: ['verification' as const] },
      aggregateLevel: 'developer',
      phaseDeliveries: { level: 'developer', references: [ref(accepted.id)] },
      upstream: [ref(accepted.id)],
    };
    const own = record({
      id: 'verify',
      activityType: 'local_verification',
      status: 'running',
      inputData: { stepKey: 'verify/cycle-1', ...fields },
    });
    const input = {
      activityRecordId: own.id,
      activityType: own.activityType,
      changeRequestId: CR,
      phaseId: null,
      stepKey: 'verify/cycle-1',
    };
    expect(exactDesignRunReferences(input, [...all, own])).toMatchObject(fields);
    expect(() =>
      exactDesignRunReferences({ ...input, completionGeneration: 1 }, [...all, own]),
    ).toThrow('contradict');
    expect(() =>
      exactDesignRunReferences(
        { ...input, phaseDeliveries: { level: 'developer', references: [ref(newer.id)] } },
        [...all, own],
      ),
    ).toThrow('contradict');
    expect(() =>
      completionExecutionFactsIn({ phaseDeliveries: { level: 'developer', references: 'bad' } }),
    ).toThrow('malformed');
  });
});

// Phase 5 (5.5): the final review's aggregate. Its contract declares the level it aggregates
// (`crReviewProtocol.aggregates`), so its refs at that level — every phase's developer delivery and,
// from its second round, the change-request-scope fix — are read by their exact ids into its
// aggregate, never one delivery per type; its per-phase and CR-scope directives read them.
describe('the final review’s aggregate (5.5)', () => {
  const PHASE_1 = developerAt('dev-p1', 'ph-1', 'phase one, accepted');
  const PHASE_1_NEWER = {
    ...developerAt('dev-p1-newer', 'ph-1', 'phase one, never accepted'),
    completedAt: new Date('2026-11-09T09:30:00.000Z'),
  };
  const PHASE_2 = developerAt('dev-p2', 'ph-2', 'phase two, accepted');
  const FIX = developerAt('dev-fix', null, 'the CR-scope fix');
  const ALL = [...RECORDS, PHASE_1, PHASE_1_NEWER, PHASE_2, FIX];
  const finalReview = (upstream: UpstreamRef[], records: readonly ActivityRecordRow[] = ALL) =>
    runUpstreamOf(
      { upstream },
      { changeRequestId: CR, records, definition: null, activityType: 'cr_reviewer' },
    );

  const store = createInMemoryStore();
  beforeAll(() => {
    for (const row of ALL) store.activityRecords.set(row.id, row);
    for (const [id, phaseNumber] of [
      ['ph-1', 1],
      ['ph-2', 2],
    ] as const)
      store.implementationPhases.set(id, { id, changeRequestId: CR, phaseNumber } as never);
    registerPriorOutputReader(new FakePriorOutputReader(store));
  });
  afterAll(() => {
    resetPriorOutputReader();
  });

  it('reads each phase’s delivery and the fix by id into the aggregate; the ancestors as any reviewer’s', () => {
    const run = finalReview([
      { level: 'architect', recordId: 'arch-1' },
      ref('dev-p1'),
      ref('dev-p2'),
      ref('dev-fix'),
    ]);
    expect([...(run?.reads.deliveries.keys() ?? [])]).toEqual(['solution_architect']);
    expect(run?.reads.aggregate).toMatchObject({
      level: 'developer',
      producer: 'developer',
      phases: [
        { recordId: 'dev-p1', phaseId: 'ph-1' },
        { recordId: 'dev-p2', phaseId: 'ph-2' },
      ],
      fix: { recordId: 'dev-fix' },
    });
    // What its verdict names: every ref as told.
    expect(run?.recorded).toEqual([
      { level: 'architect', recordId: 'arch-1' },
      ref('dev-p1'),
      ref('dev-p2'),
      ref('dev-fix'),
    ]);
    // First-round ownership: no CR-scope delivery yet.
    expect(finalReview([ref('dev-p1'), ref('dev-p2')])?.reads.aggregate?.fix).toBeNull();
  });

  it('refuses two deliveries of one phase, two fixes, and an id that is no accepted delivery — naming the record', () => {
    expect(() => finalReview([ref('dev-p1'), ref('dev-p1-newer')])).toThrow(
      /two deliveries of phase ph-1 \(record dev-p1-newer\)/,
    );
    const SECOND_FIX = developerAt('dev-fix-2', null, 'another fix');
    expect(() => finalReview([ref('dev-fix'), ref('dev-fix-2')], [...ALL, SECOND_FIX])).toThrow(
      /two change-request-scope deliveries \(record dev-fix-2\)/,
    );
    expect(() => finalReview([ref('no-such-record')])).toThrow(/no-such-record/);
    // Any other reviewer told two developer deliveries is refused as before.
    expect(() =>
      runUpstreamOf(
        { upstream: [ref('dev-p1'), ref('dev-p2')] },
        { changeRequestId: CR, records: ALL, definition: null, activityType: 'code_review_l2' },
      ),
    ).toThrow(/two developer deliveries/);
  });

  it('its per-phase directive reads each phase’s exact delivery, never the phase’s newest; its CR-scope one the fix it was handed, none on the first round', async () => {
    const round1 = finalReview([ref('dev-p1'), ref('dev-p2')])?.reads;
    const into: Record<string, Record<string, unknown>> = {};
    const perPhase = { activity_type: 'developer', required: false, per_phase: true };
    const crScope = {
      activity_type: 'developer',
      required: false,
      cr_level: true,
      fields: ['functionalAreaCheck'],
    };
    await collectPriorOutput(into, perPhase, 'cr_reviewer', CR, round1);
    await collectPriorOutput(into, crScope, 'cr_reviewer', CR, round1);
    expect(Object.keys(into)).toEqual(['developer@phase-1', 'developer@phase-2']);
    expect(into['developer@phase-1']?.['summary']).toBe('phase one, accepted');
    // By recency the newer phase-one record would stand in.
    const recency: Record<string, Record<string, unknown>> = {};
    await collectPriorOutput(recency, perPhase, 'cr_reviewer', CR);
    expect(recency['developer@phase-1']?.['summary']).toBe('phase one, never accepted');
    const round2 = finalReview([ref('dev-p1'), ref('dev-p2'), ref('dev-fix')])?.reads;
    const later: Record<string, Record<string, unknown>> = {};
    await collectPriorOutput(later, crScope, 'cr_reviewer', CR, round2);
    expect(later['developer@cr']).toEqual({ functionalAreaCheck: 'the CR-scope fix' });
  });

  it('a handed delivery of a phase the change request no longer has is refused', async () => {
    const GONE = developerAt('dev-gone', 'ph-gone', 'a superseded phase');
    const told = finalReview([ref('dev-gone')], [...ALL, GONE])?.reads;
    await expect(
      collectPriorOutput(
        {},
        { activity_type: 'developer', required: false, per_phase: true },
        'cr_reviewer',
        CR,
        told,
      ),
    ).rejects.toThrow(/dev-gone is of phase ph-gone, which is no current phase/);
  });
});
