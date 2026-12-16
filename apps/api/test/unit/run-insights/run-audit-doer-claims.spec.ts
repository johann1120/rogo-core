// `doer.claims@1` (`audit@6`, in-session-doer-validation 10.4) on fixture records: each claim a
// doer's sealed record made, split by what backed it — code checked, judged on the delivered
// answer, attested by a review with its own evidence, or the doer's word alone — and what became
// of the judge's calls: a judged-and-fixed claim is counted as judged, a reply is an answer, an
// answer changed past the judge is not re-judged, a call left standing (told or dropped) is a
// finding. A record from before the judge has no judge row and claims only what code and the
// reviews backed. The rows reach the audit (`doerClaims`) under `audit@6`, never under `audit@5`.

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import { doerClaims } from '../../../src/run-insights/core/run-audit/checks/doer-claims.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import {
  architect,
  gateView,
  L1,
  olderView,
  SA,
} from '../../fixtures/run-records/doer-validation.js';
import { viewOf } from '../../fixtures/run-records/views.js';

type Row = Record<string, unknown>;

const claimRows = (view: RecordView): Row[] =>
  (doerClaims.run(view).rows ?? []).filter((row) => row['kind'] === 'claim');
const judgeRows = (view: RecordView): Row[] =>
  (doerClaims.run(view).rows ?? []).filter((row) => row['kind'] === 'judge');
const claimOf = (view: RecordView, id: string): Row | undefined =>
  claimRows(view).find((row) => row['obligationId'] === id);

describe('doer.claims@1', () => {
  it('splits each claim by what backed it, the strongest as its class', () => {
    const rows = claimRows(gateView());
    expect(
      rows.map((row) => [
        row['obligationId'],
        row['codeChecked'],
        row['judged'],
        row['attested'],
        row['claimClass'],
      ]),
    ).toEqual([
      ['chk.retry#1', true, true, false, 'code_checked'],
      ['chk.retry#2', false, true, false, 'judged'],
      ['chk.retry#3', false, true, false, 'judged'],
      ['chk.retry#4', false, true, true, 'judged'],
      ['chk.retry#5', false, false, false, 'claim_only'],
      ['std.api#1', false, true, false, 'judged'],
      ['std.api#2', false, false, true, 'reviewer_attested'],
      ['std.api#3', false, false, true, 'reviewer_attested'],
      ['doc.x#1', false, false, false, 'claim_only'],
    ]);
    expect(rows[0]).toMatchObject({
      key: 'sa-1#1/chk.retry#1',
      attemptId: 'sa-1#1',
      activityType: SA,
      final: true,
      documentId: 'chk.retry',
      n: 1,
      level: 'must',
      answer: 'holds',
      verified: 'checked',
      judgeResult: 'supports',
      judgeCall: 'supports',
      // Confirmed with no reason: no review backed it.
      attestedBy: null,
      judgeFix: null,
    });
    // A dispute with its reason attests; a confirm of a holds needs its own locator as well.
    expect(claimOf(gateView(), 'chk.retry#4')).toMatchObject({ attestedBy: L1 });
    expect(claimOf(gateView(), 'doc.x#1')).toMatchObject({
      judged: false,
      judgeResult: 'not_checked',
      judgeReason: 'timeout',
      attested: false,
    });
  });

  it('counts a judged-and-fixed claim as judged, and says what became of every call', () => {
    const view = gateView();
    expect(claimOf(view, 'chk.retry#2')).toMatchObject({
      judged: true,
      judgeResult: 'supports',
      claimClass: 'judged',
      judgeFix: 'fixed',
    });
    expect(claimOf(view, 'chk.retry#3')).toMatchObject({ judgeFix: 'answered', judgeReply: true });
    expect(claimOf(view, 'chk.retry#4')).toMatchObject({
      judgeFix: 'unresolved',
      judgeReply: false,
    });
    // Answered not_applicable after the call: no `must` holds left for the judge to see.
    expect(claimOf(view, 'chk.retry#5')).toMatchObject({
      answer: 'not_applicable',
      judged: false,
      judgeResult: null,
      judgeFix: 'not_rejudged',
    });
    // A dropped call was judged — the doer was never told, so it has nothing to fix.
    expect(claimOf(view, 'std.api#1')).toMatchObject({
      judged: true,
      judgeResult: 'dropped',
      judgeCall: 'contradicts',
      judgeFix: null,
    });
    expect(judgeRows(view)).toEqual([
      expect.objectContaining({
        key: 'sa-1#1',
        attemptId: 'sa-1#1',
        activityType: SA,
        final: true,
        obligationId: null,
        rounds: 2,
        calls: 4,
        supports: 2,
        contradicts: 3,
        unsupported: 1,
        notChecked: 1,
        dropped: 1,
        calledOut: 4,
        fixed: 1,
        answered: 1,
        notRejudged: 1,
        unresolved: 1,
      }),
    ]);
  });

  it('files an advisory finding per delivered answer a call still stands against', () => {
    const result = doerClaims.run(gateView());
    expect(doerClaims.severity).toBe('advisory');
    expect(result.status).toBe('fail');
    expect(result.findings.map((f) => `${f.step ?? ''} ${f.key ?? ''}`)).toEqual([
      `${SA} chk.retry#4`,
      `${SA} std.api#1`,
    ]);
    expect(result.findings[0]).toMatchObject({
      severity: 'minor',
      category: 'judge_call_unresolved',
      target: 'target_code',
      title: `${SA} delivered its answer to chk.retry#4 as holds; the judge called it contradicts and ${SA} neither fixed nor answered it: The cited line sets no limit.`,
    });
    expect(result.findings[1]?.title).toContain('a follow-up bound kept');
    expect(result.metrics).toEqual({
      rows: 10,
      records: 1,
      claims: 9,
      codeChecked: 1,
      judged: 5,
      reviewerAttested: 3,
      claimOnly: 2,
      judgeRecords: 1,
      judgeRounds: 2,
      judgeCalls: 4,
      supports: 2,
      contradicts: 3,
      unsupported: 1,
      notChecked: 1,
      dropped: 1,
      calledOut: 4,
      fixed: 1,
      answered: 1,
      notRejudged: 1,
      unresolved: 1,
    });
  });

  it('reads the summary alone where the record is missing', () => {
    const doer = architect();
    const output = { ...doer.outputData };
    delete output['validationRecord'];
    doer.outputData = output;
    const view = viewOf({ attempts: [doer] });
    // Without the rounds, only what the delivery says: #2's earlier call is not seen.
    expect(claimOf(view, 'chk.retry#2')).toMatchObject({ judged: true, judgeFix: null });
    expect(claimOf(view, 'chk.retry#4')).toMatchObject({ judgeFix: 'unresolved' });
    expect(judgeRows(view)[0]).toMatchObject({ rounds: 2, calls: 4, supports: 2, contradicts: 1 });
  });

  it('has no judge on a record from before it, and only code and reviews back its claims', () => {
    const result = doerClaims.run(olderView());
    expect(judgeRows(olderView())).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(result.status).toBe('pass');
    expect(result.metrics).toMatchObject({
      claims: 9,
      codeChecked: 1,
      judged: 0,
      reviewerAttested: 3,
      claimOnly: 5,
      judgeRecords: 0,
      judgeCalls: 0,
    });
  });

  it('counts the sealed record only; an earlier record of the chain keeps its rows', () => {
    const first = architect({ activityRecordId: 'sa-0', key: 'sa-0#1' });
    first.startedAt = '2026-10-05T09:00:00.000Z';
    first.completedAt = '2026-10-05T09:05:00.000Z';
    const view = viewOf({ attempts: [first, architect()] });
    const rows = claimRows(view);
    expect(rows.filter((row) => row['final'] === false)).toHaveLength(9);
    expect(doerClaims.run(view).metrics).toMatchObject({ records: 2, claims: 9, judgeRecords: 2 });
    // A finding names the sealed record's answers only.
    expect(doerClaims.run(view).findings).toHaveLength(2);
  });

  it('is not applicable to a run whose doers answered nothing', () => {
    expect(doerClaims.run(viewOf()).status).toBe('not_applicable');
    expect(doerClaims.run(viewOf()).rows).toEqual([]);
  });
});

const logger = pino({ level: 'silent' });
const now = (): Date => new Date('2026-10-16T12:00:00.000Z');

async function auditUnder(set: string) {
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
  const audits = new RunAuditService({
    checks: analysis,
    store: new InMemoryRunAuditStore({ now }),
    logger,
    now,
  });
  const { recordId } = await writeFixtureRecord(records, {
    customerId: '6f1d1c1e-0000-4000-8000-000000000001',
    attempts: gateView().attempts.map((attempt) => ({
      id: attempt.activityRecordId,
      activityType: attempt.activityType,
      status: attempt.status,
      ...(attempt.startedAt !== null && { startedAt: attempt.startedAt }),
      extra: {
        completedAt: attempt.completedAt,
        outputData: attempt.outputData,
        submitRejections: attempt.submitRejections,
        inputData: { ...attempt.inputData, stepKey: attempt.stepKey },
      },
    })),
  });
  return audits.auditRecord(recordId, set, { rebuild: true });
}

describe('doer.claims@1 and review.ready_check@2 in the audit', () => {
  it('keeps both rows under audit@6, claims first, and none under audit@5', async () => {
    const audit = await auditUnder('audit@6');
    expect(audit?.checks.find((c) => c.checkId === 'doer.claims@1')).toMatchObject({
      status: 'fail',
      severity: 'advisory',
      metrics: expect.objectContaining({ claims: 9, judged: 5, fixed: 1 }),
    });
    expect(audit?.doerClaims.map((r) => `${r.kind} ${r.key}`)).toEqual([
      'claim sa-1#1/chk.retry#1',
      'claim sa-1#1/chk.retry#2',
      'claim sa-1#1/chk.retry#3',
      'claim sa-1#1/chk.retry#4',
      'claim sa-1#1/chk.retry#5',
      'claim sa-1#1/doc.x#1',
      'claim sa-1#1/std.api#1',
      'claim sa-1#1/std.api#2',
      'claim sa-1#1/std.api#3',
      'judge sa-1#1',
    ]);
    expect(audit?.doerClaims.find((r) => r.obligationId === 'chk.retry#2')).toEqual({
      kind: 'claim',
      key: 'sa-1#1/chk.retry#2',
      attemptId: 'sa-1#1',
      activityType: SA,
      phaseId: null,
      final: true,
      obligationId: 'chk.retry#2',
      documentId: 'chk.retry',
      n: 2,
      level: 'must',
      answer: 'holds',
      verified: 'not_checked',
      codeChecked: false,
      judged: true,
      judgeResult: 'supports',
      judgeCall: 'supports',
      judgeReason: null,
      judgeReply: false,
      attested: false,
      attestedBy: null,
      claimClass: 'judged',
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
    });
    expect(audit?.readyChecks.map((r) => `${r.ref} ${r.caughtBy}`)).toEqual([
      'chk.retry#1 gate',
      'chk.retry#2 judge',
      'chk.retry#3 ready_check',
      'chk.retry#4 judge',
      'chk.retry#5 judge',
      'std.api#1 none',
      'T1 ready_check',
      'weakest-1 none',
    ]);

    const older = await auditUnder('audit@5');
    expect(older?.checks.map((c) => c.checkId)).toContain('review.ready_check@1');
    expect(older?.checks.map((c) => c.checkId)).not.toContain('doer.claims@1');
    // `@1`'s rows stay its own: an older set stores none.
    expect(older?.doerClaims).toEqual([]);
    expect(older?.readyChecks).toEqual([]);
  });
});
