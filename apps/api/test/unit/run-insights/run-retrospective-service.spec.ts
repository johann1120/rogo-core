// The Run Retrospective Service on fakes (_plans/cr-retro/run-retrospective-service.md, Phase 4):
// a completed CR's seal queues its automatic types once, however often it is told; the reconciler
// runs them one at a time and announces each once; a failed CR offers them; a run by hand on an
// unfinished CR reads a snapshot; a CR with no record is refused; a crash between the insert and
// the ask is repaired; a seal before the cutoff queues nothing.

import { randomUUID } from 'node:crypto';

import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import {
  CheckRegistry,
  type RuleCheck,
} from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { AnalysisUsage } from '../../../src/run-insights/core/run-analysis/domain/analysis.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { InMemoryRunRetrospectiveStore } from '../../../src/run-insights/core/run-retrospectives/ports/__fakes__/InMemoryRunRetrospectiveStore.js';
import { RetrospectiveReconciler } from '../../../src/run-insights/core/run-retrospectives/Reconciler.js';
import {
  RetrospectiveRefusedError,
  RunRetrospectiveService,
} from '../../../src/run-insights/core/run-retrospectives/RunRetrospectiveService.js';
import { COST } from '../../../src/run-insights/core/run-retrospectives/types/cost.js';
import { defaultRetrospectiveTypes } from '../../../src/run-insights/core/run-retrospectives/types/index.js';
import { WORKFLOW_IMPROVEMENT } from '../../../src/run-insights/core/run-retrospectives/types/workflow-improvement.js';
import { analysisKinds } from '../../../src/run-insights/infrastructure/analysis-kinds.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const REPO = '00000000-0000-4000-8000-0000000000b1';
const logger = pino({ level: 'silent' });

// Every check id the two types name, each finding nothing but counting attempts.
const CHECK_IDS = [
  'run.numbers@1',
  'cost.unpriced@1',
  'subscriptions.failovers@1',
  'submits.rejected@1',
  'documents.unanswered@1',
];

function checks(): CheckRegistry {
  const registry = new CheckRegistry();
  for (const id of CHECK_IDS) {
    const check: RuleCheck = {
      id,
      title: id,
      run: (view) => ({
        status: 'pass',
        findings:
          id === 'documents.unanswered@1'
            ? [
                {
                  category: 'unanswered',
                  target: 'target_documents',
                  severity: 'major',
                  title: 'A blocking document went unanswered',
                  step: 'developer',
                  key: 'rule.x',
                  evidence: [],
                },
              ]
            : [],
        metrics: { attempts: view.attempts.length },
      }),
    };
    registry.register(check);
  }
  return registry.defineSet('audit@11', CHECK_IDS);
}

function summary(id: string, status: string): ChangeRequestSummary {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    unreadable: null,
    id,
    number: 12,
    displayNumber: 'CR-12',
    repositoryId: REPO,
    repositoryName: 'repo',
    title: 'Add a probe',
    status: status as ChangeRequestSummary['status'],
    state: null,
    stage: null,
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    updatedAt: '2026-10-05T00:00:00.000Z',
    startedBy: null,
  };
}

describe('run retrospectives', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let store: InMemoryRunRetrospectiveStore;
  let analysis: RunAnalysisService;
  let service: RunRetrospectiveService;
  let reconciler: RetrospectiveReconciler;
  let crs: Map<string, ChangeRequestSummary>;
  let launched: string[];
  let published: WorkflowEvent[];
  let snapshotOf: Map<string, string>;
  let clock: number;

  beforeEach(() => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    clock = Date.parse('2026-10-05T10:00:00.000Z');
    store = new InMemoryRunRetrospectiveStore({
      findings: () => analyses.findings,
      retrospectivesSince: new Date(0),
      // The test's clock, a millisecond on per row.
      now: () => {
        clock += 1;
        return new Date(clock);
      },
    });
    crs = new Map();
    launched = [];
    published = [];
    snapshotOf = new Map();
    analysis = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: {
        snapshot: (crId) => {
          const recordId = snapshotOf.get(crId);
          return Promise.resolve(recordId === undefined ? null : { recordId });
        },
      },
      analyses,
      findings: analyses,
      checks: checks(),
      launcher: {
        launch: (id) => {
          launched.push(id);
          return Promise.resolve();
        },
      },
      kinds: analysisKinds(),
      logger,
    });
    service = new RunRetrospectiveService({
      analysis,
      store,
      types: defaultRetrospectiveTypes(),
      crs: { summaries: (ids) => Promise.resolve(ids.flatMap((id) => crs.get(id) ?? [])) },
      customerOfRepository: () => Promise.resolve(CUSTOMER),
      logger,
      now: () => new Date(clock),
    });
    reconciler = new RetrospectiveReconciler({
      service,
      analysis,
      store,
      events: {
        publish: (event) => {
          published.push(event);
          return Promise.resolve();
        },
      },
      logger,
      now: () => new Date(clock),
    });
  });

  async function completedCr(status = 'completed') {
    const { recordId, crId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: REPO,
      crStatus: status,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    crs.set(crId, summary(crId, status));
    return { recordId, crId };
  }

  const answer = (analysisId: string, over: AnalysisUsage = {}) =>
    analyses.end(analysisId, {
      state: 'answered',
      answerText: 'The developer was sent back twice.',
      answer: { synopsis: 'x', findings: [] },
      evidence: [],
      usage: {
        costUsd: 0.4,
        tokensInput: 1000,
        tokensOutput: 100,
        model: 'claude-opus-5-5',
        ...over,
      },
    });

  const finishedEvents = () =>
    published.filter((e) => e.type === 'cr.retrospective.finished').map((e) => e.data);

  it('queues a completed CR’s automatic types once, however often it is told', async () => {
    const { recordId, crId } = await completedCr();
    expect(await service.queueAutomatic(recordId)).toBe(2);
    expect(await service.queueAutomatic(recordId)).toBe(0);
    // The backstop sees the same seal and queues nothing more.
    await reconciler.tick();
    const queued = await store.ofChangeRequest(crId);
    expect(queued.map((r) => [r.typeId, r.trigger])).toEqual([
      [WORKFLOW_IMPROVEMENT, 'auto'],
      [COST, 'auto'],
    ]);
  });

  describe('a caller runs a retrospective', () => {
    const requesters = [
      { kind: 'system', id: 'improvement-system' },
      { kind: 'person', id: 'auth0|ada:editor' },
    ] as const;

    it.each(requesters)('keeps the $kind requester on a manual run', async (requester) => {
      const { crId } = await completedCr('failed');
      const run = await service.runFor(crId, COST, requester, CUSTOMER);
      expect(run.created).toBe(true);
      expect(run.retrospective).toMatchObject({
        changeRequestId: crId,
        customerId: CUSTOMER,
        typeId: COST,
        trigger: 'manual',
        requestedBy: requester,
      });
      expect(run.retrospective.analysisId).not.toBeNull();
      expect(await store.ofChangeRequest(crId)).toHaveLength(1);
    });

    it.each(
      requesters,
    )('reuses the automatic run for a $kind caller without making another', async (requester) => {
      const { recordId, crId } = await completedCr();
      const first = await service.runFor(crId, COST, requester, CUSTOMER);
      const again = await service.runFor(crId, COST, requester, CUSTOMER);
      expect(first.created).toBe(false);
      expect(again).toEqual(first);
      expect(first.retrospective).toMatchObject({
        recordId,
        typeId: COST,
        trigger: 'auto',
        requestedBy: { kind: 'service', id: 'run-retrospectives' },
      });
      expect((await store.ofChangeRequest(crId)).filter((row) => row.typeId === COST)).toHaveLength(
        1,
      );
    });

    it('starts one of its own when a note is added, on a completed change request too', async () => {
      const { crId } = await completedCr();
      const run = await service.runFor(crId, COST, requesters[1], CUSTOMER, 'Look at the retries.');
      expect(run.created).toBe(true);
      expect(run.retrospective).toMatchObject({
        trigger: 'manual',
        note: 'Look at the retries.',
        requestedBy: requesters[1],
      });
    });

    it.each(
      requesters,
    )('refuses a $kind caller outside the CR customer before storing or launching', async (requester) => {
      const { crId } = await completedCr();
      await expect(service.runFor(crId, COST, requester, 'another-customer')).rejects.toMatchObject(
        {
          code: 'OUTSIDE_CUSTOMER',
        },
      );
      expect(await store.ofChangeRequest(crId)).toEqual([]);
      expect(launched).toEqual([]);
    });
  });

  it('runs them one after the other, never two at once, and announces each once', async () => {
    const { recordId, crId } = await completedCr();
    await service.queueAutomatic(recordId);

    await reconciler.tick();
    let rows = await store.ofChangeRequest(crId);
    const [first, second] = rows;
    expect(first?.analysisId).not.toBeNull();
    expect(first?.checksAnalysisId).not.toBeNull();
    expect(second?.analysisId).toBeNull();
    expect(launched).toEqual([first?.analysisId]);
    // The model is asked as the service, inside the CR's customer, its kind the type's, the
    // checks' findings in its primer.
    const asked = await analysis.answerOf(first?.analysisId ?? '');
    expect(asked).toMatchObject({
      asker: { kind: 'service', name: 'run-retrospectives', customerId: CUSTOMER },
      customerId: CUSTOMER,
      kind: WORKFLOW_IMPROVEMENT,
      recordIds: [recordId],
    });
    expect(asked?.primer).toContain('A blocking document went unanswered');

    // Still running: the next tick starts nothing.
    await reconciler.tick();
    expect(launched).toHaveLength(1);
    expect(finishedEvents()).toEqual([]);

    await answer(first?.analysisId ?? '');
    await reconciler.tick();
    rows = await store.ofChangeRequest(crId);
    expect(launched).toEqual([first?.analysisId, rows[1]?.analysisId]);
    expect(finishedEvents()).toEqual([
      { retrospectiveId: first?.id, typeId: WORKFLOW_IMPROVEMENT, state: 'finished' },
    ]);

    // The cost analysis ran on a key route and reported its cache (tokens-and-cost-everywhere 5.2).
    await answer(rows[1]?.analysisId ?? '', { authMode: 'api_key', tokensCachedInput: 250 });
    await reconciler.tick();
    await reconciler.tick();
    expect(finishedEvents()).toHaveLength(2);
    expect(published.every((e) => e.changeRequestId === crId)).toBe(true);
    expect(store.changeRows.map((c) => c.change)).toEqual(['finished', 'finished']);

    const page = await service.page(crId);
    expect(page.retrospectives.map((r) => [r.typeId, r.state])).toEqual([
      [WORKFLOW_IMPROVEMENT, 'finished'],
      [COST, 'finished'],
    ]);
    expect(page.retrospectives[0]).toMatchObject({
      synopsis: 'The developer was sent back twice.',
      cost: { costUsd: 0.4, tokensInput: 1000, model: 'claude-opus-5-5' },
      onSnapshot: false,
    });
    // tokens-and-cost-everywhere 5.2: the cost's usage, split by how the analysis ran. One from
    // before the route was kept falls back to its model's inference (a plan: estimated), its cache
    // unknown; one that recorded its route and cache reads charged, the cache known.
    expect(page.retrospectives[0]?.cost?.usage).toEqual({
      chargedUsd: 0,
      estimatedUsd: 0.4,
      records: 1,
      unpricedRecords: 0,
      lowerBound: null,
      running: false,
      tokens: { in: 1000, cached: null, out: 100 },
      unknownCachedSessions: 1,
    });
    expect(page.retrospectives[1]?.cost?.usage).toMatchObject({
      chargedUsd: 0.4,
      estimatedUsd: 0,
      tokens: { in: 1000, cached: 250, out: 100 },
      unknownCachedSessions: 0,
    });
    expect(page).toMatchObject({ record: 'final', offer: [] });
  });

  it('a failed CR queues none and offers both', async () => {
    const { recordId, crId } = await completedCr('failed');
    expect(await service.queueAutomatic(recordId)).toBe(0);
    const page = await service.page(crId);
    expect(page.types.map((t) => [t.id, t.trigger])).toEqual([
      [WORKFLOW_IMPROVEMENT, 'offered'],
      [COST, 'offered'],
    ]);
    expect(page.offer).toEqual([WORKFLOW_IMPROVEMENT, COST]);

    const offered = await service.request(
      crId,
      COST,
      { kind: 'person', id: 'auth0|ada' },
      'offered',
    );
    expect(offered).toMatchObject({ trigger: 'offered', typeId: COST });
    expect(offered.analysisId).not.toBeNull();
    expect((await service.page(crId)).offer).toEqual([WORKFLOW_IMPROVEMENT]);
  });

  it('never offers on a blocked or running CR; by hand it runs, on a snapshot', async () => {
    const { crId } = await completedCr('implementation');
    const snapshot = await writeFixtureRecord(records, {
      crId,
      customerId: CUSTOMER,
      repositoryId: REPO,
      kind: 'snapshot',
      crStatus: 'implementation',
    });
    // The CR has no final record; the fixture above wrote one, so take it out of the catalog's way.
    const finalOf = records.finalOf.bind(records);
    records.finalOf = async (id) => (id === crId ? null : finalOf(id));
    snapshotOf.set(crId, snapshot.recordId);

    expect((await service.page(crId)).types.every((t) => t.trigger === 'manual')).toBe(true);
    await expect(
      service.request(crId, COST, { kind: 'person', id: 'auth0|ada' }, 'offered'),
    ).rejects.toMatchObject({ code: 'NOT_OFFERED' });
    const byHand = await service.request(
      crId,
      COST,
      { kind: 'person', id: 'auth0|ada' },
      'manual',
      'Why so many tokens?',
    );
    expect(byHand).toMatchObject({
      onSnapshot: true,
      recordId: snapshot.recordId,
      note: 'Why so many tokens?',
    });
    expect((await analysis.answerOf(byHand.analysisId ?? ''))?.question).toContain(
      'The person who ran it adds: Why so many tokens?',
    );
  });

  it('refuses a CR with no record, an unknown type and an unknown CR', async () => {
    const { crId } = await completedCr('implementation');
    const finalOf = records.finalOf.bind(records);
    records.finalOf = async (id) => (id === crId ? null : finalOf(id));
    const by = { kind: 'person', id: 'auth0|ada' } as const;
    await expect(service.request(crId, COST, by, 'manual')).rejects.toMatchObject({
      code: 'NO_RECORD',
    });
    await expect(service.request(crId, 'nope@1', by, 'manual')).rejects.toMatchObject({
      code: 'UNKNOWN_TYPE',
    });
    await expect(service.request('no-such-cr', COST, by, 'manual')).rejects.toBeInstanceOf(
      RetrospectiveRefusedError,
    );
    expect(store.retrospectives.size).toBe(0);
    expect((await service.page(crId)).record).toBe('none');
  });

  it('a failed analysis fails its retrospective, which can be run again', async () => {
    const { crId } = await completedCr('failed');
    const by = { kind: 'person', id: 'auth0|ada' } as const;
    const first = await service.request(crId, COST, by, 'manual');
    await analyses.end(first.analysisId ?? '', { state: 'failed', error: 'the model refused' });
    await reconciler.tick();
    expect(finishedEvents()).toEqual([
      { retrospectiveId: first.id, typeId: COST, state: 'failed' },
    ]);
    const again = await service.request(crId, COST, by, 'manual');
    expect(again.id).not.toBe(first.id);
    const page = await service.page(crId);
    expect(page.retrospectives.map((r) => [r.state, r.failure])).toEqual([
      ['failed', 'the model refused'],
      ['running', null],
    ]);
  });

  it('repairs one asked by hand that never reached its ask', async () => {
    const { recordId, crId } = await completedCr();
    // A crash between the insert and the ask: the row and nothing else.
    const orphan = await store.create({
      id: 'orphan',
      changeRequestId: crId,
      customerId: CUSTOMER,
      repositoryId: REPO,
      recordId,
      typeId: COST,
      trigger: 'manual',
      requestedBy: { kind: 'person', id: 'auth0|ada' },
      note: null,
      onSnapshot: false,
    });
    expect(orphan).not.toBeNull();
    await reconciler.tick();
    expect((await store.get('orphan'))?.analysisId).toBeNull();
    clock += 3 * 60_000;
    await reconciler.tick();
    expect((await store.get('orphan'))?.analysisId).not.toBeNull();
  });

  it('a seal from before retrospectives_since queues nothing', async () => {
    const { recordId, crId } = await completedCr();
    store.setRetrospectivesSince(new Date(Date.now() + 60_000));
    expect(await service.queueAutomatic(recordId)).toBe(0);
    await reconciler.tick();
    expect(await store.ofChangeRequest(crId)).toEqual([]);
  });

  it('a retrospective whose checks cannot run still asks, and says so', async () => {
    const { crId } = await completedCr();
    const bare = new RunRetrospectiveService({
      analysis: new RunAnalysisService({
        reader: records,
        catalog: records,
        snapshots: { snapshot: () => Promise.resolve(null) },
        analyses,
        findings: analyses,
        checks: new CheckRegistry(),
        launcher: { launch: () => Promise.resolve() },
        kinds: analysisKinds(),
        logger,
      }),
      store,
      types: defaultRetrospectiveTypes(),
      crs: { summaries: (ids) => Promise.resolve(ids.flatMap((id) => crs.get(id) ?? [])) },
      customerOfRepository: () => Promise.resolve(CUSTOMER),
      logger,
    });
    const r = await bare.request(crId, COST, { kind: 'person', id: 'auth0|ada' }, 'manual');
    expect(r.checksAnalysisId).toBeNull();
    expect((await analysis.answerOf(r.analysisId ?? ''))?.primer).toContain('could not run');
  });
  // _plans/retro-findings-tool.md, 3.1 — the Rogo builds a run ran on, through the Run Analysis
  // Service, the record's one reader.
  describe('the run’s Rogo SHAs', () => {
    const asker = { kind: 'service' as const, name: 'run-retrospectives', customerId: CUSTOMER };

    it('answers each build once, oldest attempt first, and when the first attempt started', async () => {
      const { recordId } = await writeFixtureRecord(records, {
        customerId: CUSTOMER,
        repositoryId: REPO,
        // Listed out of order: the attempts' starts order them.
        attempts: [
          {
            id: 'a3',
            activityType: 'code_review',
            startedAt: '2026-10-02T03:00:00.000Z',
            deploySha: 'bbbbbbb',
          },
          {
            id: 'a1',
            activityType: 'planner',
            startedAt: '2026-10-02T01:00:00.000Z',
            deploySha: 'aaaaaaa',
          },
          {
            id: 'a2',
            activityType: 'developer',
            startedAt: '2026-10-02T02:00:00.000Z',
            deploySha: 'aaaaaaa',
          },
          {
            id: 'a4',
            activityType: 'developer',
            startedAt: '2026-10-02T04:00:00.000Z',
            deploySha: null,
          },
        ],
      });
      expect(await analysis.rogoShasOf(recordId, asker)).toEqual({
        rogoShas: ['aaaaaaa', 'bbbbbbb'],
        firstAttemptAt: new Date('2026-10-02T01:00:00.000Z'),
      });
    });

    it('answers no SHAs for a record from before the field, and null for one that is gone', async () => {
      const { recordId } = await writeFixtureRecord(records, {
        customerId: CUSTOMER,
        repositoryId: REPO,
        withoutRogoShas: true,
        attempts: [{ id: 'a1', activityType: 'developer', startedAt: '2026-10-02T01:00:00.000Z' }],
      });
      expect(await analysis.rogoShasOf(recordId, asker)).toEqual({
        rogoShas: [],
        firstAttemptAt: new Date('2026-10-02T01:00:00.000Z'),
      });
      expect(await analysis.rogoShasOf(randomUUID(), asker)).toBeNull();
    });

    it('answers the target head its run ended on, and none for a record that names no commit', async () => {
      const { recordId } = await writeFixtureRecord(records, {
        customerId: CUSTOMER,
        repositoryId: REPO,
        base: 'b0b0b0b',
        attempts: [{ id: 'a1', activityType: 'developer', deploySha: 'aaaaaaa' }],
      });
      expect(await analysis.rogoShasOf(recordId, asker)).toMatchObject({
        rogoShas: ['aaaaaaa'],
        targetHead: 'b0b0b0b',
      });
      const { recordId: bare } = await writeFixtureRecord(records, {
        customerId: CUSTOMER,
        repositoryId: REPO,
        attempts: [{ id: 'a1', activityType: 'developer' }],
      });
      expect(await analysis.rogoShasOf(bare, asker)).not.toHaveProperty('targetHead');
    });

    it('lists each finding across with its record, fingerprint, evidence paths and target head', async () => {
      const { recordId, crId } = await writeFixtureRecord(records, {
        customerId: CUSTOMER,
        repositoryId: REPO,
        base: 'b0b0b0b',
        attempts: [{ id: 'a1', activityType: 'developer', deploySha: 'aaaaaaa' }],
      });
      crs.set(crId, summary(crId, 'completed'));
      const retrospective = await store.create({
        id: randomUUID(),
        changeRequestId: crId,
        customerId: CUSTOMER,
        repositoryId: REPO,
        recordId,
        typeId: WORKFLOW_IMPROVEMENT,
        trigger: 'manual',
        requestedBy: { kind: 'person', id: 'ada@example.com' },
        note: null,
        onSnapshot: false,
      });
      if (retrospective === null) throw new Error('created');
      const analysisId = randomUUID();
      await analyses.create({
        id: analysisId,
        asker,
        customerId: CUSTOMER,
        changeRequestId: crId,
        conversationId: null,
        scopeRequest: { recordIds: [recordId] },
        recordIds: [recordId],
        analyst: 'model',
        checks: null,
        kind: WORKFLOW_IMPROVEMENT,
        question: 'q',
        state: 'running',
      });
      const paths = Array.from({ length: 12 }, (_, i) => ({ path: `src/f${String(i)}.ts` }));
      await analyses.add([
        {
          id: randomUUID(),
          analysisId,
          recordId,
          source: 'model',
          checkOrKind: WORKFLOW_IMPROVEMENT,
          step: 'developer',
          category: 'failed_attempt',
          target: 'target_documents',
          key: 'max-turns',
          severity: 'major',
          title: 'The developer ran out of turns',
          fingerprint: 'f'.repeat(64),
          // Repeated paths count once; an item without a path names none; at most 10.
          evidence: [{ path: 'src/f0.ts' }, { attempt: 'a1#1' }, ...paths],
        },
      ]);
      await store.link(retrospective.id, { checksAnalysisId: null, analysisId });
      const page = await service.findingsAcross({ since: new Date(0), open: true, limit: 10 });
      expect(page.rows).toHaveLength(1);
      expect(page.rows[0]).toMatchObject({
        recordId,
        fingerprint: 'f'.repeat(64),
        evidencePaths: paths.slice(0, 10).map((p) => p.path),
        targetHead: 'b0b0b0b',
        rogoShas: ['aaaaaaa'],
      });
    });

    it('refuses a record outside the asker’s customer, unless the asker crosses customers', async () => {
      const { recordId } = await writeFixtureRecord(records, {
        customerId: CUSTOMER,
        attempts: [{ id: 'a1', activityType: 'developer', deploySha: 'aaaaaaa' }],
      });
      await expect(
        analysis.rogoShasOf(recordId, { ...asker, customerId: randomUUID() }),
      ).rejects.toThrow(/outside the asker's customer/);
      expect(
        (await analysis.rogoShasOf(recordId, { kind: 'operator', sub: 'auth0|op' }))?.rogoShas,
      ).toEqual(['aaaaaaa']);
    });
  });
});
