// The Run Audit Service on fakes (_plans/cr-retro/run-audit-service.md, Phase 3): a sealed record
// gets one audit; a second seal and a concurrent call change nothing; a crash after the analysis
// or during the write leaves a claim the sweeper finishes, reusing the analysis; the sweeper
// audits a record whose event was lost; a thrown check counts as a failure; a missing outcome
// makes an incomplete audit. The real Run Analysis Service runs the current set, `audit@14` (CR-17 and the review-cycle checks, plus each design's size), over
// in-memory records. And (CR-17) the sweeper's re-announcement walk repairs a lost announcement,
// once, under its span.

import { randomUUID } from 'node:crypto';

import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  AUDIT_SETS,
  CURRENT_AUDIT_SET,
  registerAuditChecks,
} from '../../../src/run-insights/core/run-audit/check-sets.js';
import { AUDIT_CHECKS } from '../../../src/run-insights/core/run-audit/checks/index.js';
import type { NewRunAudit } from '../../../src/run-insights/core/run-audit/domain.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import type { RunAuditStore } from '../../../src/run-insights/core/run-audit/ports/RunAuditStore.port.js';
import type { RunChecks } from '../../../src/run-insights/core/run-audit/ports/RunChecks.port.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import {
  RunAuditSweeper,
  SETTLE_MS,
  SWEEP_BUDGET,
} from '../../../src/run-insights/core/run-audit/RunAuditSweeper.js';
import { stepInsAssembler } from '../../../src/run-insights/core/run-record/assemble/step-ins.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { RunAuditConsumer } from '../../../src/run-insights/infrastructure/events/run-audit/RunAuditConsumer.js';
import { tracedTick } from '../../../src/run-insights/infrastructure/events/run-audit/sweep-loop.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';

const logger = pino({ level: 'silent' });
type AuditChecks = Pick<RunChecks, 'runChecks' | 'answerOf' | 'findingsOf' | 'resolveScope'>;
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const MINUTE = 60_000;

function sealed(recordId: string): WorkflowEvent {
  return {
    type: 'cr.run_record.sealed',
    correlationId: 'c',
    changeRequestId: randomUUID(),
    occurredAt: new Date().toISOString(),
    data: { recordId },
  } as unknown as WorkflowEvent;
}

describe('the Run Audit Service', () => {
  let records: InMemoryRunRecordStore;
  let analyses: InMemoryAnalysisStore;
  let store: InMemoryRunAuditStore;
  let analysis: RunAnalysisService;
  let clock: number;
  const now = (): Date => new Date(clock);

  function analysisWith(checks: CheckRegistry): RunAnalysisService {
    return new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks,
      logger,
    });
  }

  function serviceOf(over: { checks?: AuditChecks; store?: RunAuditStore } = {}): RunAuditService {
    return new RunAuditService({
      checks: over.checks ?? analysis,
      store: over.store ?? store,
      logger,
      now,
    });
  }

  function sweeperOf(service: RunAuditService, budget?: number): RunAuditSweeper {
    return new RunAuditSweeper({
      service,
      checks: analysis,
      store,
      logger,
      now,
      ...(budget !== undefined && { budget }),
    });
  }

  async function aRecord(): Promise<string> {
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts: [
        {
          id: randomUUID(),
          activityType: 'solution_architect',
          startedAt: '2026-10-02T00:00:00.000Z',
        },
        {
          id: randomUUID(),
          activityType: 'developer',
          status: 'failed',
          startedAt: '2026-10-02T00:05:00.000Z',
        },
      ],
    });
    return recordId;
  }

  beforeEach(() => {
    records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    clock = Date.parse('2026-10-05T12:00:00.000Z');
    store = new InMemoryRunAuditStore({ now });
    analysis = analysisWith(registerAuditChecks(new CheckRegistry()));
  });

  // 04-join-any-session, `audit@8`: a record with a step-in folds its row into the audit, typed.
  it('folds steps.stepped_in@1’s rows into the audit’s step-ins', async () => {
    const { parts } = await stepInsAssembler({
      stepInsOf: () =>
        Promise.resolve([
          {
            id: 'si-1',
            activityRecordId: 'rec-sa-1',
            stepKey: 'design--solution_architect/cycle-1',
            phaseId: null,
            mode: 'steer',
            requestedBy: 'auth0|ann',
            outcome: 'carried_on',
            requestedAt: '2026-10-02T00:01:00.000Z',
            stoppedAt: '2026-10-02T00:01:30.000Z',
            stopWaitMs: 30_000,
            carriedOnAt: '2026-10-02T00:04:30.000Z',
            carryOnResumed: false,
            carryOnRecordId: 'rec-sa-2',
          },
        ]),
    }).assemble({
      changeRequestId: 'cr-1',
      kind: 'final',
      run: { generation: 0, runId: null, endedAt: null },
      cr: null,
      identity: null,
      attempts: [],
      finalHead: null,
    });
    const { recordId } = await writeFixtureRecord(records, { customerId: CUSTOMER, parts });

    const audit = await serviceOf().auditRecord(recordId);

    expect(audit?.checks.find((c) => c.checkId === 'steps.stepped_in@1')).toMatchObject({
      status: 'pass',
    });
    expect(audit?.stepIns).toEqual([
      {
        stepInId: 'si-1',
        activityRecordId: 'rec-sa-1',
        activityType: 'solution_architect',
        phaseId: null,
        mode: 'steer',
        by: 'auth0|ann',
        outcome: 'carried_on',
        requestedAt: new Date('2026-10-02T00:01:00.000Z'),
        stopWaitMs: 30_000,
        chatMs: 180_000,
        carriedOn: true,
        resumed: false,
        carryOnRecordId: 'rec-sa-2',
      },
    ]);
  });

  it('a sealed record gets one audit, and a second seal changes nothing', async () => {
    const recordId = await aRecord();
    const consumer = new RunAuditConsumer(serviceOf());
    await consumer.consume(sealed(recordId));
    await consumer.consume(sealed(recordId));

    expect(store.audits.size).toBe(1);
    expect(analyses.analyses.size).toBe(1);
    const audit = await store.latestOf(recordId);
    expect(audit).toMatchObject({
      recordId,
      checkSet: 'audit@14',
      setVersion: 14,
      rebuild: false,
      crNumber: 12,
      customerId: CUSTOMER,
      crStatus: 'completed',
      complete: true,
      errored: 0,
    });
    expect(audit?.sealedAt).toBeInstanceOf(Date);
    expect(audit?.checks.map((c) => c.checkId)).toEqual(AUDIT_SETS['audit@14']);
    expect(audit?.checks.find((c) => c.checkId === 'steps.failed@1')).toMatchObject({
      status: 'fail',
      severity: 'advisory',
    });
    expect(audit?.advisoryFailed).toBeGreaterThan(0);
    expect(audit?.attempts.map((a) => a.activityType)).toEqual(['solution_architect', 'developer']);
    expect(audit?.numbers).toEqual(
      expect.arrayContaining([{ scope: 'run', key: 'run', metric: 'attempts', value: 2 }]),
    );
    // The findings stay under the audit's analysis.
    const findings = await analysis.findingsOf(audit?.analysisId ?? '');
    expect(findings.some((f) => f.checkOrKind === 'steps.failed@1')).toBe(true);
  });

  it('a consumer that cannot audit logs and acks', async () => {
    const consumer = new RunAuditConsumer(serviceOf());
    await expect(consumer.consume(sealed(randomUUID()))).resolves.toBeUndefined();
    // The record does not exist: the claim stays pending for the sweeper.
    expect([...store.claims.values()].map((c) => c.state)).toEqual(['pending']);
  });

  it('two calls at once give one analysis and one audit', async () => {
    const recordId = await aRecord();
    const service = serviceOf();
    const results = await Promise.all([
      service.auditRecord(recordId),
      service.auditRecord(recordId),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(analyses.analyses.size).toBe(1);
    expect(store.audits.size).toBe(1);
  });

  it('a crash after the analysis leaves a claim the sweeper finishes with that analysis', async () => {
    const recordId = await aRecord();
    const crashing: RunAuditStore = Object.assign(Object.create(store) as RunAuditStore, {
      noteAnalysis: async (...args: Parameters<RunAuditStore['noteAnalysis']>) => {
        await store.noteAnalysis(...args);
        throw new Error('the process died');
      },
    });
    await expect(serviceOf({ store: crashing }).auditRecord(recordId)).rejects.toThrow('died');
    const [claim] = store.claims.values();
    expect(claim).toMatchObject({ state: 'pending', analysisId: expect.any(String) });

    // Not yet stale: the sweeper leaves it.
    expect(await sweeperOf(serviceOf()).tick()).toMatchObject({ taken: 0 });
    clock += 16 * MINUTE;
    expect(await sweeperOf(serviceOf()).tick()).toMatchObject({ taken: 1, audited: 1 });
    expect(analyses.analyses.size).toBe(1);
    expect((await store.latestOf(recordId))?.analysisId).toBe(claim?.analysisId);
  });

  it('a crash during the write leaves a claim the sweeper finishes with that analysis', async () => {
    const recordId = await aRecord();
    const crashing: RunAuditStore = Object.assign(Object.create(store) as RunAuditStore, {
      complete: () => Promise.reject(new Error('connection reset')),
    });
    await expect(serviceOf({ store: crashing }).auditRecord(recordId)).rejects.toThrow('reset');
    expect(store.audits.size).toBe(0);

    clock += 16 * MINUTE;
    await sweeperOf(serviceOf()).tick();
    expect(store.audits.size).toBe(1);
    expect(analyses.analyses.size).toBe(1);
    expect([...store.claims.values()].map((c) => c.state)).toEqual(['done']);
  });

  it('the sweeper audits a record whose event was lost, and walks on from it', async () => {
    const first = await aRecord();
    clock += MINUTE;
    const second = await aRecord();
    const sweeper = sweeperOf(serviceOf());
    expect(await sweeper.tick()).toMatchObject({ audited: 2, failed: 0 });
    expect(await store.doneOf([first, second], 14)).toEqual(new Set([first, second]));
    expect(await store.sweptUntil(14)).not.toBeNull();
    expect(await sweeper.tick()).toMatchObject({ audited: 0 });
  });

  it('the sweeper audits at most its budget a pass, and the next pass goes on', async () => {
    const ids = [await aRecord(), await aRecord(), await aRecord()];
    const sweeper = sweeperOf(serviceOf(), 2);
    expect(await sweeper.tick()).toMatchObject({ audited: 2 });
    expect(await sweeper.tick()).toMatchObject({ audited: 1 });
    expect((await store.doneOf(ids, 14)).size).toBe(3);
  });

  it('one sweeper pass at a time', async () => {
    await store.takeLease('someone else', 10 * MINUTE);
    expect(await sweeperOf(serviceOf()).tick()).toBeNull();
  });

  it('a check that throws is an error, and counts as its failure', async () => {
    const registry = new CheckRegistry();
    for (const check of AUDIT_CHECKS) {
      registry.register(
        check.id === 'documents.unanswered@1'
          ? {
              ...check,
              run: () => {
                throw new Error('a bug in the check');
              },
            }
          : check,
      );
    }
    registry.defineSet('audit@14', AUDIT_SETS['audit@14'] ?? []);
    const recordId = await aRecord();
    const audit = await serviceOf({ checks: analysisWith(registry) }).auditRecord(recordId);
    expect(audit?.checks.find((c) => c.checkId === 'documents.unanswered@1')).toMatchObject({
      status: 'error',
      severity: 'blocking',
      error: 'a bug in the check',
    });
    expect(audit).toMatchObject({ complete: true, errored: 1 });
    expect(audit?.blockingFailed).toBeGreaterThanOrEqual(1);
  });

  it('a missing outcome makes an incomplete audit, counted as a blocking failure', async () => {
    const recordId = await aRecord();
    const whole = await serviceOf({
      checks: analysis,
      store: new InMemoryRunAuditStore({ now }),
    }).auditRecord(recordId);
    const dropping: AuditChecks = {
      answerOf: (id) => analysis.answerOf(id),
      findingsOf: (id) => analysis.findingsOf(id),
      resolveScope: (request, asker) => analysis.resolveScope(request, asker),
      runChecks: async (...args) => {
        const answered = await analysis.runChecks(...args);
        const outcomes = (answered.answer?.['outcomes'] ?? []) as { checkId: string }[];
        return {
          ...answered,
          answer: {
            ...answered.answer,
            outcomes: outcomes.filter((o) => o.checkId !== 'gates.failed@1'),
          },
        };
      },
    };
    const audit = await serviceOf({ checks: dropping }).auditRecord(recordId);
    expect(audit?.complete).toBe(false);
    expect(audit?.checks.map((c) => c.checkId)).not.toContain('gates.failed@1');
    expect(audit?.blockingFailed).toBe((whole?.blockingFailed ?? 0) + 1);
  });

  it('a written audit is announced once, a rebuild is not (improvement-bot.md, 2.1)', async () => {
    const recordId = await aRecord();
    const published: WorkflowEvent[] = [];
    const service = new RunAuditService({
      checks: analysis,
      store,
      logger,
      now,
      events: {
        publish: (event) => {
          published.push(event);
          return Promise.resolve();
        },
      },
    });
    const audit = await service.auditRecord(recordId);
    await service.auditRecord(recordId);
    const rebuilt = await service.auditRecord(await aRecord(), 'audit@1', { rebuild: true });
    expect(rebuilt?.rebuild).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: 'cr.run_audit.audited',
      changeRequestId: audit?.changeRequestId,
      eventId: `run-audit:${audit?.id ?? ''}`,
      data: {
        recordId,
        auditId: audit?.id,
        checkSet: 'audit@14',
        blockingFailed: audit?.blockingFailed,
        advisoryFailed: audit?.advisoryFailed,
        complete: true,
      },
    });
  });

  it('a rebuild is marked, and an unknown set is refused', async () => {
    const recordId = await aRecord();
    const service = serviceOf();
    expect((await service.auditRecord(recordId, 'audit@1', { rebuild: true }))?.rebuild).toBe(true);
    await expect(service.auditRecord(recordId, 'audit@99')).rejects.toThrow(/no audit set/);
  });
});

// CR-17 — the sweeper's re-announcement walk: an audit whose `cr.run_audit.audited` was lost
// between `complete` and the publish is announced by the next pass after it settles (5 minutes),
// once; an announced one is re-published as the same event id, which the log keeps once; a
// rebuild never is; a failed publish keeps the position; and a claim of a set this code does not
// run spends no budget. The audits are written straight to the store under audit@10, so each case
// says only what it is about.
describe('the sweeper re-announces settled audits', () => {
  let store: InMemoryRunAuditStore;
  let events: InMemoryStore;
  let clock: number;
  let failPublish: (event: WorkflowEvent) => boolean;
  const lines: { level: string; msg: string; obj: Record<string, unknown> }[] = [];
  const now = (): Date => new Date(clock);
  const recording = (() => {
    const at =
      (level: string) =>
      (obj: Record<string, unknown>, msg: string): void => {
        lines.push({ level, obj, msg });
      };
    const log: Record<string, unknown> = {
      info: at('info'),
      warn: at('warn'),
      error: at('error'),
      debug: at('debug'),
    };
    log['child'] = () => log;
    return log as unknown as typeof logger;
  })();
  const publisher = {
    publish: async (event: WorkflowEvent): Promise<void> => {
      if (failPublish(event)) throw new Error('redis down');
      await new FakeEventPublisher(events).publish(event);
    },
  };
  const published = (): string[] => events.publishedEvents.map((e) => e.eventId ?? '');

  function service(): RunAuditService {
    return new RunAuditService({
      checks: emptyChecks,
      store,
      logger: recording,
      now,
      events: publisher,
    });
  }

  function sweeper(budget = SWEEP_BUDGET): RunAuditSweeper {
    return new RunAuditSweeper({
      service: service(),
      checks: { finalRecordsSince: () => Promise.resolve({ records: [], next: null }) },
      store,
      logger: recording,
      now,
      budget,
    });
  }

  // A written audit@10 audit, announced live through the publisher unless it is failing.
  async function audited(over: { rebuild?: boolean; setVersion?: number } = {}): Promise<string> {
    const setVersion = over.setVersion ?? 10;
    const recordId = randomUUID();
    const checkSet = `audit@${String(setVersion)}`;
    await store.claim({ recordId, checkSet, setVersion, claimedBy: 'p', staleBefore: now() });
    const written = await store.complete(auditFixture(recordId, checkSet, setVersion, over), 'p');
    if (written === null) throw new Error('not written');
    if (!written.rebuild) {
      try {
        await publisher.publish(liveEvent(written.id));
      } catch {
        // The live announcement was lost: what the walk repairs.
      }
    }
    return written.id;
  }

  beforeEach(() => {
    clock = Date.parse('2026-11-05T10:00:00.000Z');
    store = new InMemoryRunAuditStore({ now });
    events = createInMemoryStore();
    failPublish = () => false;
    lines.length = 0;
  });

  it('an audit whose announcement was lost is announced by the next sweeper pass after it settles, once', async () => {
    failPublish = () => true;
    const id = await audited();
    expect(published()).toEqual([]);
    failPublish = () => false;
    // Not settled yet: nothing is read.
    expect(await sweeper().tick()).toMatchObject({ reannounced: 0 });
    clock += SETTLE_MS + MINUTE;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 1 });
    expect(published()).toEqual([`run-audit:${id}`]);
    expect(events.publishedEvents[0]).toMatchObject({
      type: 'cr.run_audit.audited',
      data: { auditId: id, checkSet: 'audit@10' },
    });
    expect(lines).toContainEqual(
      expect.objectContaining({ level: 'info', msg: 'run_audit.reannounced' }),
    );
    // The position is past it: a later pass re-publishes nothing.
    expect(await sweeper().tick()).toMatchObject({ reannounced: 0 });
    expect(published()).toHaveLength(1);
  });

  it('a pass re-announcing an announced audit adds no second event', async () => {
    const id = await audited();
    expect(published()).toEqual([`run-audit:${id}`]);
    clock += SETTLE_MS + MINUTE;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 1 });
    expect(published()).toEqual([`run-audit:${id}`]);
  });

  it('a rebuild is never re-announced, nor an audit of a set from before the walk', async () => {
    await audited({ rebuild: true });
    failPublish = () => true;
    await audited({ setVersion: 9 });
    failPublish = () => false;
    clock += SETTLE_MS + MINUTE;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 0 });
    expect(published()).toEqual([]);
    expect(await store.announcedThrough()).toBeNull();
  });

  it('a failed re-announce keeps the position and the next pass retries it', async () => {
    failPublish = () => true;
    const first = await audited();
    clock += 1000;
    const second = await audited();
    clock += SETTLE_MS + MINUTE;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 0 });
    expect(await store.announcedThrough()).toBeNull();
    expect(lines).toContainEqual({
      level: 'warn',
      msg: 'run_audit.reannounce_failed',
      obj: { auditId: first, err: expect.any(Error) as Error },
    });
    // Only the second fails now: the first is published and the position stops after it.
    failPublish = (event) => event.eventId === `run-audit:${second}`;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 1 });
    expect((await store.announcedThrough())?.id).toBe(first);
    failPublish = () => false;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 1 });
    expect(published()).toEqual([`run-audit:${first}`, `run-audit:${second}`]);
  });

  it('250 audits within five minutes, 120 of them sharing one audited_at, are all re-announced across three passes, each once, with the position strictly advancing', async () => {
    failPublish = () => true;
    const ids: string[] = [];
    for (let i = 0; i < 250; i += 1) {
      ids.push(await audited());
      clock += 1000;
    }
    await store.stampAudits(ids.slice(60, 180), '2026-11-05T10:01:00.123456Z');
    failPublish = () => false;
    clock = Date.parse('2026-11-05T10:20:00.000Z');
    const positions: string[] = [];
    for (const expected of [100, 100, 50]) {
      expect(await sweeper().tick()).toMatchObject({ reannounced: expected });
      const position = await store.announcedThrough();
      positions.push(`${position?.auditedAt ?? ''}|${position?.id ?? ''}`);
    }
    expect(positions).toEqual(positions.toSorted(byCodeUnits));
    expect(new Set(positions).size).toBe(3);
    expect(await sweeper().tick()).toMatchObject({ reannounced: 0 });
    expect(published().toSorted(byCodeUnits)).toEqual(
      ids.map((id) => `run-audit:${id}`).toSorted(byCodeUnits),
    );
  });

  it('an audit stamped before a committed one but committed after it is re-announced once it settles', async () => {
    failPublish = () => true;
    const committedFirst = await audited();
    await store.stampAudits([committedFirst], '2026-11-05T10:00:00.200000Z');
    // A pass while neither is settled reads nothing.
    clock = Date.parse('2026-11-05T10:00:01.000Z');
    expect(await sweeper().tick()).toMatchObject({ reannounced: 0 });
    // Committed later, stamped earlier (its transaction began first).
    const committedLater = await audited();
    await store.stampAudits([committedLater], '2026-11-05T10:00:00.100000Z');
    failPublish = () => false;
    clock = Date.parse('2026-11-05T10:06:00.000Z');
    expect(await sweeper().tick()).toMatchObject({ reannounced: 2 });
    expect(published()).toEqual([`run-audit:${committedLater}`, `run-audit:${committedFirst}`]);
  });

  it('an audit whose announcement was lost before the first pass is re-announced after a crash and an hour of downtime', async () => {
    failPublish = () => true;
    const id = await audited();
    failPublish = () => false;
    // No pass ran before the crash; a fresh process starts an hour later with no position.
    clock += 60 * MINUTE;
    expect(await store.announcedThrough()).toBeNull();
    expect(await sweeper().tick()).toMatchObject({ reannounced: 1 });
    expect(published()).toEqual([`run-audit:${id}`]);
  });

  it('a crash after publishing but before the position is saved only repeats the same event ids', async () => {
    failPublish = () => true;
    const ids = [await audited(), await audited()];
    failPublish = () => false;
    clock += SETTLE_MS + MINUTE;
    const save = store.setAnnouncedThrough.bind(store);
    store.setAnnouncedThrough = () => Promise.reject(new Error('the process died'));
    await expect(sweeper().tick()).rejects.toThrow('died');
    expect(await store.announcedThrough()).toBeNull();
    store.setAnnouncedThrough = save;
    expect(await sweeper().tick()).toMatchObject({ reannounced: 2 });
    // Both share one audited_at, so the walk orders them by id; each id appears once.
    expect(published().toSorted(byCodeUnits)).toEqual(
      ids.map((id) => `run-audit:${id}`).toSorted(byCodeUnits),
    );
  });

  it('a stale claim of a set this code does not know spends no budget and blocks no supported audit', async () => {
    await store.claim({
      recordId: randomUUID(),
      checkSet: 'audit@999',
      setVersion: 999,
      claimedBy: 'a newer release',
      staleBefore: now(),
    });
    const supported = randomUUID();
    await store.claim({
      recordId: supported,
      checkSet: 'audit@10',
      setVersion: 10,
      claimedBy: 'a crashed caller',
      staleBefore: now(),
    });
    clock += 16 * MINUTE;
    const audits: string[] = [];
    const sweep = new RunAuditSweeper({
      service: {
        auditRecord: (recordId) => {
          audits.push(recordId);
          return Promise.resolve(null);
        },
        announceAgain: () => Promise.resolve(true),
      },
      checks: { finalRecordsSince: () => Promise.resolve({ records: [], next: null }) },
      store,
      logger: recording,
      now,
      budget: 1,
    });
    expect(await sweep.tick()).toMatchObject({ taken: 1 });
    expect(audits).toEqual([supported]);
    expect(lines).toContainEqual({
      level: 'warn',
      msg: 'run_audit.sweep.unknown_sets',
      obj: { count: 1, setVersions: [999] },
    });
  });

  it('logs the pass with its re-announced count', async () => {
    failPublish = () => true;
    await audited();
    failPublish = () => false;
    clock += SETTLE_MS + MINUTE;
    await sweeper().tick();
    expect(lines).toContainEqual({
      level: 'info',
      msg: 'run_audit.swept',
      obj: { set: CURRENT_AUDIT_SET, taken: 0, audited: 0, failed: 0, reannounced: 1 },
    });
  });
});

describe('the sweep tick’s span', () => {
  const exporter = new InMemorySpanExporter();
  let provider: NodeTracerProvider;

  beforeAll(() => {
    provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    provider.register();
  });
  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
  });
  beforeEach(() => {
    exporter.reset();
  });

  it('carries the set and the pass’s counts, and ends', async () => {
    const result = { taken: 1, audited: 2, failed: 0, reannounced: 5 };
    await tracedTick({ tick: () => Promise.resolve(result), setName: 'audit@10' });
    const [span] = exporter.getFinishedSpans();
    expect(span?.name).toBe('run_audit.sweep');
    expect(span?.attributes).toEqual({
      'rogo.run_audit.set': 'audit@10',
      'rogo.run_audit.taken': 1,
      'rogo.run_audit.audited': 2,
      'rogo.run_audit.failed': 0,
      'rogo.run_audit.reannounced': 5,
    });
  });

  it('is ERROR on a throw, and still ends', async () => {
    await expect(tracedTick({ tick: () => Promise.reject(new Error('db down')) })).rejects.toThrow(
      'db down',
    );
    const [span] = exporter.getFinishedSpans();
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
    expect(span?.attributes['rogo.run_audit.set']).toBe(CURRENT_AUDIT_SET);
  });
});

// The (audited_at, id) text order the walk keeps: code units, as Postgres orders uuids.
function byCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const emptyChecks: AuditChecks = {
  runChecks: () => Promise.reject(new Error('no checks run here')),
  answerOf: () => Promise.resolve(null),
  findingsOf: () => Promise.resolve([]),
  resolveScope: () => Promise.reject(new Error('no scope here')),
};

function liveEvent(auditId: string): WorkflowEvent {
  return {
    type: 'cr.run_audit.audited',
    correlationId: 'c',
    changeRequestId: randomUUID(),
    occurredAt: new Date().toISOString(),
    eventId: `run-audit:${auditId}`,
    data: { auditId },
  } as unknown as WorkflowEvent;
}

function auditFixture(
  recordId: string,
  checkSet: string,
  setVersion: number,
  over: { rebuild?: boolean },
): NewRunAudit {
  return {
    id: randomUUID(),
    recordId,
    checkSet,
    setVersion,
    analysisId: randomUUID(),
    rebuild: over.rebuild ?? false,
    changeRequestId: randomUUID(),
    crNumber: 1,
    customerId: null,
    repositoryId: null,
    crStatus: 'completed',
    sealedAt: null,
    complete: true,
    blockingFailed: 0,
    advisoryFailed: 0,
    errored: 0,
    passed: 0,
    checks: [],
    numbers: [],
    ledger: [],
    obligations: [],
    coverage: [],
    reviewThreads: [],
    attestations: [],
    doerClaims: [],
    readyChecks: [],
    attempts: [],
    stepIns: [],
  };
}
