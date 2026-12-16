// `pnpm run-audit:rebuild` under the current set, `audit@14` (the thread checks came in `audit@5`),
// over a fixture record (design-review-convergence 8.9):
// the review fixture run (`review-threads-view.ts`) written as a sealed record — its attempts and
// its `review-threads` part, as the recorder writes them — audited again under the current set the
// way the script walks the final records: the thread checks fail where the run says they should,
// the run's threads, questions and follow-ups are folded into the audit's rows in thread order, a
// second rebuild skips it, and a rebuild under `audit@4` sits beside it with no thread rows. A
// record made before the part is audited under the current set too, its thread checks not
// applicable.

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { FinalRecordsCursor } from '../../../src/run-insights/core/run-analysis/domain/scope.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  CURRENT_AUDIT_SET,
  registerAuditChecks,
} from '../../../src/run-insights/core/run-audit/check-sets.js';
import type { RunAudit } from '../../../src/run-insights/core/run-audit/domain.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import {
  REVIEW_THREADS_KIND,
  REVIEW_THREADS_ROLE,
} from '../../../src/run-insights/core/run-record/assemble/reviews.js';
import { jsonPart } from '../../../src/run-insights/core/run-record/domain/part.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { type FixtureAttempt, writeFixtureRecord } from '../../_helpers/run-records.js';
import {
  REVIEW_FOLLOW_UPS,
  REVIEW_THREADS,
  reviewThreadsView,
} from '../../fixtures/run-records/review-threads-view.js';

const logger = pino({ level: 'silent' });
const now = (): Date => new Date('2026-10-15T12:00:00.000Z');
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';

function fixtureAttempts(): FixtureAttempt[] {
  return reviewThreadsView().attempts.map((attempt) => ({
    id: attempt.activityRecordId,
    activityType: attempt.activityType,
    status: attempt.status,
    ...(attempt.startedAt !== null && { startedAt: attempt.startedAt }),
    extra: {
      completedAt: attempt.completedAt,
      outputData: attempt.outputData,
      inputData: { ...attempt.inputData, stepKey: attempt.stepKey },
    },
  }));
}

function services() {
  const records = new InMemoryRunRecordStore();
  const analyses = new InMemoryAnalysisStore(now);
  const analysis = new RunAnalysisService({
    reader: records,
    catalog: records,
    snapshots: { snapshot: () => Promise.resolve(null) },
    analyses,
    findings: analyses,
    checks: registerAuditChecks(new CheckRegistry()),
    logger,
  });
  const store = new InMemoryRunAuditStore({ now });
  const audits = new RunAuditService({ checks: analysis, store, logger, now });

  // scripts/run-audit-rebuild.ts, `rebuild()`: final records in seal order, 100 at a time.
  async function rebuild(set: string) {
    const written: RunAudit[] = [];
    let skipped = 0;
    let cursor: FinalRecordsCursor | null = { since: new Date(0) };
    while (cursor !== null) {
      const page = await analysis.finalRecordsSince(cursor, 100);
      for (const record of page.records) {
        const audit = await audits.auditRecord(record.recordId, set, { rebuild: true });
        if (audit === null) skipped += 1;
        else written.push(audit);
      }
      cursor = page.next;
    }
    return { written, skipped };
  }
  return { records, store, analysis, rebuild };
}

describe('run-audit:rebuild under audit@14 over a fixture record', () => {
  it('folds the threads, questions and follow-ups, skips a second time, and sits beside audit@4', async () => {
    const { records, store, analysis, rebuild } = services();
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts: fixtureAttempts(),
      parts: [
        {
          role: REVIEW_THREADS_ROLE,
          part: jsonPart(REVIEW_THREADS_KIND, {
            threads: REVIEW_THREADS,
            followUps: REVIEW_FOLLOW_UPS,
          }),
        },
      ],
    });

    expect(CURRENT_AUDIT_SET).toBe('audit@14');
    const first = await rebuild(CURRENT_AUDIT_SET);
    expect(first.skipped).toBe(0);
    const [audit] = first.written;
    expect(audit).toMatchObject({
      recordId,
      checkSet: 'audit@14',
      setVersion: 14,
      rebuild: true,
      complete: true,
      errored: 0,
    });
    const status = (id: string) => audit?.checks.find((c) => c.checkId === id)?.status;
    expect(status('threads.unanswered@1')).toBe('fail');
    expect(status('threads.escalated@1')).toBe('fail');
    expect(status('run.review_threads@1')).toBe('pass');
    expect(audit?.checks.find((c) => c.checkId === 'run.review_threads@1')?.metrics).toMatchObject({
      threads: 4,
      escalated: 1,
      unanswered: 1,
      merged: 1,
      maxCycles: 3,
      questions: 2,
      answeredQuestions: 1,
      qaRounds: 1,
      recorded: 1,
    });

    // The rows in thread order: threads by id, then questions, then thread-less follow-ups.
    expect(audit?.reviewThreads.map((r) => `${r.kind} ${r.ref} ${r.state ?? ''}`)).toEqual([
      'thread T1 resolved',
      'thread T2 escalated',
      'thread T3 open',
      'thread T4 deferred',
      'question dr-ask#1/q1 ',
      'question dr-ask#1/q2 ',
      'follow_up i2 declined',
    ]);
    expect(audit?.reviewThreads[1]).toMatchObject({
      stepId: 'default-cr-5',
      producer: 'solution_architect',
      obligationId: 'chk.retry#2',
      blocking: true,
      rounds: 3,
      disagreeRounds: 2,
      escalatedRound: 3,
    });
    expect(audit?.reviewThreads[3]?.followUp).toBe('accepted');
    expect(
      audit?.reviewThreads.filter((r) => r.kind === 'question').map((r) => r.answered),
    ).toEqual([true, false]);

    // The findings are kept under the audit's analysis, one per thread.
    const findings = await analysis.findingsOf(audit?.analysisId ?? '');
    expect(
      findings
        .filter((f) => f.checkOrKind.startsWith('threads.'))
        .map((f) => `${f.checkOrKind} ${f.step ?? ''} ${f.key ?? ''}`)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual([
      'threads.escalated@1 design_review_l1 default-cr-5/T2',
      'threads.unanswered@1 solution_architect default-cr-5/T3',
    ]);

    // The checks are pure and versioned: the same set again writes nothing.
    expect(await rebuild(CURRENT_AUDIT_SET)).toMatchObject({ written: [], skipped: 1 });

    // An older set rebuilds beside it, with no thread rows; the latest is still audit@14.
    const older = await rebuild('audit@4');
    expect(older.written[0]).toMatchObject({ checkSet: 'audit@4', reviewThreads: [] });
    expect((await store.latestOf(recordId))?.checkSet).toBe('audit@14');
  });

  it('audits a record made before the threads part, its thread checks not applicable', async () => {
    const { records, rebuild } = services();
    await writeFixtureRecord(records, { customerId: CUSTOMER, attempts: fixtureAttempts() });
    const [audit] = (await rebuild(CURRENT_AUDIT_SET)).written;
    const status = (id: string) => audit?.checks.find((c) => c.checkId === id)?.status;
    expect(status('threads.unanswered@1')).toBe('not_applicable');
    expect(status('threads.escalated@1')).toBe('not_applicable');
    expect(audit?.checks.find((c) => c.checkId === 'run.review_threads@1')?.metrics).toMatchObject({
      recorded: 0,
      threads: 0,
      questions: 2,
    });
    // Its questions still come from the attempts.
    expect(audit?.reviewThreads.map((r) => r.kind)).toEqual(['question', 'question']);
  });
});
