// CorePipelineView over a fake facts reader (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6a): Temporal asked only for started, open CRs, eight at once at most, and
// not at all while the system status says it cannot be reached; the row the
// Dashboard draws; the few-CR states; the areas; the viewer's editor links.

import type { CompiledAreaIndex, CrState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/contract.js';
import type { DetailedDesignGateContext } from '../../../src/change-requests/core/activities/detailed-design/gate.js';
import { nullDetailedDesignPayload } from '../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import {
  at,
  crFacts,
  eventRow,
  recordFacts,
  StaticPipelineFacts,
  ticketFacts,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import { DEFAULT_THRESHOLDS } from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/in-memory-pipeline-view.js';
import type { ChangeRequestFacts } from '../../../src/change-requests/core/pipeline/in-flight/facts.js';
import {
  CorePipelineView,
  type PipelineViewDeps,
} from '../../../src/change-requests/core/pipeline/in-flight/pipeline-view.js';
import { TypicalTimes } from '../../../src/change-requests/core/pipeline/in-flight/typical-times.js';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import type {
  ReadinessCheckResult,
  SystemStatusReport,
} from '../../../src/platform/core/domain/system-status.js';
import type { WorkflowHealth } from '../../../src/shared/core/ports/WorkflowEngine.port.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

const REPO = '00000000-0000-4000-8000-000000000005';
const HEALTHY: WorkflowHealth = {
  stuck: false,
  attempt: 1,
  reason: null,
  pending: null,
  runId: null,
};
const MIN = 60_000;

function report(failing: string[] = []): SystemStatusReport {
  const checks: ReadinessCheckResult[] = ['probe.temporal', 'temporal.worker_queue'].map((id) => ({
    id,
    title: id,
    blocking: false,
    latencyMs: 1,
    passed: !failing.includes(id),
  }));
  return {
    status: failing.length > 0 ? 'degraded' : 'operational',
    version: 't',
    uptimeSeconds: 1,
    checks,
  };
}

function view(
  facts: ChangeRequestFacts[],
  overrides: Partial<PipelineViewDeps> = {},
  // The run's state as the projection has it now, when it differs from what its row holds.
  liveState: (crId: string, state: CrState) => CrState = (_, state) => state,
): { view: CorePipelineView; asked: string[] } {
  const fixtures = new Map(
    facts.map((cr) => [
      cr.id,
      materializeCrFixture({
        crId: cr.id,
        status: cr.status,
        definition: cr.definition,
        records: cr.records,
        phases: cr.phases,
        events: cr.parks,
        tickets: cr.tickets,
        stepIn: cr.stepIn,
        stop: cr.stop,
        updatedAt: cr.createdAt,
        completedAt: cr.completedAt,
        prUrl: cr.prUrl,
      }),
    ]),
  );
  const projected = facts.map((cr) => {
    const fixture = fixtures.get(cr.id);
    if (fixture === undefined) throw new Error('missing declared fixture');
    return { ...cr, projection: fixture.projection };
  });
  const asked: string[] = [];
  const deps: PipelineViewDeps = {
    facts: new StaticPipelineFacts(projected),
    loadStateView: (projection) => {
      const fixture = fixtures.get(projection.state.crId);
      if (fixture === undefined) throw new Error('missing declared fixture');
      const { view: fixed } = fixture;
      return Promise.resolve({ ...fixed, state: liveState(projection.state.crId, fixed.state) });
    },
    health: (id) => {
      asked.push(id);
      return Promise.resolve(HEALTHY);
    },
    systemStatus: () => Promise.resolve(report()),
    areaIndex: () => Promise.resolve(null),
    activityNames: () => Promise.resolve(new Map([['developer', 'Developer']])),
    pendingTickets: () => Promise.resolve([]),
    vscodeLinks: (tickets) =>
      Promise.resolve(new Map(tickets.map((t) => [t.id, `vscode://${t.id}`]))),
    typical: { get: () => ({}) },
    now: () => at(30),
    thresholds: DEFAULT_THRESHOLDS,
    baseOf: (cr) => Promise.resolve(cr.baseSha),
    ...overrides,
  };
  return { view: new CorePipelineView(deps), asked };
}

function developing(overrides: Partial<ChangeRequestFacts> = {}): ChangeRequestFacts {
  return crFacts({
    status: 'implementation',
    phases: [{ id: 'p1', number: 1, status: 'in_progress' }],
    records: [
      recordFacts('developer', 'phase-1--default-phase-1--developer/cycle-1', {
        phaseId: 'p1',
        status: 'in_progress',
        startedAt: at(10),
        completedAt: null,
        lastProgressAt: at(29),
      }),
    ],
    ...overrides,
  });
}

// The closer's record, as it records a merge or an open PR.
const MERGE_SHA = 'a'.repeat(40);

// The closer's record of an integrated close: its PR opened, merged or not.
function integrated(merged: boolean): ChangeRequestFacts['records'][number] {
  return recordFacts('cr_closer', 'default-cr-11--cr_closer/cycle-1', {
    outputData: { merged, integrated: true, prUrl: 'https://github.com/o/r/pull/7' },
  });
}

// The closer's record as it writes it: the merge commit only when it merged.
function closer(merged: boolean): ChangeRequestFacts['records'][number] {
  return recordFacts('cr_closer', 'default-cr-11--cr_closer/cycle-1', {
    outputData: {
      merged,
      prUrl: 'https://github.com/o/r/pull/7',
      mergeSha: merged ? MERGE_SHA : null,
    },
  });
}

describe('Temporal', () => {
  it('is not asked while the system status says it cannot be reached; running work is held', async () => {
    const cr = developing();
    const { view: v, asked } = view([cr], {
      systemStatus: () => Promise.resolve(report(['probe.temporal'])),
    });
    const [row] = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(asked).toEqual([]);
    expect(row?.state).toBe('held');
    expect((await v.states([cr.id])).get(cr.id)?.state).toBe('held');
    expect(asked).toEqual([]);
  });

  it('is asked only about started, open change requests', async () => {
    const open = developing();
    const draft = crFacts({ status: 'draft', startedAt: null });
    const done = crFacts({ status: 'completed', completedAt: at(20) });
    const { view: v, asked } = view([open, draft, done]);
    await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(asked).toEqual([open.id]);
  });

  it('is asked eight at a time at most', async () => {
    const crs = Array.from({ length: 20 }, () => developing());
    let inFlight = 0;
    let most = 0;
    const { view: v } = view(crs, {
      health: async () => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight -= 1;
        return HEALTHY;
      },
    });
    const rows = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(rows).toHaveLength(20);
    expect(most).toBe(8);
  });

  it('a probe that fails leaves the CR decided from the database', async () => {
    const cr = developing();
    const { view: v } = view([cr], { health: () => Promise.reject(new Error('deadline')) });
    expect((await v.states([cr.id])).get(cr.id)?.state).toBe('moving');
  });

  it('a workflow that cannot replay is stuck', async () => {
    const cr = developing();
    const { view: v } = view([cr], {
      health: () =>
        Promise.resolve({
          stuck: true,
          attempt: 3,
          reason: 'nondeterminism',
          pending: null,
          runId: null,
        }),
    });
    expect((await v.states([cr.id])).get(cr.id)).toMatchObject({
      state: 'stuck',
      attention: { kind: 'cannot_replay' },
    });
  });
});

describe('states', () => {
  it('answers each CR asked for; a failed or cancelled one is not in flight', async () => {
    const draft = crFacts({ status: 'draft', startedAt: null });
    const failed = crFacts({ status: 'failed' });
    const cancelled = crFacts({ status: 'cancelled' });
    const done = crFacts({ status: 'completed', completedAt: at(25) });
    const { view: v } = view([draft, failed, cancelled, done]);
    const states = await v.states([draft.id, failed.id, cancelled.id, done.id, 'unknown']);
    expect(Object.fromEntries(states)).toEqual({
      [draft.id]: { state: 'queued', attention: null, since: at(0).toISOString() },
      [failed.id]: { state: null, attention: null, since: null },
      [cancelled.id]: { state: null, attention: null, since: null },
      [done.id]: { state: 'done', attention: null, since: at(25).toISOString() },
    });
  });

  it('reads nothing for nothing asked', async () => {
    const { view: v, asked } = view([developing()]);
    expect((await v.states([])).size).toBe(0);
    expect(asked).toEqual([]);
  });
});

describe('the row', () => {
  it('says where it is, since when, who has it and where the time went', async () => {
    const cr = developing({ costUsd: 1.25, prUrl: null });
    const { view: v } = view([cr]);
    const [row] = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(row).toMatchObject({
      id: cr.id,
      number: 41,
      displayNumber: 'CR-41',
      repositoryId: REPO,
      status: 'implementation',
      station: 'build',
      step: { activityType: 'developer', label: 'Developer', phase: { number: 1, of: 1 } },
      state: 'moving',
      attention: null,
      since: at(10).toISOString(),
      enteredAt: at(10).toISOString(),
      lastProgressAt: at(29).toISOString(),
      slow: null,
      history: [{ station: 'build', ms: 20 * MIN }],
      holder: { kind: 'agent', label: 'dsh qwen3' },
      costUsd: 1.25,
      done: null,
    });
  });

  it('keeps an unpriced cost null', async () => {
    const { view: v } = view([developing({ costUsd: null })]);
    const [row] = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(row?.costUsd).toBeNull();
  });

  it('says a person has it while a ticket waits', async () => {
    const cr = developing({ status: 'blocked' });
    cr.tickets = [ticketFacts('human', 'developer', { assigneeUserId: 'auth0|ann' })];
    const { view: v } = view([cr]);
    const [row] = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(row?.holder).toEqual({ kind: 'person', label: 'auth0|ann' });
  });

  it('is slow over its step’s typical time', async () => {
    const { view: v } = view([developing()], { typical: { get: () => ({ developer: 5 * MIN }) } });
    const [row] = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(row?.slow).toEqual({ typicalMs: 5 * MIN });
    expect(v.typicalTimes()).toEqual({ developer: 5 * MIN });
  });

  it('tells merged from completed with its PR open, as the closer recorded it', async () => {
    const merged = crFacts({ status: 'completed', completedAt: at(20), records: [closer(true)] });
    const open = crFacts({ status: 'completed', completedAt: at(21), records: [closer(false)] });
    const { view: v } = view([merged, open]);
    const rows = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(rows.map((r) => [r.state, r.done, r.holder])).toEqual([
      [
        'done',
        {
          merged: true,
          prUrl: 'https://github.com/o/r/pull/7',
          mergeSha: MERGE_SHA,
          mergedAt: at(3).toISOString(),
          at: at(20).toISOString(),
        },
        null,
      ],
      [
        'done',
        {
          merged: false,
          prUrl: 'https://github.com/o/r/pull/7',
          mergeSha: null,
          mergedAt: null,
          at: at(21).toISOString(),
        },
        null,
      ],
    ]);
  });

  // Phase 5 (1.13): a draft its start has claimed is started work for the hold.
  it('says a draft its start has claimed is claimed, and nothing else', async () => {
    const claimed = crFacts({ status: 'draft', startedAt: null, startedBy: 'system:dispatcher' });
    const draft = crFacts({ status: 'draft', startedAt: null });
    const running = crFacts({ status: 'design', startedBy: 'auth0|ops' });
    const { view: v } = view([claimed, draft, running]);
    const rows = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(rows.map((r) => [r.id, r.claimed])).toEqual([
      [claimed.id, true],
      [draft.id, undefined],
      [running.id, undefined],
    ]);
  });

  // The stop is the row's `stop_after` from the start: a run on its way to its stop designs, so the
  // Dispatcher neither counts nor pauses it as implementing (prod CR-21, 2026-11-10).
  it('carries the stop its start froze before the run reaches it', async () => {
    const onItsWay = crFacts({
      status: 'design',
      startedBy: 'auth0|ops',
      stop: { stopAfter: 'detailed_design', stoppedAt: null, releasedBy: null, releasedAt: null },
    });
    const none = crFacts({ status: 'design', startedBy: 'auth0|ops' });
    const { view: v } = view([onItsWay, none]);
    const rows = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(rows.map((r) => [r.id, r.stop])).toEqual([
      [
        onItsWay.id,
        {
          after: 'detailed_design',
          stoppedAt: null,
          releasedAt: null,
          source: { kind: 'unknown' },
          explanation: expect.objectContaining({ release: 'not_arrived', automation: 'unknown' }),
        },
      ],
      [none.id, undefined],
    ]);
  });

  // prod nexus CR-9: its row still held the arrival a Detailed Design redo had taken it away
  // from, so the Dispatcher released a running change request, was refused, and then held its
  // real arrival an hour. Waiting at the stop is the run's own state, as the release reads it.
  it('says a run that left its stop is not waiting there, whatever its row still holds', async () => {
    const stop = {
      stopAfter: 'detailed_design',
      stoppedAt: at(5),
      releasedBy: null,
      releasedAt: null,
    } as const;
    const waits = crFacts({ status: 'design', startedBy: 'auth0|ops', stop });
    const left = crFacts({ status: 'design', startedBy: 'auth0|ops', stop });
    const { view: v } = view([waits, left], {}, (crId, state) =>
      crId === left.id ? { ...state, park: null } : state,
    );
    const rows = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(rows.map((r) => [r.id, r.stop?.stoppedAt])).toEqual([
      [waits.id, at(5).toISOString()],
      [left.id, null],
    ]);
  });

  // Phase 5 (1.7): only a reader that asks keeps a completed change request whose merge it waits
  // for — integrated by its closer, merged by none, not seen.
  it('keeps a completed one still waited for only when asked, until it is seen', async () => {
    const open = crFacts({ status: 'completed', completedAt: at(1), records: [integrated(false)] });
    const merged = crFacts({
      status: 'completed',
      completedAt: at(1),
      records: [integrated(true)],
    });
    const plain = crFacts({ status: 'completed', completedAt: at(1), records: [closer(false)] });
    const { view: v } = view([open, merged, plain]);
    const ids = async (unmerged?: { seen: string[] }) =>
      (
        await v.inFlight({
          repositoryIds: [REPO],
          doneSince: at(5),
          ...(unmerged !== undefined && { unmerged }),
        })
      ).map((r) => r.id);
    expect(await ids()).toEqual([]);
    expect(await ids({ seen: [] })).toEqual([open.id]);
    expect(await ids({ seen: [open.id] })).toEqual([]);
  });

  it('leaves out what finished before the period asked for', async () => {
    const old = crFacts({ status: 'completed', completedAt: at(1) });
    const { view: v } = view([old]);
    expect(await v.inFlight({ repositoryIds: [REPO], doneSince: at(5) })).toEqual([]);
  });
});

// billing, with payments under it, and docs beside it.
async function areaMap(): Promise<CompiledAreaIndex> {
  const files = new Map([
    ['src/_rogo/policy.yaml', 'functionalArea: billing\nname: Billing\npurpose: Money.\n'],
    [
      'src/payments/_rogo/policy.yaml',
      'functionalArea: payments\nname: Payments\npurpose: Taking it.\nparent: billing\n',
    ],
    ['docs/_rogo/policy.yaml', 'functionalArea: docs\nname: Docs\npurpose: Words.\n'],
  ]);
  return compileAreaIndexFromFiles([...files.keys()], (p) => Promise.resolve(files.get(p) ?? null));
}

describe('areas', () => {
  it('ignores newer historical design records when the projection selects an older accepted delivery', async () => {
    const accepted = recordFacts('detailed_design', 'default-cr-4--detailed_design/cycle-1', {
      outputData: { areas: ['payments'] },
      createdAt: at(2),
    });
    const noise = recordFacts('detailed_design', 'default-cr-4--detailed_design/cycle-2', {
      outputData: { areas: ['wrong-history'] },
      createdAt: at(20),
    });
    const cr = developing({ records: [accepted, noise] });
    const fixture = materializeCrFixture({
      crId: cr.id,
      status: cr.status,
      definition: cr.definition,
      records: cr.records,
    });
    const step = fixture.projection.state.steps['cr/default-cr-4'];
    if (step === undefined) throw new Error('missing frozen design step');
    step.status = 'success';
    step.recordIds = [accepted.id];
    const { view: v } = view([cr], {
      facts: new StaticPipelineFacts([{ ...cr, projection: fixture.projection }]),
    });
    expect((await v.changedAreas([cr.id])).get(cr.id)?.areas.designed).toEqual(['payments']);
  });

  it('uses the loader’s accepted bundled design rather than rescanning historical outputs', async () => {
    const cr = developing({
      design: { architect: null, detailed: { areas: ['human-accepted'] } },
      records: [
        recordFacts('detailed_design', 'default-cr-4--detailed_design/cycle-1', {
          outputData: { areas: ['raw-record-noise'] },
        }),
      ],
    });
    const { view: v } = view([cr]);
    expect((await v.changedAreas([cr.id])).get(cr.id)?.areas.designed).toEqual(['human-accepted']);
  });
  // _plans/mvp-rework/10-cr-orchestration.md, "Designed areas": where the latest detailed design
  // lands — read from the output 07's real `toOutput` writes — beside `declared` and `changed`. A
  // new id the code map does not have yet reads as its parent from the high-level design's map
  // proposal; a new root area as itself; `unmapped` is no area. None before a detailed design.
  it('reads where the detailed design lands, a new area as its parent, a new root as itself', async () => {
    const ctx = {
      highLevel: null,
      documents: { profile: null, ledger: null },
      crDocsDirRel: '_rogo/change-requests/CR-41-x',
      triage: { requiredAnalyses: [] },
    } as unknown as DetailedDesignGateContext;
    const payload = nullDetailedDesignPayload('minimal', {
      highLevel: {
        components: [
          { key: 'P1', name: 'Pay', change: 'new', satisfies: [], areas: ['payments'] },
          { key: 'P2', name: 'Wallet', change: 'new', satisfies: [], areas: ['wallet'] },
          { key: 'P3', name: 'Ledger', change: 'new', satisfies: [], areas: ['ledger'] },
          { key: 'P4', name: 'Loose', change: 'new', satisfies: [], areas: ['unmapped'] },
        ],
        proposedAreas: [],
        riskIds: [],
        derivedIds: [],
      },
      triage: ctx.triage,
    });
    const output = detailedDesignContract.toOutput(payload, ctx);
    const architect = {
      payload: {
        mapProposal: [
          { kind: 'add', functionalArea: 'wallet', parent: 'billing', reason: 'Its own.' },
          { kind: 'add', functionalArea: 'ledger', reason: 'A root of its own.' },
        ],
      },
    };
    const designed = developing({
      declaredAreas: ['docs'],
      records: [
        recordFacts('solution_architect', 'default-cr-2--solution_architect/cycle-1', {
          outputData: architect,
        }),
        recordFacts('detailed_design', 'default-cr-4--detailed_design/cycle-1', {
          outputData: output,
        }),
      ],
    });
    const plain = developing({ declaredAreas: ['docs'] });
    const map = await areaMap();
    const { view: v } = view([designed, plain], { areaIndex: () => Promise.resolve(map) });
    const rows = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(rows.find((r) => r.id === designed.id)?.areas).toEqual({
      declared: ['docs'],
      changed: [],
      unclaimed: 0,
      designed: ['payments', 'billing', 'ledger'],
      // The files its work touches (_plans/dispatcher-keeps-work-moving.md, 6.2): its design's.
      files: {
        paths: ['P1', 'P2', 'P3', 'P4'].flatMap((key) => [`src/${key}.spec.ts`, `src/${key}.ts`]),
        incomplete: [],
      },
    });
    expect(rows.find((r) => r.id === plain.id)?.areas.designed).toBeUndefined();
    expect(rows.find((r) => r.id === plain.id)?.areas.files).toBeUndefined();
    // The work items' chips read the same areas.
    expect((await v.changedAreas([designed.id])).get(designed.id)?.areas.designed).toEqual([
      'payments',
      'billing',
      'ledger',
    ]);
  });

  it('places changed files with today’s map: per area, not declared marked, the rest unclaimed', async () => {
    const cr = developing({
      declaredAreas: ['billing'],
      changedFiles: [
        'src/payments/pay.ts',
        'src/payments/refund.ts',
        'src/app.ts',
        'docs/x.md',
        'README.md',
      ],
    });
    const map = await areaMap();
    const { view: v } = view([cr], { areaIndex: () => Promise.resolve(map) });
    const [row] = await v.inFlight({ repositoryIds: [REPO], doneSince: at(0) });
    expect(row?.areas).toEqual({
      declared: ['billing'],
      changed: [
        // Under the area it declared: declared.
        { areaId: 'payments', files: 2, undeclared: false },
        { areaId: 'billing', files: 1, undeclared: false },
        { areaId: 'docs', files: 1, undeclared: true },
      ],
      unclaimed: 1,
    });
  });

  // Step 2.2 (_plans/functional-areas/functional-area-hierarchy.md): declared and changed
  // compare with meet, both ways — a changed parent counts as declared when its child was named
  // (it was "declaring a child does not cover its parent" before).
  it('declaring a child covers a change in its parent: they meet', async () => {
    const cr = developing({ declaredAreas: ['payments'], changedFiles: ['src/app.ts'] });
    const map = await areaMap();
    const { view: v } = view([cr], { areaIndex: () => Promise.resolve(map) });
    const changed = await v.changedAreas([cr.id]);
    expect(changed.get(cr.id)).toEqual({
      repositoryId: REPO,
      areas: {
        declared: ['payments'],
        changed: [{ areaId: 'billing', files: 1, undeclared: false }],
        unclaimed: 0,
      },
    });
  });

  // Step 2.2: a file counts under every functional area its folder carries, so the counts may
  // sum above the files; step 2.4: a declared former id is read as what it became; a source file
  // only the root's own policy governs is unclaimed (decision 1.5).
  it('central list: every id of a file, former ids resolved, root-governed files unclaimed', async () => {
    const files = new Map([
      [
        '_rogo/functional-area-list.yaml',
        [
          'functionalAreas:',
          '  - { id: money, name: Money, purpose: Paid. }',
          '  - { id: billing, name: Billing, purpose: In., parent: money, formerly: [invoicing] }',
          '  - { id: refunds, name: Refunds, purpose: Back., parent: money }',
          '  - { id: docs, name: Docs, purpose: Words. }',
          '  - { id: shared, name: Shared, purpose: Kernel., crossCutting: true }',
          '',
        ].join('\n'),
      ],
      ['_rogo/policy.yaml', 'functionalAreas: [shared]\n'],
      ['src/_rogo/policy.yaml', 'functionalAreas: [billing, refunds]\n'],
      ['docs/_rogo/policy.yaml', 'functionalAreas: [docs]\n'],
    ]);
    const map = await compileAreaIndexFromFiles([...files.keys()], (p) =>
      Promise.resolve(files.get(p) ?? null),
    );
    const cr = developing({
      declaredAreas: ['invoicing'],
      changedFiles: ['src/pay.ts', 'src/refund.ts', 'docs/x.md', 'README.md'],
    });
    const { view: v } = view([cr], { areaIndex: () => Promise.resolve(map) });
    expect((await v.changedAreas([cr.id])).get(cr.id)?.areas).toEqual({
      declared: ['billing'],
      changed: [
        // Two files, four counts.
        { areaId: 'billing', files: 2, undeclared: false },
        // A sibling of what it declared: siblings do not meet.
        { areaId: 'refunds', files: 2, undeclared: true },
        { areaId: 'docs', files: 1, undeclared: true },
      ],
      unclaimed: 1,
    });
  });

  // Phase 5 (decision 1.9): a changed functional area every file of which is on the central
  // list's hub list is marked — report-only, it holds no other work. One file off the list is
  // enough to hold.
  it('marks a changed functional area reached only through hub files', async () => {
    const files = new Map([
      [
        '_rogo/functional-area-list.yaml',
        [
          'functionalAreas:',
          '  - { id: billing, name: Billing, purpose: In. }',
          '  - { id: docs, name: Docs, purpose: Words. }',
          '  - { id: shared, name: Shared, purpose: Kernel., crossCutting: true }',
          'hubs:',
          '  - src/wiring.ts',
          '  - docs/index.md',
          '',
        ].join('\n'),
      ],
      ['_rogo/policy.yaml', 'functionalAreas: [shared]\n'],
      ['src/_rogo/policy.yaml', 'functionalAreas: [billing]\n'],
      ['docs/_rogo/policy.yaml', 'functionalAreas: [docs]\n'],
    ]);
    const map = await compileAreaIndexFromFiles([...files.keys()], (p) =>
      Promise.resolve(files.get(p) ?? null),
    );
    expect(map.hubs).toEqual(['src/wiring.ts', 'docs/index.md']);
    const cr = developing({
      declaredAreas: ['billing'],
      changedFiles: ['src/wiring.ts', 'docs/index.md', 'docs/guide.md'],
    });
    const { view: v } = view([cr], { areaIndex: () => Promise.resolve(map) });
    expect((await v.changedAreas([cr.id])).get(cr.id)?.areas.changed).toEqual([
      { areaId: 'billing', files: 1, undeclared: false, viaHubsOnly: true },
      { areaId: 'docs', files: 2, undeclared: true },
    ]);
  });

  it('places nothing in a repository with no code map', async () => {
    const cr = crFacts({ status: 'completed', completedAt: at(3), changedFiles: ['a.ts', 'b.ts'] });
    const { view: v } = view([cr]);
    expect((await v.changedAreas([cr.id])).get(cr.id)?.areas).toEqual({
      declared: [],
      changed: [],
      unclaimed: 2,
    });
  });
});

describe('editor links', () => {
  it('asks the links of the pending tickets named, and says null for the rest', async () => {
    const ticket = { id: 't-1' } as InteractiveTicketRow;
    const other = { id: 't-2' } as InteractiveTicketRow;
    let given: readonly InteractiveTicketRow[] = [];
    const { view: v } = view([], {
      pendingTickets: () => Promise.resolve([ticket, other]),
      vscodeLinks: (tickets) => {
        given = tickets;
        return Promise.resolve(new Map(tickets.map((t) => [t.id, `vscode://${t.id}`])));
      },
    });
    const links = await v.editorLinks(['t-1', 'gone'], null);
    expect(given).toEqual([ticket]);
    expect(Object.fromEntries(links)).toEqual({ 't-1': 'vscode://t-1', gone: null });
  });
});

describe('typical times', () => {
  it('keeps each type’s time once refreshed, rounded', async () => {
    const times = new TypicalTimes(
      new StaticPipelineFacts([], new Map([['developer', 1234.6]])),
      () => at(0),
    );
    expect(times.get()).toEqual({});
    await times.refresh();
    expect(times.get()).toEqual({ developer: 1235 });
  });
});

describe('the park it reads', () => {
  it('reads the newest two events it is given, newest first', async () => {
    const cr = developing({ status: 'blocked' });
    cr.parks = [
      eventRow(cr.id, 'cr.blocked', at(26), {
        stepIndex: 2,
        blockKind: 'error',
        reason: 'spent',
        gate: { phaseId: 'p1', producer: 'developer' },
      }),
      eventRow(cr.id, 'cr.gate.max_cycles', at(25), { producer: 'developer', passed: false }, 'p1'),
    ];
    const { view: v } = view([cr]);
    expect((await v.states([cr.id])).get(cr.id)).toMatchObject({
      state: 'stuck',
      attention: { kind: 'gate_parked', gateLabel: 'Code review' },
      since: at(26).toISOString(),
    });
  });
});
