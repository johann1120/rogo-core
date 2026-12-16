// `attestation.quality@1` (`audit@6`, in-session-doer-validation 10.3) on fixture records: how each
// reviewer attested — confirms with no reason and confirm rate, a panel member a reviewer of its
// own — and the member disputes a consolidator confirmed, counted per panel instance, cycle,
// producer and obligation, a provisional verdict later re-run included. A run with no panel has no
// divergence. The rows reach the audit (`attestations`) under `audit@6`, and never under `audit@5`.
//
// The fixture: the design gate `default-cr-5`. In cycle 1 the L3 panel (m1, m2 and its
// consolidator) attested solution_architect's chk.retry#1..#3; m2 disputed #1 and #3 and the
// consolidator confirmed all three with no reason. That verdict asked a question, so it was
// provisional: its re-run (a new panel instance) carried m2's dispute of #3 and confirmed #1, which
// the re-run's members both confirmed. design_review_l1 reviewed beside the panel.

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import type {
  AttemptView,
  RecordView,
} from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import { attestationQuality } from '../../../src/run-insights/core/run-audit/checks/attestation-quality.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { attemptOf, ticketOf, viewOf } from '../../fixtures/run-records/views.js';

type Row = Record<string, unknown>;

const GATE = 'default-cr-5';
const SA = 'solution_architect';
const L3 = 'design_review_l3';
const L1 = 'design_review_l1';

function attestation(n: number, assessment: string, reason?: string): Row {
  return {
    activityType: SA,
    documentId: 'chk.retry',
    obligationId: `chk.retry#${String(n)}`,
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

function reviewOf(rows: Row[]): Row {
  return {
    contractId: 'design_review@1',
    payload: { verdict: 'approve' },
    upstreamConformance: rows,
  };
}

function memberOf(id: string, key: string, cycle: number, start: number, rows: Row[]): AttemptView {
  return attemptOf(
    {
      activityType: L3,
      activityRecordId: id,
      stepKey: `${GATE}--${L3}~${key}/cycle-${String(cycle)}`,
      inputData: { panel: { role: 'member', key } },
      outputData: reviewOf(rows),
    },
    start,
  );
}

function consolidatorOf(
  id: string,
  members: string[],
  start: number,
  rows: Row[],
  parameters?: Row,
): AttemptView {
  return attemptOf(
    {
      activityType: L3,
      activityRecordId: id,
      stepKey: `${GATE}--${L3}/cycle-1`,
      inputData: {
        panel: {
          role: 'consolidator',
          keys: members.map((_, i) => `m${String(i + 1)}`),
          memberRecordIds: members,
          assignmentId: 'assignment-l3',
          level: 'L3',
        },
        ...(parameters !== undefined && { parameters }),
      },
      outputData: reviewOf(rows),
    },
    start,
  );
}

function architect(): AttemptView {
  return attemptOf(
    {
      activityType: SA,
      activityRecordId: 'sa-1',
      stepKey: `${GATE}--${SA}/cycle-1`,
      outputData: { documentConformance: [] },
    },
    0,
  );
}

function l1(): AttemptView {
  return attemptOf(
    {
      activityType: L1,
      activityRecordId: 'l1-c1',
      stepKey: `${GATE}--${L1}/cycle-1`,
      outputData: reviewOf([
        attestation(1, 'confirmed', 'the cap is in retry.ts:12'),
        attestation(2, 'confirmed'),
        attestation(3, 'disputed', 'the retry has no ceiling'),
      ]),
    },
    10,
  );
}

function provisionalPanel(): AttemptView[] {
  return [
    memberOf('l3-m1-c1', 'm1', 1, 10, [
      attestation(1, 'confirmed'),
      attestation(2, 'confirmed'),
      attestation(3, 'confirmed', 'bounded by the queue'),
    ]),
    memberOf('l3-m2-c1', 'm2', 1, 10, [
      attestation(1, 'disputed', 'not verified line by line'),
      attestation(2, 'confirmed', 'cites the test'),
      attestation(3, 'disputed', 'no ceiling on the retry'),
    ]),
    consolidatorOf('l3-c1', ['l3-m1-c1', 'l3-m2-c1'], 16, [
      attestation(1, 'confirmed'),
      attestation(2, 'confirmed'),
      attestation(3, 'confirmed'),
    ]),
  ];
}

function rerunPanel(): AttemptView[] {
  return [
    memberOf('l3-m1-r', 'm1', 1, 30, [attestation(1, 'confirmed'), attestation(3, 'confirmed')]),
    memberOf('l3-m2-r', 'm2', 1, 30, [
      attestation(1, 'confirmed', 'the answer names the test'),
      attestation(3, 'disputed', 'still no ceiling'),
    ]),
    consolidatorOf(
      'l3-c1-rerun',
      ['l3-m1-r', 'l3-m2-r'],
      36,
      [attestation(1, 'confirmed'), attestation(3, 'disputed', 'm2: no ceiling')],
      { supersedesRecordId: 'l3-c1', reviewAnswers: [] },
    ),
  ];
}

function panelView(): RecordView {
  return viewOf({ attempts: [architect(), l1(), ...provisionalPanel(), ...rerunPanel()] });
}

const reviewerRows = (view: RecordView) =>
  (attestationQuality.run(view).rows ?? []).filter((row) => row['kind'] === 'reviewer');
const divergenceRows = (view: RecordView) =>
  (attestationQuality.run(view).rows ?? []).filter((row) => row['kind'] === 'divergence');

describe('attestation.quality@1', () => {
  it('counts a member dispute the provisional consolidator confirmed, its re-run marked superseded', () => {
    const result = attestationQuality.run(panelView());
    expect(result.status).toBe('fail');
    expect(divergenceRows(panelView())).toEqual([
      expect.objectContaining({
        key: 'l3-c1#1/solution_architect/chk.retry#1',
        attemptId: 'l3-c1#1',
        reviewer: L3,
        role: 'consolidator',
        panelRecordId: 'l3-c1',
        stepId: GATE,
        cycle: 1,
        producer: SA,
        obligationId: 'chk.retry#1',
        superseded: true,
        membersDisputing: 1,
        disputedBy: 'm2',
        reason: null,
        memberReason: 'not verified line by line',
      }),
      expect.objectContaining({
        obligationId: 'chk.retry#3',
        panelRecordId: 'l3-c1',
        superseded: true,
        disputedBy: 'm2',
        memberReason: 'no ceiling on the retry',
      }),
    ]);
    // The re-run carried m2's dispute of #3 and its members agreed on #1: no divergence there.
    expect(result.metrics).toMatchObject({ panels: 2, divergences: 2, divergencesSuperseded: 2 });
    expect(result.findings.map((f) => `${f.step ?? ''} ${f.key ?? ''}`)).toEqual([
      `${L3} solution_architect:chk.retry#1`,
      `${L3} solution_architect:chk.retry#3`,
    ]);
    expect(result.findings[0]).toMatchObject({
      severity: 'minor',
      category: 'panel_divergence',
      target: 'rogo_contract',
      title: `${L3}'s consolidator confirmed solution_architect's answer to chk.retry#1 in cycle 1 (a provisional verdict, later re-run), which m2 disputed: not verified line by line`,
    });
    expect(result.findings[0]?.evidence.map((e) => e.attempt)).toEqual(['l3-c1#1', 'l3-m2-c1#1']);
  });

  it('counts a consolidator confirming a member dispute in a verdict that stands', () => {
    const view = viewOf({ attempts: [architect(), ...provisionalPanel()] });
    const rows = divergenceRows(view);
    expect(rows.map((r) => `${String(r['obligationId'])} ${String(r['superseded'])}`)).toEqual([
      'chk.retry#1 false',
      'chk.retry#3 false',
    ]);
    expect(attestationQuality.run(view).metrics).toMatchObject({
      divergences: 2,
      divergencesSuperseded: 0,
    });
  });

  it('counts every member that disputed, in panel order', () => {
    const view = panelView();
    const m1 = view.attempts.find((a) => a.activityRecordId === 'l3-m1-c1');
    if (m1 !== undefined) {
      m1.outputData = reviewOf([attestation(1, 'disputed'), attestation(2, 'confirmed')]);
    }
    expect(divergenceRows(view)[0]).toMatchObject({
      obligationId: 'chk.retry#1',
      membersDisputing: 2,
      disputedBy: 'm1,m2',
      // The first member that gave a reason.
      memberReason: 'not verified line by line',
    });
  });

  it('counts confirms with no reason and the confirm rate per reviewer, members on their own', () => {
    const byKey = new Map(reviewerRows(panelView()).map((row) => [String(row['key']), row]));
    expect([...byKey.keys()]).toEqual([
      'l1-c1#1/solution_architect',
      'l3-m1-c1#1/solution_architect',
      'l3-m2-c1#1/solution_architect',
      'l3-c1#1/solution_architect',
      'l3-m1-r#1/solution_architect',
      'l3-m2-r#1/solution_architect',
      'l3-c1-rerun#1/solution_architect',
    ]);
    expect(byKey.get('l1-c1#1/solution_architect')).toMatchObject({
      reviewer: L1,
      role: 'reviewer',
      memberKey: null,
      panelRecordId: null,
      attested: 3,
      confirmed: 2,
      confirmedNoReason: 1,
      disputed: 1,
      confirmRate: 2 / 3,
      superseded: false,
    });
    expect(byKey.get('l3-c1#1/solution_architect')).toMatchObject({
      reviewer: L3,
      role: 'consolidator',
      panelRecordId: 'l3-c1',
      attested: 3,
      confirmed: 3,
      confirmedNoReason: 3,
      disputed: 0,
      confirmRate: 1,
      superseded: true,
    });
    // A member is a reviewer of its own, in the panel instance its consolidator's record names.
    expect(byKey.get('l3-m1-c1#1/solution_architect')).toMatchObject({
      reviewer: `${L3}~m1`,
      role: 'panel_member',
      memberKey: 'm1',
      panelRecordId: 'l3-c1',
      stepId: GATE,
      cycle: 1,
      confirmed: 3,
      confirmedNoReason: 2,
    });
    expect(byKey.get('l3-m2-c1#1/solution_architect')).toMatchObject({
      reviewer: `${L3}~m2`,
      confirmed: 1,
      confirmedNoReason: 0,
      disputed: 2,
      confirmRate: 1 / 3,
    });
    expect(byKey.get('l3-m2-r#1/solution_architect')).toMatchObject({
      reviewer: `${L3}~m2`,
      panelRecordId: 'l3-c1-rerun',
      superseded: false,
    });
    expect(attestationQuality.run(panelView()).metrics).toMatchObject({
      rows: 9,
      reviewers: 4,
      verdicts: 7,
      attested: 18,
      confirmed: 13,
      confirmedNoReason: 9,
      disputed: 5,
    });
  });

  it('keeps one row per producer, the last attestation of an obligation winning', () => {
    const view = viewOf({
      attempts: [
        attemptOf({
          activityType: 'plan_review_l1',
          activityRecordId: 'pr-1',
          outputData: reviewOf([
            attestation(1, 'disputed', 'first look'),
            attestation(1, 'confirmed'),
            {
              activityType: 'release_planner',
              obligationId: 'plan.std#1',
              assessment: 'confirmed',
            },
          ]),
        }),
      ],
    });
    const rows = reviewerRows(view);
    expect(rows.map((r) => `${String(r['producer'])} ${String(r['attested'])}`)).toEqual([
      'solution_architect 1',
      'release_planner 1',
    ]);
    expect(rows[0]).toMatchObject({ confirmed: 1, confirmedNoReason: 1, disputed: 0 });
  });

  it('has no divergence without a panel', () => {
    const view = viewOf({
      attempts: [
        architect(),
        l1(),
        attemptOf(
          {
            activityType: L3,
            activityRecordId: 'l3-single',
            stepKey: `${GATE}--${L3}/cycle-1`,
            outputData: reviewOf([attestation(3, 'confirmed')]),
          },
          12,
        ),
      ],
    });
    const result = attestationQuality.run(view);
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(divergenceRows(view)).toEqual([]);
    expect(result.metrics).toMatchObject({ panels: 0, divergences: 0, reviewers: 2 });
  });

  it("leaves out a member whose run failed, and marks a person's verdict", () => {
    const view = viewOf({ attempts: [architect(), ...provisionalPanel()] });
    const m2 = view.attempts.find((a) => a.activityRecordId === 'l3-m2-c1');
    if (m2 !== undefined) m2.status = 'failed';
    expect(divergenceRows(view)).toEqual([]);
    expect(reviewerRows(view).map((r) => r['reviewer'])).toEqual([`${L3}~m1`, L3]);

    const byPerson = viewOf({ attempts: [architect(), l1()] });
    const reviewer = byPerson.attempts.find((a) => a.activityRecordId === 'l1-c1');
    if (reviewer !== undefined) reviewer.tickets = [ticketOf({ kind: 'human' })];
    expect(reviewerRows(byPerson)[0]).toMatchObject({ person: true });
  });

  it('is not applicable on a run no reviewer attested', () => {
    expect(attestationQuality.run(viewOf({ attempts: [architect()] })).status).toBe(
      'not_applicable',
    );
    expect(attestationQuality.run(viewOf()).rows).toEqual([]);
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
    attempts: panelView().attempts.map((attempt) => ({
      id: attempt.activityRecordId,
      activityType: attempt.activityType,
      status: attempt.status,
      ...(attempt.startedAt !== null && { startedAt: attempt.startedAt }),
      extra: {
        completedAt: attempt.completedAt,
        outputData: attempt.outputData,
        inputData: { ...attempt.inputData, stepKey: attempt.stepKey },
      },
    })),
  });
  return audits.auditRecord(recordId, set, { rebuild: true });
}

describe('attestation.quality@1 in the audit', () => {
  it('keeps the rows under audit@6, reviewers first in attempt order, and none under audit@5', async () => {
    const audit = await auditUnder('audit@6');
    expect(audit?.checks.find((c) => c.checkId === 'attestation.quality@1')).toMatchObject({
      status: 'fail',
      severity: 'advisory',
      metrics: expect.objectContaining({ divergences: 2 }),
    });
    expect(audit?.attestations.map((r) => `${r.kind} ${r.key}`)).toEqual([
      'reviewer l1-c1#1/solution_architect',
      'reviewer l3-m1-c1#1/solution_architect',
      'reviewer l3-m2-c1#1/solution_architect',
      'reviewer l3-c1#1/solution_architect',
      'reviewer l3-m1-r#1/solution_architect',
      'reviewer l3-m2-r#1/solution_architect',
      'reviewer l3-c1-rerun#1/solution_architect',
      'divergence l3-c1#1/solution_architect/chk.retry#1',
      'divergence l3-c1#1/solution_architect/chk.retry#3',
    ]);
    expect(audit?.attestations.find((r) => r.kind === 'divergence')).toEqual({
      kind: 'divergence',
      key: 'l3-c1#1/solution_architect/chk.retry#1',
      attemptId: 'l3-c1#1',
      activityType: L3,
      reviewer: L3,
      role: 'consolidator',
      memberKey: null,
      panelRecordId: 'l3-c1',
      stepId: GATE,
      cycle: 1,
      producer: SA,
      obligationId: 'chk.retry#1',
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
      memberReason: 'not verified line by line',
    });

    const older = await auditUnder('audit@5');
    expect(older?.checks.map((c) => c.checkId)).not.toContain('attestation.quality@1');
    expect(older?.attestations).toEqual([]);
  });
});
