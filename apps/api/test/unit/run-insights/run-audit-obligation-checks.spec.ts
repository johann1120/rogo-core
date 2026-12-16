// The run audit at obligation granularity (design-review-convergence 7.9, `audit@4`): each new
// check on the fixture run (`obligation-view.ts`) — an obligation left unanswered, one no review
// attested, one disputed at seal and one disputed then resolved, a review that attested another
// list than its producer stamped, a blocking finding on no disputed obligation — the rows of
// `run.obligation_ledger@1`, and records from before the ledger, a panel member and a person's
// verdict.

import { describe, expect, it } from 'vitest';

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { findingsOffList } from '../../../src/run-insights/core/run-audit/checks/findings-off-list.js';
import { obligationLedger } from '../../../src/run-insights/core/run-audit/checks/obligation-ledger.js';
import { obligationsDisputed } from '../../../src/run-insights/core/run-audit/checks/obligations-disputed.js';
import { obligationsLedgerMismatch } from '../../../src/run-insights/core/run-audit/checks/obligations-ledger-mismatch.js';
import { obligationsUnanswered } from '../../../src/run-insights/core/run-audit/checks/obligations-unanswered.js';
import {
  obligationsUnattested,
  obligationsUnattestedCarried,
} from '../../../src/run-insights/core/run-audit/checks/obligations-unattested.js';
import { runObligationLedger } from '../../../src/run-insights/core/run-audit/checks/run-obligation-ledger.js';
import {
  obligationView,
  SA2_DIGEST,
  WRONG_DIGEST,
} from '../../fixtures/run-records/obligation-view.js';
import {
  attemptOf,
  attestationOf,
  claimOf,
  deliveryOf,
  ticketOf,
  viewOf,
} from '../../fixtures/run-records/views.js';

const byName = (a: string, b: string): number => a.localeCompare(b);

const keys = (result: ReturnType<typeof obligationsUnanswered.run>) =>
  result.findings.map((f) => `${f.step} ${f.key}`);

describe('the obligation checks (audit@4)', () => {
  it('obligations.unanswered@1: an owed obligation with no answer, a row answering a lone #1', () => {
    const result = obligationsUnanswered.run(obligationView());
    expect(result.status).toBe('fail');
    // dev-1 answered rule.log by its row alone (its only obligation is #1) and std.api not at all;
    // the architect answered std.api#1 by its row alone; the guideline is owed nothing.
    expect(keys(result)).toEqual(['developer std.api#1']);
    expect(result.findings[0]).toMatchObject({
      severity: 'major',
      category: 'obligation_unanswered',
    });
  });

  it('obligations.unattested@1: a review attested the record and none attested the obligation', () => {
    const result = obligationsUnattested.run(obligationView());
    expect(result.status).toBe('fail');
    expect(keys(result)).toEqual(['solution_architect chk.retry#3']);
    expect(result.findings[0]?.title).toContain('was attested by no review of it');
  });

  // audit@7 (obligation-list-review-and-scoped-revision 4.3): a reviewer that re-checks only what
  // failed carries its earlier confirm instead of attesting it again.
  it('obligations.unattested@2: does not fire on a carried confirm; @1 still does', () => {
    const view = obligationView();
    // Unchanged where nothing was carried.
    expect(obligationsUnattestedCarried.run(view)).toEqual({
      ...obligationsUnattested.run(view),
    });
    const reviewer = view.attempts.find((a) => a.activityRecordId === 'dr-2');
    if (reviewer?.outputData == null) throw new Error('no dr-2');
    reviewer.outputData['carriedConfirms'] = [
      {
        producer: 'solution_architect',
        obligationId: 'chk.retry#3',
        fromRecordId: 'dr-1',
        round: 1,
      },
    ];
    expect(keys(obligationsUnattested.run(view))).toEqual(['solution_architect chk.retry#3']);
    const carried = obligationsUnattestedCarried.run(view);
    expect(carried.status).toBe('pass');
    expect(carried.findings).toEqual([]);
    // A carried confirm of another producer's obligation, or another id, carries nothing here.
    reviewer.outputData['carriedConfirms'] = [
      { producer: 'release_planner', obligationId: 'chk.retry#3', fromRecordId: 'dr-1', round: 1 },
      {
        producer: 'solution_architect',
        obligationId: 'chk.retry#9',
        fromRecordId: 'dr-1',
        round: 1,
      },
    ];
    expect(keys(obligationsUnattestedCarried.run(view))).toEqual([
      'solution_architect chk.retry#3',
    ]);
  });

  it('obligations.disputed@1: disputed at seal fails, disputed then confirmed is resolved', () => {
    const result = obligationsDisputed.run(obligationView());
    expect(result.status).toBe('fail');
    expect(keys(result)).toEqual(['solution_architect std.api#1']);
    expect(result.findings[0]?.title).toBe(
      "design_review_l1 disputed solution_architect's answer to std.api#1: the error shape is not the standard one",
    );
    expect(result.metrics).toMatchObject({ resolved: 1 });
    const resolved = obligationLedger(obligationView()).entries.find(
      (e) => e.producer.final && e.obligation.id === 'chk.retry#2',
    );
    expect(resolved).toMatchObject({ standing: 'confirmed', disputes: 1, resolved: true });
  });

  it('obligations.ledger_mismatch@1: a review attested a digest its producer never stamped', () => {
    const result = obligationsLedgerMismatch.run(obligationView());
    expect(result.status).toBe('fail');
    expect(keys(result)).toEqual(['design_review_security solution_architect']);
    expect(result.findings[0]?.title).toContain(
      `${WRONG_DIGEST}, but the record stamped ${SA2_DIGEST}`,
    );
    expect(result.metrics).toEqual({ reviewers: 4 });
  });

  it('findings.off_list@1: a kept blocking finding on no obligation; one on a disputed one passes', () => {
    const result = findingsOffList.run(obligationView());
    expect(result.status).toBe('fail');
    expect(keys(result)).toEqual(['design_review_security c1']);
    expect(result.findings[0]?.title).toContain('must_fix finding c1 names no obligation');
  });

  it('findings.off_list@1: a blocking finding naming an obligation it did not dispute', () => {
    const view = obligationView();
    const reviewer = view.attempts.find((a) => a.activityRecordId === 'dr-2');
    const payload = reviewer?.outputData?.['payload'] as { comments: Record<string, unknown>[] };
    payload.comments.push({
      id: 'c2',
      kind: 'must_fix',
      obligationId: 'chk.retry#1',
      comment: ['x'],
    });
    expect(keys(findingsOffList.run(view))).toEqual([
      'design_review_l1 c2',
      'design_review_security c1',
    ]);
  });

  it("a person's verdict is not judged for off-list findings", () => {
    const view = obligationView();
    const sec = view.attempts.find((a) => a.activityRecordId === 'sec');
    if (sec !== undefined) sec.tickets = [ticketOf({ kind: 'human' })];
    expect(findingsOffList.run(view).findings).toEqual([]);
  });

  it('passes a run whose lists are answered, attested and agreed', () => {
    const view = viewOf({
      attempts: obligationView().attempts.filter((a) =>
        ['intake', 'sa-1', 'dr-1', 'sa-2', 'dr-2'].includes(a.activityRecordId),
      ),
    });
    expect(obligationsLedgerMismatch.run(view).status).toBe('pass');
    expect(findingsOffList.run(view).status).toBe('pass');
    expect(obligationsUnanswered.run(view).status).toBe('pass');
  });

  it('is not applicable on a run with no list and no review', () => {
    const view = viewOf({ attempts: [attemptOf({ activityType: 'developer' })] });
    for (const check of [
      obligationsUnanswered,
      obligationsUnattested,
      obligationsDisputed,
      obligationsLedgerMismatch,
      findingsOffList,
    ]) {
      expect(check.run(view).status, check.id).toBe('not_applicable');
    }
  });
});

// A record from before the ledger: a doer's rows, attested per document.
function preLedgerView(assessment: string): RecordView {
  return viewOf({
    attempts: [
      attemptOf(
        {
          activityType: 'solution_architect',
          documentsDelivered: deliveryOf([['rule.a', 'blocking']]),
          outputData: {
            documentConformance: [claimOf('rule.a'), claimOf('std.b', 'checked', 'advisory')],
          },
        },
        0,
        5,
      ),
      attemptOf(
        {
          activityType: 'design_review',
          outputData: {
            documentConformance: [],
            upstreamConformance: [attestationOf('solution_architect', 'rule.a', assessment, 'no')],
          },
        },
        10,
        5,
      ),
    ],
  });
}

describe('records from before the ledger', () => {
  it('reads a doer as one obligation per answered document, attested by its document', () => {
    expect(keys(obligationsDisputed.run(preLedgerView('disputed')))).toEqual([
      'solution_architect rule.a',
    ]);
    expect(obligationsDisputed.run(preLedgerView('confirmed')).status).toBe('pass');
    // Nothing is stamped, so nothing is unanswered, mismatched or judged off-list.
    expect(obligationsUnanswered.run(preLedgerView('confirmed')).status).toBe('not_applicable');
    expect(obligationsLedgerMismatch.run(preLedgerView('confirmed')).status).toBe('not_applicable');
    expect(findingsOffList.run(preLedgerView('confirmed')).status).toBe('not_applicable');
    // An advisory document is not owed an attestation on a pre-ledger record.
    expect(obligationsUnattested.run(preLedgerView('confirmed')).status).toBe('pass');
  });

  it('says a blocking claim was not delivered to the review that missed it', () => {
    const view = preLedgerView('confirmed');
    const review = view.attempts[1];
    if (review !== undefined) {
      review.outputData = { upstreamConformance: [] };
      review.documentsDelivered = deliveryOf([], {
        claimsNotDelivered: [{ activityType: 'solution_architect', documentId: 'rule.a' }],
      });
    }
    const result = obligationsUnattested.run(view);
    expect(keys(result)).toEqual(['solution_architect rule.a']);
    expect(result.findings[0]?.title).toContain('was not delivered to design_review');
  });
});

describe('panel members', () => {
  it("a member's attestation lands nowhere; its consolidator's does", () => {
    const view = obligationView();
    const dr2 = view.attempts.find((a) => a.activityRecordId === 'dr-2');
    if (dr2 !== undefined) dr2.inputData = { panel: { role: 'member', key: 'm1' } };
    // Without dr-2, std.api#1 stands confirmed (dr-1 on sa-1 does not reach sa-2) and chk.retry#2
    // is never resolved on sa-2 — only the security lens attested it, and it attested nothing.
    expect(obligationsDisputed.run(view).findings).toEqual([]);
    const rows = runObligationLedger.run(view).rows ?? [];
    expect(rows.filter((r) => r['role'] === 'panel_member').map((r) => r['obligationId'])).toEqual([
      'chk.retry#1',
      'chk.retry#2',
      'std.api#1',
    ]);
  });
});

describe('a design panel member (mvp-rework 09)', () => {
  it("a member's doer rows are `panel_member`; the consolidator's stay `doer`", () => {
    const view = obligationView();
    const sa1 = view.attempts.find((a) => a.activityRecordId === 'sa-1');
    if (sa1 === undefined) throw new Error('fixture');
    sa1.inputData = { panel: { role: 'member', key: 'm1' } };
    const sa2 = view.attempts.find((a) => a.activityRecordId === 'sa-2');
    if (sa2 !== undefined) {
      sa2.inputData = {
        panel: { role: 'consolidator', keys: ['m1'], memberRecordIds: ['sa-1'], level: 2 },
      };
    }
    const rows = runObligationLedger.run(view).rows ?? [];
    const memberRows = rows.filter((r) => r['attemptId'] === 'sa-1#1');
    expect(memberRows.length).toBeGreaterThan(0);
    expect(memberRows.every((r) => r['role'] === 'panel_member')).toBe(true);
    // The member's own list and answers, as a doer row carries them.
    expect(memberRows.every((r) => r['producer'] === 'solution_architect')).toBe(true);
    const consolidatorRows = rows.filter((r) => r['attemptId'] === 'sa-2#1');
    expect(consolidatorRows.length).toBeGreaterThan(0);
    expect(consolidatorRows.every((r) => r['role'] === 'doer')).toBe(true);
  });
});

describe('run.obligation_ledger@1', () => {
  it('one row per obligation × step × attempt, with where each stood at seal', () => {
    const result = runObligationLedger.run(obligationView());
    expect(result.status).toBe('pass');
    const rows = result.rows ?? [];
    expect(result.metrics).toEqual({ rows: rows.length });
    const finalSa = rows.filter((r) => r['attemptId'] === 'sa-2#1');
    expect(
      finalSa.map((r) => [
        r['obligationId'],
        r['answer'],
        r['standing'],
        r['disputes'],
        r['resolved'],
      ]),
    ).toEqual([
      ['chk.retry#1', 'holds', 'confirmed', 0, false],
      ['chk.retry#2', 'holds', 'confirmed', 1, true],
      ['std.api#1', 'holds', 'disputed', 1, false],
      ['ref.notes#1', null, 'not_owed', 0, false],
      ['chk.retry#3', 'holds', 'unattested', 0, false],
    ]);
    expect(finalSa.every((r) => r['final'] === true && r['role'] === 'doer')).toBe(true);
    // The first cycle's record is no final one.
    expect(rows.filter((r) => r['attemptId'] === 'sa-1#1').every((r) => r['final'] === false)).toBe(
      true,
    );
    const dispute = rows.find(
      (r) => r['attemptId'] === 'dr-1#1' && r['obligationId'] === 'chk.retry#2',
    );
    expect(dispute).toMatchObject({
      role: 'reviewer',
      producer: 'solution_architect',
      producerAttemptId: 'sa-1#1',
      level: 'must',
      n: 2,
      assessment: 'disputed',
      reason: 'the retry has no bound',
      digestMatch: true,
      findings: 1,
      blockingFindings: 1,
    });
    const unanswered = rows.find(
      (r) => r['attemptId'] === 'dev-1#1' && r['obligationId'] === 'std.api#1',
    );
    expect(unanswered).toMatchObject({
      answer: null,
      level: 'explain',
      ledgerDigest: 'dddddddddddddddd',
    });
    const review = rows.find(
      (r) => r['attemptId'] === 'cr-1#1' && r['obligationId'] === 'rule.log#1',
    );
    expect(review).toMatchObject({ producerAttemptId: 'dev-1#1', digestMatch: true });
    // Every row carries the same columns, so the store takes them as they are.
    const columns = Object.keys(rows[0] ?? {})
      .toSorted(byName)
      .join(',');
    expect(rows.every((r) => Object.keys(r).toSorted(byName).join(',') === columns)).toBe(true);
  });

  // in-session-doer-validation 1.6 — an answer's own `verified` is the one carried; an item
  // stored before items were stamped carries its row's.
  it("carries an item's own verified, and its row's where the item has none", () => {
    const view = obligationView();
    const sa2 = view.attempts.find((a) => a.activityRecordId === 'sa-2');
    const rows = sa2?.outputData?.['documentConformance'] as {
      items?: Record<string, unknown>[];
    }[];
    const items = rows[0]?.items ?? [];
    if (items[0] !== undefined) items[0]['verified'] = 'not_checked';
    if (items[1] !== undefined) items[1]['verified'] = 'checked';
    const ledgerRows = (runObligationLedger.run(view).rows ?? []).filter(
      (r) => r['attemptId'] === 'sa-2#1' && String(r['obligationId']).startsWith('chk.retry#'),
    );
    expect(ledgerRows.map((r) => [r['obligationId'], r['verified']])).toEqual([
      ['chk.retry#1', 'not_checked'],
      ['chk.retry#2', 'checked'],
      ['chk.retry#3', 'checked'],
    ]);
  });

  it('keys a pre-ledger row by its document', () => {
    const rows = runObligationLedger.run(preLedgerView('disputed')).rows ?? [];
    expect(rows.map((r) => [r['role'], r['obligationId'], r['granularity'], r['level']])).toEqual([
      ['doer', 'rule.a', 'document', 'must'],
      ['doer', 'std.b', 'document', 'explain'],
      ['reviewer', 'rule.a', 'document', 'must'],
    ]);
  });
});
