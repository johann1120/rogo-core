// `pnpm run-audit:rebuild` under `audit@4` (by name: `audit@5` is current) over a fixture record (design-review-convergence 7.9):
// the sealed record of the obligation fixture run (`obligation-view.ts`), written into the record
// store, is audited again under the current set the way the script walks the final records — its
// obligation ledger and coverage rows folded into the audit, the new checks failing where the run
// says they should — a second rebuild skips it, and a rebuild under `audit@3` sits beside it with
// its per-document ledger and no obligation rows.

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { FinalRecordsCursor } from '../../../src/run-insights/core/run-analysis/domain/scope.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  AUDIT_SETS,
  registerAuditChecks,
} from '../../../src/run-insights/core/run-audit/check-sets.js';
import type { RunAudit } from '../../../src/run-insights/core/run-audit/domain.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { type FixtureAttempt, writeFixtureRecord } from '../../_helpers/run-records.js';
import { obligationView } from '../../fixtures/run-records/obligation-view.js';

const logger = pino({ level: 'silent' });
const now = (): Date => new Date('2026-10-15T12:00:00.000Z');
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';

// The fixture view's attempts as the recorder would have written them.
function fixtureAttempts(): FixtureAttempt[] {
  return obligationView().attempts.map((attempt) => ({
    id: attempt.activityRecordId,
    activityType: attempt.activityType,
    status: attempt.status,
    ...(attempt.startedAt !== null && { startedAt: attempt.startedAt }),
    extra: {
      completedAt: attempt.completedAt,
      phaseId: attempt.phaseId,
      outputData: attempt.outputData,
      documentsDelivered: attempt.documentsDelivered,
      submitRejections: attempt.submitRejections,
      inputData: {
        stepKey: attempt.stepKey,
        doerFlow: attempt.activityType === 'developer' ? 'doer-reviewer' : 'doer-review-and-do',
      },
    },
  }));
}

describe('run-audit:rebuild under audit@4 over a fixture record', () => {
  it('folds the obligation ledger and coverage, skips a second time, and sits beside audit@3', async () => {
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
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts: fixtureAttempts(),
    });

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

    // audit@4, the set that brought the obligation ledger; `audit@5` (current) keeps its checks.
    expect(AUDIT_SETS['audit@5']).toEqual(
      expect.arrayContaining([...(AUDIT_SETS['audit@4'] ?? [])]),
    );
    const first = await rebuild('audit@4');
    expect(first.skipped).toBe(0);
    const [audit] = first.written;
    expect(audit).toMatchObject({
      recordId,
      checkSet: 'audit@4',
      setVersion: 4,
      rebuild: true,
      complete: true,
      errored: 0,
    });

    const failed = audit?.checks.filter((c) => c.status === 'fail').map((c) => c.checkId);
    expect(failed).toEqual(
      expect.arrayContaining([
        'obligations.unanswered@1',
        'obligations.unattested@1',
        'obligations.disputed@1',
        'obligations.ledger_mismatch@1',
        'findings.off_list@1',
      ]),
    );
    expect(audit?.ledger).toEqual([]);

    // Where each obligation of the final design stood at seal.
    const atSeal = (audit?.obligations ?? [])
      .filter((o) => o.role === 'doer' && o.final === true && o.producer === 'solution_architect')
      .map((o) => [o.obligationId, o.standing, o.disputes, o.resolved]);
    expect(atSeal).toEqual(
      expect.arrayContaining([
        ['chk.retry#2', 'confirmed', 1, true],
        ['std.api#1', 'disputed', 1, false],
        ['chk.retry#3', 'unattested', 0, false],
      ]),
    );
    const mismatch = audit?.obligations.filter((o) => o.digestMatch === false) ?? [];
    expect(mismatch).toEqual([]);
    // The security lens attested no obligation, so its mismatch is a check result, not a row.
    expect(
      audit?.checks.find((c) => c.checkId === 'obligations.ledger_mismatch@1')?.metrics,
    ).toEqual({ reviewers: 4 });

    expect(
      (audit?.coverage ?? []).filter((c) => c.uncovered === true).map((c) => `${c.kind} ${c.key}`),
    ).toEqual(['area notifications', 'area web', 'path apps/web/src/billing/Pay.tsx']);
    expect((audit?.coverage ?? []).filter((c) => c.kind === 'off_list')).toHaveLength(3);
    expect((audit?.coverage ?? []).filter((c) => c.kind === 'refused')).toHaveLength(1);

    // The audit's findings are kept under its analysis, one per obligation finding.
    const findings = await analysis.findingsOf(audit?.analysisId ?? '');
    expect(
      findings
        .filter(
          (f) => f.checkOrKind.startsWith('obligations.') || f.checkOrKind.startsWith('findings.'),
        )
        .map((f) => `${f.checkOrKind} ${f.step ?? ''} ${f.key ?? ''}`)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual([
      'findings.off_list@1 design_review_security c1',
      'obligations.disputed@1 solution_architect std.api#1',
      'obligations.ledger_mismatch@1 design_review_security solution_architect',
      'obligations.unanswered@1 developer std.api#1',
      'obligations.unattested@1 solution_architect chk.retry#3',
    ]);

    // The checks are pure and versioned: the same set again writes nothing.
    expect(await rebuild('audit@4')).toMatchObject({ written: [], skipped: 1 });

    // An older set rebuilds beside it, with its per-document ledger and no obligation rows.
    const older = await rebuild('audit@3');
    expect(older.written[0]).toMatchObject({ checkSet: 'audit@3', obligations: [], coverage: [] });
    expect(older.written[0]?.ledger.length).toBeGreaterThan(0);
    // The latest audit is still the highest set version.
    expect((await store.latestOf(recordId))?.checkSet).toBe('audit@4');
    const current = await rebuild('audit@15');
    expect(current.written[0]).toMatchObject({ checkSet: 'audit@15', complete: true, errored: 0 });
    const rows = (await store.latestOf(recordId))?.obligations ?? [];
    expect(
      rows.find((row) => row.attemptId === 'sa-2#1' && row.obligationId === 'chk.retry#2'),
    ).toMatchObject({
      doerFlow: 'doer-review-and-do',
      obligationDigest: '01234567',
      answered: true,
      answerOwed: true,
      evidenceOwed: true,
      evidenceSupplied: true,
      reviewOwed: true,
      resolved: true,
      reopened: false,
    });
    expect(
      rows.find((row) => row.attemptId === 'dev-1#1' && row.obligationId === 'std.api#1'),
    ).toMatchObject({
      doerFlow: 'doer-reviewer',
      answered: false,
      answerOwed: true,
      evidenceOwed: false,
    });
    expect(current.written[0]?.coverage.filter((row) => row.kind === 'off_list')).toHaveLength(3);
    expect(audit?.obligations.every((row) => row.answerOwed === null)).toBe(true);
    expect(await rebuild('audit@15')).toMatchObject({ written: [], skipped: 1 });
  });
});
