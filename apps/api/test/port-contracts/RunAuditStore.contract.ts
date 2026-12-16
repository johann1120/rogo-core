// The run audit store's CONTRACT (_plans/cr-retro/run-audit-service.md, 3.2): a claim comes first
// and only one caller holds it; a stale pending claim may be taken over, keeping its analysis; the
// audit is written with its rows and the claim's `done` at once, and only by the holder; one audit
// per record and set version, the highest version the latest; one sweeper at a time; and (CR-17)
// the re-announcement walk's keyset read and forward-only position, exact to the microsecond the
// column keeps, and stale claims read only for the set versions the caller runs. Run against
// the in-memory store in `pnpm check` (RunAuditStore.fake.spec.ts) and against Prisma on the e2e
// database (test/e2e/run-insights/run-audit-store.contract.e2e.spec.ts).

import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { NewRunAudit } from '../../src/run-insights/core/run-audit/domain.js';
import type {
  AnnounceCandidate,
  RunAuditStore,
} from '../../src/run-insights/core/run-audit/ports/RunAuditStore.port.js';

export interface RunAuditStoreHarness {
  store: RunAuditStore;
  // Sets these audits' `audited_at` to an exact six-digit UTC text (`…T10:00:00.123456Z`): an
  // UPDATE of the column on Postgres, the stored text in memory.
  stampAudits(ids: readonly string[], utcText: string): Promise<void>;
  // Removes what the suite wrote for these records (a shared database).
  forget?(recordIds: readonly string[]): Promise<void>;
  teardown?(): Promise<void>;
}

const MINUTE = 60_000;
const past = (): Date => new Date(Date.now() - 15 * MINUTE);
const future = (): Date => new Date(Date.now() + MINUTE);

function auditOf(recordId: string, over: Partial<NewRunAudit> = {}): NewRunAudit {
  return {
    id: randomUUID(),
    recordId,
    checkSet: 'audit@1',
    setVersion: 1,
    analysisId: randomUUID(),
    rebuild: false,
    changeRequestId: randomUUID(),
    crNumber: 7,
    customerId: randomUUID(),
    repositoryId: randomUUID(),
    crStatus: 'completed',
    sealedAt: new Date('2026-10-05T12:00:00.000Z'),
    complete: true,
    blockingFailed: 1,
    advisoryFailed: 0,
    errored: 0,
    passed: 1,
    checks: [
      {
        checkId: 'documents.missing@1',
        status: 'fail',
        severity: 'blocking',
        error: null,
        metrics: { rows: 2 },
      },
      {
        checkId: 'documents.unanswered@1',
        status: 'pass',
        severity: 'blocking',
        error: null,
        metrics: {},
      },
    ],
    numbers: [
      { scope: 'step', key: 'implementation', metric: 'wall_ms', value: 1500 },
      { scope: 'run', key: 'run', metric: 'cost_usd', value: 0.125 },
    ],
    ledger: [
      {
        attemptId: 'a2#1',
        activityType: 'design_review',
        documentId: 'rule.b',
        severity: 'blocking',
        claimedStatus: null,
        verified: null,
        attestation: 'compliant',
        attestedByAttemptId: 'a3#1',
        notDeliveredTo: null,
      },
      {
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        documentId: 'rule.a',
        severity: 'blocking',
        claimedStatus: 'compliant',
        verified: 'verified',
        attestation: null,
        attestedByAttemptId: null,
        notDeliveredTo: null,
      },
    ],
    obligations: [
      {
        attemptId: 'a2#1',
        activityType: 'design_review',
        role: 'reviewer',
        producer: 'solution_architect',
        producerAttemptId: 'a1#1',
        obligationId: 'chk.a#2',
        documentId: 'chk.a',
        n: 2,
        level: 'must',
        granularity: 'obligation',
        ledgerDigest: '0123456789abcdef',
        digestMatch: true,
        answer: null,
        verified: null,
        locator: null,
        reason: 'the retry is not bounded',
        assessment: 'disputed',
        findings: 1,
        blockingFindings: 1,
        standing: null,
        final: null,
        disputes: null,
        resolved: null,
      },
      {
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        role: 'doer',
        producer: 'solution_architect',
        producerAttemptId: 'a1#1',
        obligationId: 'chk.a#2',
        documentId: 'chk.a',
        n: 2,
        level: 'must',
        granularity: 'obligation',
        ledgerDigest: '0123456789abcdef',
        digestMatch: null,
        answer: 'holds',
        verified: 'checked',
        locator: 'design/design.md',
        reason: null,
        assessment: null,
        findings: null,
        blockingFindings: null,
        standing: 'disputed',
        final: true,
        disputes: 1,
        resolved: false,
      },
    ],
    coverage: [
      {
        kind: 'path',
        key: 'src/a.ts',
        activityType: 'developer',
        source: null,
        area: 'api',
        concern: null,
        weight: null,
        detail: null,
        listed: null,
        reached: 0,
        generic: 2,
        uncovered: true,
      },
      {
        kind: 'area',
        key: 'api',
        activityType: null,
        source: 'classified',
        area: 'api',
        concern: null,
        weight: null,
        detail: null,
        listed: null,
        reached: 3,
        generic: 2,
        uncovered: false,
      },
    ],
    reviewThreads: [
      {
        kind: 'question',
        stepId: 'default-cr-5',
        ref: 'dr#1/q1',
        producer: 'solution_architect',
        activityType: 'design_review',
        obligationId: null,
        state: null,
        blocking: null,
        outOfScope: null,
        reviewers: null,
        merged: null,
        openedRound: null,
        lastRound: null,
        rounds: null,
        disagreeRounds: null,
        escalatedRound: null,
        replies: null,
        closes: null,
        cycle: 1,
        answered: true,
        followUp: null,
      },
      {
        kind: 'thread',
        stepId: 'default-cr-5',
        ref: 'T10',
        producer: 'solution_architect',
        activityType: 'design_review',
        obligationId: 'chk.a#2',
        state: 'escalated',
        blocking: true,
        outOfScope: false,
        reviewers: 2,
        merged: 1,
        openedRound: 1,
        lastRound: 3,
        rounds: 3,
        disagreeRounds: 2,
        escalatedRound: 3,
        replies: 2,
        closes: 2,
        cycle: null,
        answered: null,
        followUp: null,
      },
      {
        kind: 'thread',
        stepId: 'default-cr-5',
        ref: 'T2',
        producer: 'solution_architect',
        activityType: 'design_review',
        obligationId: null,
        state: 'deferred',
        blocking: false,
        outOfScope: true,
        reviewers: 1,
        merged: 0,
        openedRound: 1,
        lastRound: 1,
        rounds: 1,
        disagreeRounds: 0,
        escalatedRound: null,
        replies: 0,
        closes: 0,
        cycle: null,
        answered: null,
        followUp: 'pending',
      },
    ],
    attestations: [
      {
        kind: 'divergence',
        key: 'a2#1/solution_architect/chk.a#2',
        attemptId: 'a2#1',
        activityType: 'design_review',
        reviewer: 'design_review',
        role: 'consolidator',
        memberKey: null,
        panelRecordId: 'dr-rec',
        stepId: 'default-cr-5',
        cycle: 1,
        producer: 'solution_architect',
        obligationId: 'chk.a#2',
        superseded: true,
        person: false,
        attested: null,
        confirmed: null,
        confirmedNoReason: null,
        disputed: null,
        confirmRate: null,
        membersDisputing: 1,
        disputedBy: 'm2',
        reason: null,
        memberReason: 'the retry is not bounded',
      },
      {
        kind: 'reviewer',
        key: 'a2#1/solution_architect',
        attemptId: 'a2#1',
        activityType: 'design_review',
        reviewer: 'design_review',
        role: 'consolidator',
        memberKey: null,
        panelRecordId: 'dr-rec',
        stepId: 'default-cr-5',
        cycle: 1,
        producer: 'solution_architect',
        obligationId: null,
        superseded: true,
        person: false,
        attested: 4,
        confirmed: 3,
        confirmedNoReason: 3,
        disputed: 1,
        confirmRate: 0.75,
        membersDisputing: null,
        disputedBy: null,
        reason: null,
        memberReason: null,
      },
      {
        kind: 'reviewer',
        key: 'a1#1/request_intake',
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        reviewer: 'solution_architect',
        role: 'reviewer',
        memberKey: null,
        panelRecordId: null,
        stepId: null,
        cycle: null,
        producer: 'request_intake',
        obligationId: null,
        superseded: false,
        person: true,
        attested: 1,
        confirmed: 1,
        confirmedNoReason: 0,
        disputed: 0,
        confirmRate: 1,
        membersDisputing: null,
        disputedBy: null,
        reason: null,
        memberReason: null,
      },
    ],
    doerClaims: [
      {
        kind: 'judge',
        key: 'a1#1',
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        phaseId: null,
        final: true,
        obligationId: null,
        documentId: null,
        n: null,
        level: null,
        answer: null,
        verified: null,
        codeChecked: null,
        judged: null,
        judgeResult: null,
        judgeCall: null,
        judgeReason: null,
        judgeReply: null,
        attested: null,
        attestedBy: null,
        claimClass: null,
        judgeFix: null,
        rounds: 2,
        calls: 3,
        supports: 2,
        contradicts: 1,
        unsupported: 0,
        notChecked: 0,
        dropped: 0,
        calledOut: 1,
        fixed: 1,
        answered: 0,
        notRejudged: 0,
        unresolved: 0,
      },
      {
        kind: 'claim',
        key: 'a2#1/chk.b#1',
        attemptId: 'a2#1',
        activityType: 'design_review',
        phaseId: 'phase-1',
        final: false,
        obligationId: 'chk.b#1',
        documentId: 'chk.b',
        n: 1,
        level: 'explain',
        answer: 'not_applicable',
        verified: 'not_checked',
        codeChecked: false,
        judged: false,
        judgeResult: null,
        judgeCall: null,
        judgeReason: null,
        judgeReply: null,
        attested: false,
        attestedBy: null,
        claimClass: 'claim_only',
        judgeFix: null,
        rounds: null,
        calls: null,
        supports: null,
        contradicts: null,
        unsupported: null,
        notChecked: null,
        dropped: null,
        calledOut: null,
        fixed: null,
        answered: null,
        notRejudged: null,
        unresolved: null,
      },
      {
        kind: 'claim',
        key: 'a1#1/chk.a#1',
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        phaseId: null,
        final: true,
        obligationId: 'chk.a#1',
        documentId: 'chk.a',
        n: 1,
        level: 'must',
        answer: 'holds',
        verified: 'checked',
        codeChecked: true,
        judged: true,
        judgeResult: 'supports',
        judgeCall: 'supports',
        judgeReason: null,
        judgeReply: false,
        attested: true,
        attestedBy: 'design_review',
        claimClass: 'code_checked',
        judgeFix: 'fixed',
        rounds: null,
        calls: null,
        supports: null,
        contradicts: null,
        unsupported: null,
        notChecked: null,
        dropped: null,
        calledOut: null,
        fixed: null,
        answered: null,
        notRejudged: null,
        unresolved: null,
      },
    ],
    readyChecks: [
      {
        attemptId: 'a2#1',
        activityType: 'design_review',
        role: 'reviewer',
        ref: 'c1',
        kind: 'other',
        outcome: 'changed',
        caughtByGate: null,
        caughtByReadyCheck: true,
        caughtByJudge: null,
        judgeDropped: null,
        caughtBy: 'ready_check',
        disputedLater: null,
        disputedBy: null,
      },
      {
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        role: 'doer',
        ref: 'T2',
        kind: 'thread',
        outcome: 'confirmed',
        caughtByGate: null,
        caughtByReadyCheck: false,
        caughtByJudge: null,
        judgeDropped: null,
        caughtBy: 'none',
        disputedLater: true,
        disputedBy: 'design_review',
      },
      {
        attemptId: 'a1#1',
        activityType: 'solution_architect',
        role: 'doer',
        ref: 'chk.a#2',
        kind: 'obligation',
        outcome: null,
        caughtByGate: true,
        caughtByReadyCheck: false,
        caughtByJudge: false,
        judgeDropped: false,
        caughtBy: 'gate',
        disputedLater: false,
        disputedBy: null,
      },
    ],
    attempts: [
      {
        attemptId: 'a2#1',
        activityRecordId: randomUUID(),
        activityType: 'design_review',
        stepKey: 'design_review',
        status: 'success',
        trigger: null,
        error: null,
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        subscription: 'claude_code',
        startedAt: new Date('2026-10-05T11:10:00.000Z'),
        durationMs: 3_000_000_000,
        ticketWaitMs: 0,
      },
      {
        attemptId: 'a1#1',
        activityRecordId: randomUUID(),
        activityType: 'solution_architect',
        stepKey: null,
        status: 'success',
        trigger: 'resume',
        error: null,
        harness: null,
        model: null,
        subscription: null,
        startedAt: new Date('2026-10-05T11:00:00.000Z'),
        durationMs: null,
        ticketWaitMs: 86_400_000,
      },
    ],
    // 04-join-any-session, `audit@8`: stored out of order, read back as they were asked.
    stepIns: [
      {
        stepInId: 'si-copy',
        activityRecordId: 'rec-sa',
        activityType: 'solution_architect',
        phaseId: null,
        mode: 'copy',
        by: 'auth0|bo',
        outcome: 'closed',
        requestedAt: new Date('2026-10-05T11:20:00.000Z'),
        stopWaitMs: null,
        chatMs: null,
        carriedOn: false,
        resumed: null,
        carryOnRecordId: null,
      },
      {
        stepInId: 'si-steer',
        activityRecordId: 'rec-sa',
        activityType: 'solution_architect',
        phaseId: null,
        mode: 'steer',
        by: 'auth0|ann',
        outcome: 'carried_on',
        requestedAt: new Date('2026-10-05T11:05:00.000Z'),
        stopWaitMs: 12_000,
        chatMs: 360_000,
        carriedOn: true,
        resumed: true,
        carryOnRecordId: 'rec-sa-2',
      },
    ],
    ...over,
  };
}

// Code-unit order: Postgres's uuid order on lowercase uuid text (a locale order is not it).
function byCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// Audits stamped at one instant, in the (audited_at, id) order the walk reads them.
function byPosition(ids: readonly string[], text: string): { auditedAt: string; id: string }[] {
  return ids.toSorted(byCodeUnits).map((id) => ({ auditedAt: text, id }));
}

export function describeRunAuditStoreContract(
  name: string,
  makeHarness: () => Promise<RunAuditStoreHarness>,
): void {
  describe(`RunAuditStore contract — ${name}`, () => {
    let h: RunAuditStoreHarness;
    const used: string[] = [];
    const record = (): string => {
      const id = randomUUID();
      used.push(id);
      return id;
    };
    const claimFor = (recordId: string, claimedBy: string, staleBefore = past(), setVersion = 1) =>
      h.store.claim({
        recordId,
        checkSet: `audit@${String(setVersion)}`,
        setVersion,
        claimedBy,
        staleBefore,
      });

    beforeAll(async () => {
      h = await makeHarness();
    });
    afterAll(async () => {
      await h.forget?.(used);
      await h.teardown?.();
    });

    it('a first claim is pending and held; a second caller gets none', async () => {
      const id = record();
      const first = await claimFor(id, 'p1');
      expect(first).toMatchObject({
        recordId: id,
        checkSet: 'audit@1',
        setVersion: 1,
        state: 'pending',
        analysisId: null,
        claimedBy: 'p1',
      });
      expect(await claimFor(id, 'p2')).toBeNull();
    });

    it('cross-CR trends of another customer contain no rows', async () => {
      expect(await h.store.trends(randomUUID(), 20)).toEqual({
        source: 'sealed_audited_runs',
        refusals: [],
        parks: [],
        costs: [],
      });
    });

    it('two claims at once give one holder', async () => {
      const id = record();
      const got = await Promise.all(['p1', 'p2', 'p3'].map((by) => claimFor(id, by)));
      expect(got.filter((c) => c !== null)).toHaveLength(1);
    });

    it('a claim per set version', async () => {
      const id = record();
      expect(await claimFor(id, 'p1', past(), 1)).not.toBeNull();
      expect(await claimFor(id, 'p1', past(), 2)).not.toBeNull();
    });

    it('a stale pending claim is taken over and keeps its analysis and its first claim', async () => {
      const id = record();
      const first = await claimFor(id, 'p1');
      expect(await h.store.noteAnalysis(id, 1, 'p1', 'b5b8a3a6-5f43-4d0e-9f53-5d0f4a1e2c11')).toBe(
        true,
      );
      const taken = await claimFor(id, 'p2', future());
      expect(taken).toMatchObject({
        state: 'pending',
        claimedBy: 'p2',
        analysisId: 'b5b8a3a6-5f43-4d0e-9f53-5d0f4a1e2c11',
      });
      expect(taken?.createdAt.getTime()).toBe(first?.createdAt.getTime());
      // The one it was taken from no longer holds it.
      expect(await h.store.noteAnalysis(id, 1, 'p1', randomUUID())).toBe(false);
      expect(await h.store.complete(auditOf(id), 'p1')).toBeNull();
    });

    it('the holder completes: the audit, its rows in order, and the claim done', async () => {
      const id = record();
      await claimFor(id, 'p1');
      const audit = auditOf(id);
      const written = await h.store.complete(audit, 'p1');
      expect(written).toMatchObject({
        id: audit.id,
        recordId: id,
        checkSet: 'audit@1',
        setVersion: 1,
        analysisId: audit.analysisId,
        changeRequestId: audit.changeRequestId,
        crNumber: 7,
        customerId: audit.customerId,
        crStatus: 'completed',
        complete: true,
        blockingFailed: 1,
        passed: 1,
      });
      expect(written?.sealedAt?.toISOString()).toBe('2026-10-05T12:00:00.000Z');
      expect(written?.auditedAt).toBeInstanceOf(Date);
      // Checks in their set's order, numbers by scope, attempts as they started, the ledger by them.
      expect(written?.checks.map((c) => c.checkId)).toEqual([
        'documents.unanswered@1',
        'documents.missing@1',
      ]);
      expect(written?.checks[1]).toEqual(audit.checks[0]);
      expect(written?.numbers).toEqual([audit.numbers[1], audit.numbers[0]]);
      expect(written?.attempts).toEqual([audit.attempts[1], audit.attempts[0]]);
      expect(written?.ledger).toEqual([audit.ledger[1], audit.ledger[0]]);
      // The obligations by their attempts too, and coverage by kind, then key.
      expect(written?.obligations).toEqual([audit.obligations[1], audit.obligations[0]]);
      expect(written?.coverage).toEqual([audit.coverage[1], audit.coverage[0]]);
      // Review threads by kind, step and thread id (`T2` before `T10`).
      expect(written?.reviewThreads).toEqual([
        audit.reviewThreads[2],
        audit.reviewThreads[1],
        audit.reviewThreads[0],
      ]);
      // Attestations by kind, then their attempts' order.
      expect(written?.attestations).toEqual([
        audit.attestations[2],
        audit.attestations[1],
        audit.attestations[0],
      ]);
      // Doer claims by kind, then their attempts' order; ready-check items by their attempts'
      // order, then ref.
      expect(written?.doerClaims).toEqual([
        audit.doerClaims[2],
        audit.doerClaims[1],
        audit.doerClaims[0],
      ]);
      expect(written?.readyChecks).toEqual([
        audit.readyChecks[2],
        audit.readyChecks[1],
        audit.readyChecks[0],
      ]);
      // Step-ins as they were asked.
      expect(written?.stepIns).toEqual([audit.stepIns[1], audit.stepIns[0]]);

      expect(await h.store.doneOf([id, randomUUID()], 1)).toEqual(new Set([id]));
      expect(await h.store.latestOf(id)).toEqual(written);
      // Done: never claimed again, even when stale, and never completed twice.
      expect(await claimFor(id, 'p2', future())).toBeNull();
      expect(await h.store.complete(auditOf(id), 'p1')).toBeNull();
    });

    it('only the holder completes, and a refused complete writes nothing', async () => {
      const id = record();
      await claimFor(id, 'p1');
      expect(await h.store.complete(auditOf(id), 'p2')).toBeNull();
      expect(await h.store.latestOf(id)).toBeNull();
      expect(await h.store.doneOf([id], 1)).toEqual(new Set());
    });

    it('an audit with no rows', async () => {
      const id = record();
      await claimFor(id, 'p1');
      const written = await h.store.complete(
        auditOf(id, {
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
          complete: false,
        }),
        'p1',
      );
      expect(written).toMatchObject({
        complete: false,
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
      });
    });

    it('the latest audit is the highest set version, whatever order they were written in', async () => {
      const id = record();
      const changeRequestId = randomUUID();
      for (const version of [2, 10, 1]) {
        await claimFor(id, 'p1', past(), version);
        await h.store.complete(
          auditOf(id, {
            setVersion: version,
            checkSet: `audit@${String(version)}`,
            changeRequestId,
          }),
          'p1',
        );
      }
      expect((await h.store.latestOf(id))?.setVersion).toBe(10);
      expect((await h.store.latestOfChangeRequest(changeRequestId))?.setVersion).toBe(10);
      expect(await h.store.latestOfChangeRequest(randomUUID())).toBeNull();
    });

    it('stale pending claims, oldest first; done ones and fresh ones left out', async () => {
      const [pending, done] = [record(), record()];
      await claimFor(pending, 'p1');
      await claimFor(done, 'p1');
      await h.store.complete(auditOf(done), 'p1');
      const stale = await h.store.stalePending(future(), 500, [1]);
      const ours = stale.filter((c) => c.recordId === pending || c.recordId === done);
      expect(ours.map((c) => c.recordId)).toEqual([pending]);
      expect(
        (await h.store.stalePending(past(), 500, [1])).some((c) => c.recordId === pending),
      ).toBe(false);
    });

    it('one sweeper holds the lease until it releases it or it expires', async () => {
      expect(await h.store.takeLease('s1', MINUTE)).toBe(true);
      expect(await h.store.takeLease('s2', MINUTE)).toBe(false);
      expect(await h.store.takeLease('s1', MINUTE)).toBe(true);
      await h.store.releaseLease('s2');
      expect(await h.store.takeLease('s2', MINUTE)).toBe(false);
      await h.store.releaseLease('s1');
      expect(await h.store.takeLease('s2', 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(await h.store.takeLease('s1', MINUTE)).toBe(true);
      await h.store.releaseLease('s1');
    });

    // CR-17: a claim of a set version the caller does not run (left by a rollback) is never taken.
    it('stale pending claims of the given set versions only', async () => {
      const [known, unknown] = [record(), record()];
      const knownVersion = randomInt(100_000, 500_000);
      await claimFor(known, 'p1', past(), knownVersion);
      await claimFor(unknown, 'p1', past(), knownVersion + 1);
      const stale = await h.store.stalePending(future(), 500, [knownVersion]);
      expect(stale.filter((c) => c.recordId === known || c.recordId === unknown)).toEqual([
        expect.objectContaining({ recordId: known, setVersion: knownVersion }),
      ]);
      const others = await h.store.staleUnknownSets(future(), [knownVersion]);
      expect(others.setVersions).toContain(knownVersion + 1);
      expect(others.setVersions).not.toContain(knownVersion);
      expect(others.count).toBeGreaterThanOrEqual(1);
    });

    // ── the re-announcement walk (CR-17) ──

    // Each case audits under its own set version, far above any real one and above every earlier
    // case's (the read takes versions ≥ its own), and stamps its audits in the past, so a shared
    // database's other audits never reach its reads.
    let versions = randomInt(100_000, 800_000);
    const nextVersion = (): number => {
      versions += 1000;
      return versions;
    };
    const SETTLED = new Date('2026-11-05T10:00:01.000Z');
    async function audited(setVersion: number, over: Partial<NewRunAudit> = {}): Promise<string> {
      const id = record();
      await claimFor(id, 'p1', past(), setVersion);
      const written = await h.store.complete(
        auditOf(id, { setVersion, checkSet: `audit@${String(setVersion)}`, ...over }),
        'p1',
      );
      if (written === null) throw new Error('the audit was not written');
      return written.id;
    }
    async function readAll(
      fromSetVersion: number,
      limit: number,
      after: AnnounceCandidate['position'] | null = null,
    ): Promise<AnnounceCandidate[]> {
      return h.store.announceCandidates({ after, settledBefore: SETTLED, fromSetVersion, limit });
    }

    it('announce candidates page by (audited_at, id) past a position, settled, non-rebuild, from a set version, bounded', async () => {
      const v = nextVersion();
      const early = await audited(v);
      const late = await audited(v, { blockingFailed: 2, complete: false });
      const rebuilt = await audited(v, { rebuild: true });
      const older = await audited(v - 1);
      const unsettled = await audited(v);
      await h.stampAudits([early, rebuilt, older], '2026-11-05T09:00:00.000001Z');
      await h.stampAudits([late], '2026-11-05T09:30:00.500000Z');
      await h.stampAudits([unsettled], '2026-11-05T10:00:01.000001Z');

      const first = await readAll(v, 1);
      expect(first).toEqual([
        expect.objectContaining({
          id: early,
          setVersion: v,
          position: { auditedAt: '2026-11-05T09:00:00.000001Z', id: early },
        }),
      ]);
      const rest = await readAll(v, 10, first[0]?.position ?? null);
      expect(rest).toEqual([
        expect.objectContaining({
          id: late,
          checkSet: `audit@${String(v)}`,
          complete: false,
          blockingFailed: 2,
          advisoryFailed: 0,
          position: { auditedAt: '2026-11-05T09:30:00.500000Z', id: late },
        }),
      ]);
      expect(await readAll(v, 10, rest[0]?.position ?? null)).toEqual([]);
    });

    it('a full page of audits sharing one audited_at is followed by the rest of that timestamp', async () => {
      const v = nextVersion();
      const ids: string[] = [];
      for (let i = 0; i < 5; i += 1) ids.push(await audited(v));
      const at = '2026-11-05T08:00:00.250000Z';
      await h.stampAudits(ids, at);
      const page = await readAll(v, 3);
      const next = await readAll(v, 3, page.at(-1)?.position ?? null);
      expect([...page, ...next].map((c) => c.position)).toEqual(byPosition(ids, at));
      expect(next).toHaveLength(2);
    });

    it('the announce position is kept per lease key and never moved back', async () => {
      const ids = [randomUUID(), randomUUID()].toSorted(byCodeUnits);
      const [lowId = '', highId = ''] = ids;
      const later = { auditedAt: '2026-11-05T09:00:00.000002Z', id: lowId };
      await h.store.setAnnouncedThrough(later);
      await h.store.setAnnouncedThrough({ auditedAt: '2026-11-05T09:00:00.000001Z', id: highId });
      expect(await h.store.announcedThrough()).toEqual(later);
      // The same instant, a lower id: still back.
      await h.store.setAnnouncedThrough({
        auditedAt: later.auditedAt,
        id: '00000000-0000-4000-8000-000000000000',
      });
      expect(await h.store.announcedThrough()).toEqual(later);
      const forward = { auditedAt: later.auditedAt, id: highId };
      await h.store.setAnnouncedThrough(forward);
      expect(await h.store.announcedThrough()).toEqual(forward);
    });

    it('overlapping writers of the announce position leave the maximum, however late the older ones land', async () => {
      // A pass that outlived its lease writes an older position while a newer pass writes its own:
      // the older ones are issued after the newest, all in flight together, round after round.
      const ids = Array.from({ length: 12 }, () => randomUUID()).toSorted(byCodeUnits);
      for (let round = 0; round < 5; round += 1) {
        const at = `2026-11-05T09:3${String(round)}:00.000001Z`;
        const positions = ids.map((id) => ({ auditedAt: at, id }));
        const newest = positions.at(-1);
        if (newest === undefined) throw new Error('no position');
        await Promise.all(
          [newest, ...positions.slice(0, -1).toReversed()].map((p) =>
            h.store.setAnnouncedThrough(p),
          ),
        );
        expect(await h.store.announcedThrough()).toEqual(newest);
        // A delayed writer from an earlier instant, alone, after the newest committed.
        await h.store.setAnnouncedThrough({
          auditedAt: '2026-11-05T09:29:59.999999Z',
          id: ids[0] ?? '',
        });
        expect(await h.store.announcedThrough()).toEqual(newest);
      }
    });

    it('more than a page of audits at one sub-millisecond audited_at are each read once across pages resumed from the stored position', async () => {
      const v = nextVersion();
      const instant = '2026-11-05T10:00:00.123456Z';
      const same: string[] = [];
      for (let i = 0; i < 150; i += 1) same.push(await audited(v));
      const before = await audited(v);
      const after = await audited(v);
      await h.stampAudits(same, instant);
      await h.stampAudits([before], '2026-11-05T10:00:00.123455Z');
      await h.stampAudits([after], '2026-11-05T10:00:00.123457Z');

      const first = await readAll(v, 100);
      expect(first).toHaveLength(100);
      const reached = first.at(-1)?.position;
      if (reached === undefined) throw new Error('no position');
      await h.store.setAnnouncedThrough(reached);
      const stored = await h.store.announcedThrough();
      expect(stored).toEqual(reached);
      expect(stored?.auditedAt.endsWith('.123456Z')).toBe(true);

      const second = await readAll(v, 100, stored);
      expect(await readAll(v, 100, second.at(-1)?.position ?? null)).toEqual([]);
      const seen = [...first, ...second].map((c) => c.position);
      expect(seen).toEqual([
        { auditedAt: '2026-11-05T10:00:00.123455Z', id: before },
        ...byPosition(same, instant),
        { auditedAt: '2026-11-05T10:00:00.123457Z', id: after },
      ]);
      expect(new Set(seen.map((p) => p.id)).size).toBe(152);
    });

    it('how far the sweeper walked, per set version', async () => {
      const version = randomInt(1000, 2000);
      expect(await h.store.sweptUntil(version)).toBeNull();
      await h.store.setSweptUntil(version, new Date('2026-10-05T10:00:00.000Z'));
      await h.store.setSweptUntil(version, new Date('2026-10-05T11:00:00.000Z'));
      expect((await h.store.sweptUntil(version))?.toISOString()).toBe('2026-10-05T11:00:00.000Z');
      expect(await h.store.sweptUntil(version + 1)).toBeNull();
    });
  });
}
