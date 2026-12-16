// The review-panels baseline, the run audit (_plans/review-panels.md, step 1.0.1). Taken before
// any of the plan's changes — Phase 5.3 ships its run-audit changes as `audit@2` — so each later
// phase can tell the diffs it meant from the ones it did not: `audit@1` over these records must
// stay exactly what it is. Update a snapshot only on purpose, with the reason written in the
// phase that does it.
//
// What `pnpm run-audit:rebuild` does (scripts/run-audit-rebuild.ts), on fakes: walk the final
// records in seal order and audit each under a set with `rebuild: true`, counting audited,
// skipped and failed. The records are single-reviewer runs — no attempt carries a `panel` key —
// sealed as the Run Recorder seals them (test/_helpers/run-records.ts):
//
//   design-and-plan  the design gate at L2 over two cycles (the level reviewer revises, the
//                    architect revises, both reviewers approve), each reviewer attesting the
//                    architect's document claims; the plan gate with a failed review record
//                    before the one that stood
//   code-and-merge   a phase's code gate over two cycles (verification and the level reviewer),
//                    then the merge gate's final review
//   cancelled        a cancelled CR whose only design review failed
//   (a snapshot record, which the rebuild never walks)
//
// Pinned: the rebuild's counts, each final record's audit (checks, numbers, document ledger,
// attempts) and its findings, and a second rebuild skipping every record already audited.
// The ids the fakes mint and the seal time are normalised; every other clock is fixed.
//
// The rest of this baseline is named in review-panels-baseline.spec.ts.

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { FinalRecordsCursor } from '../../../src/run-insights/core/run-analysis/domain/scope.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { type FixtureAttempt, writeFixtureRecord } from '../../_helpers/run-records.js';
import { attestationOf, claimOf, deliveryOf, eventOf } from '../../fixtures/run-records/views.js';

type Json = Record<string, unknown>;

// The set the baseline is taken under. A later set (`audit@2`) sits beside it.
const SET = 'audit@1';
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const CLOCK = Date.parse('2026-10-05T12:00:00.000Z');
const logger = pino({ level: 'silent' });
const now = (): Date => new Date(CLOCK);

const DELIVERED = deliveryOf([
  ['rule.a', 'blocking'],
  ['std.b', 'advisory'],
]);

// `minutes` after 10:00 on the run's day.
function at(minutes: number): string {
  return new Date(Date.parse('2026-10-02T10:00:00.000Z') + minutes * 60_000).toISOString();
}

// One attempt of a step, `minutes` long from `start`, in the step folder `stepKey`.
function attempt(
  id: string,
  activityType: string,
  stepKey: string,
  start: number,
  extra: Json = {},
  minutes = 5,
): FixtureAttempt {
  return {
    id,
    activityType,
    startedAt: at(start),
    ...(extra['status'] === 'failed' && { status: 'failed' }),
    extra: {
      completedAt: at(start + minutes),
      inputData: { stepKey },
      documentsDelivered: DELIVERED,
      trigger: { trigger: 'first', cycle: Number(stepKey.split('cycle-')[1] ?? 1) },
      ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'status')),
    },
  };
}

// A producer that filed its claims on the delivered documents.
const CLAIMS: Json = {
  outputData: {
    documentConformance: [claimOf('rule.a'), claimOf('std.b', 'not_checked', 'advisory')],
  },
};

// A reviewer's verdict and its attestation of the producer's claim.
function review(decision: 'approved' | 'rejected', producer: string, assessment: string): Json {
  return {
    outputData: {
      decision,
      payload: { verdict: decision === 'approved' ? 'approve' : 'revise' },
      documentConformance: [],
      upstreamConformance: [
        attestationOf(
          producer,
          'rule.a',
          assessment,
          assessment === 'confirmed' ? undefined : 'the locator names no test',
        ),
      ],
    },
  };
}

const DESIGN = 'default-cr-3';
const PLAN = 'default-cr-6';
const CODE = 'phase-1--default-phase-2';

const RECORDS: {
  label: string;
  crId: string;
  crStatus?: string;
  kind?: 'final' | 'snapshot';
  attempts: FixtureAttempt[];
  events?: Json[];
}[] = [
  {
    label: 'design-and-plan',
    crId: 'c0000000-0000-4000-8000-000000000001',
    attempts: [
      attempt('sa-1', 'solution_architect', 'default-cr-2--solution_architect/cycle-1', 0, CLAIMS),
      attempt(
        'dr2-1',
        'design_review_l2',
        `${DESIGN}--design_review_l2/cycle-1`,
        10,
        review('rejected', 'solution_architect', 'disputed'),
        // Decides after the security lens, so its dispute is the attestation that stands.
        6,
      ),
      attempt(
        'drs-1',
        'design_review_security',
        `${DESIGN}--design_review_security/cycle-1`,
        10,
        review('approved', 'solution_architect', 'confirmed'),
      ),
      attempt('sa-2', 'solution_architect', `${DESIGN}--solution_architect/cycle-2`, 20, {
        ...CLAIMS,
        trigger: { trigger: 'send_back', cycle: 2 },
      }),
      attempt(
        'dr2-2',
        'design_review_l2',
        `${DESIGN}--design_review_l2/cycle-2`,
        30,
        review('approved', 'solution_architect', 'confirmed'),
      ),
      attempt(
        'drs-2',
        'design_review_security',
        `${DESIGN}--design_review_security/cycle-2`,
        30,
        review('approved', 'solution_architect', 'confirmed'),
      ),
      attempt('rp-1', 'release_planner', 'default-cr-5--release_planner/cycle-1', 40, CLAIMS),
      attempt('pr2-1', 'plan_review_l2', `${PLAN}--plan_review_l2/cycle-1`, 50, {
        status: 'failed',
        errorMessage: 'plan_review_l2 ended before calling submit_plan_review',
        outputData: null,
      }),
      attempt(
        'pr2-2',
        'plan_review_l2',
        `${PLAN}--plan_review_l2/cycle-1`,
        60,
        review('approved', 'release_planner', 'confirmed'),
      ),
    ],
    events: [
      eventOf('cr.gate.cycle.iterated', { producer: 'solution_architect', cycle: 1 }),
      eventOf('cr.gate.lens_skipped', {
        producer: 'solution_architect',
        cycle: 1,
        skipped: [{ activityType: 'design_review_ops', reason: 'nothing to deploy' }],
      }),
    ],
  },
  {
    label: 'code-and-merge',
    crId: 'c0000000-0000-4000-8000-000000000002',
    attempts: [
      attempt('dev-1', 'developer', 'phase-1--default-phase-1--developer/cycle-1', 0, CLAIMS, 20),
      attempt(
        'lv-1',
        'local_verification',
        `${CODE}--local_verification/cycle-1`,
        25,
        { outputData: { decision: 'approved' }, documentsDelivered: null },
        2,
      ),
      attempt(
        'cr2-1',
        'code_review_l2',
        `${CODE}--code_review_l2/cycle-1`,
        30,
        review('rejected', 'developer', 'disputed'),
      ),
      attempt('dev-2', 'developer', `${CODE}--developer/cycle-2`, 40, {
        ...CLAIMS,
        trigger: { trigger: 'send_back', cycle: 2 },
      }),
      attempt(
        'lv-2',
        'local_verification',
        `${CODE}--local_verification/cycle-2`,
        60,
        { outputData: { decision: 'approved' }, documentsDelivered: null },
        2,
      ),
      attempt(
        'cr2-2',
        'code_review_l2',
        `${CODE}--code_review_l2/cycle-2`,
        65,
        review('approved', 'developer', 'confirmed'),
      ),
      attempt(
        'crr-1',
        'cr_reviewer',
        'default-cr-8--cr_reviewer/cycle-1',
        80,
        review('approved', 'developer', 'confirmed'),
      ),
    ],
  },
  {
    label: 'cancelled',
    crId: 'c0000000-0000-4000-8000-000000000003',
    crStatus: 'cancelled',
    attempts: [
      attempt('sa-c', 'solution_architect', 'default-cr-2--solution_architect/cycle-1', 0, CLAIMS),
      attempt('dr1-c', 'design_review_l1', `${DESIGN}--design_review_l1/cycle-1`, 10, {
        status: 'failed',
        errorMessage: 'design_review_l1 ended before calling submit_design_review',
        outputData: null,
      }),
    ],
  },
  {
    label: 'snapshot',
    crId: 'c0000000-0000-4000-8000-000000000004',
    kind: 'snapshot',
    crStatus: 'design_review',
    attempts: [
      attempt('sa-s', 'solution_architect', 'default-cr-2--solution_architect/cycle-1', 0, CLAIMS),
    ],
  },
];

// The ids the fakes mint, by label; any other uuid becomes `<id>`. The fixture's own ids (crs,
// attempts, customer) are fixed and kept.
function normalised(value: unknown, labels: ReadonlyMap<string, string>): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    let out = value;
    for (const [id, label] of labels) out = out.replaceAll(id, label);
    return out.replaceAll(
      /\b(?!c0000000-|6f1d1c1e-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
      '<id>',
    );
  }
  if (Array.isArray(value)) return value.map((item) => normalised(item, labels));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalised(item, labels)]),
    );
  }
  return value;
}

interface Counts {
  records: number;
  audited: number;
  skipped: number;
  failed: number;
}

describe('run-audit:rebuild over sealed single-reviewer records', () => {
  it('audits every final record once, and a second rebuild skips them all', async () => {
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

    const labelOf = new Map<string, string>();
    for (const r of RECORDS) {
      const { recordId } = await writeFixtureRecord(records, {
        crId: r.crId,
        customerId: CUSTOMER,
        attempts: r.attempts,
        ...(r.events !== undefined && { events: r.events }),
        ...(r.kind !== undefined && { kind: r.kind }),
        ...(r.crStatus !== undefined && { crStatus: r.crStatus }),
      });
      labelOf.set(recordId, r.label);
    }

    // scripts/run-audit-rebuild.ts, `rebuild()`: final records in seal order, 100 at a time.
    async function rebuild(): Promise<{ counts: Counts; audited: Map<string, Json> }> {
      const counts: Counts = { records: 0, audited: 0, skipped: 0, failed: 0 };
      const audited = new Map<string, Json>();
      let cursor: FinalRecordsCursor | null = { since: new Date(0) };
      while (cursor !== null) {
        const page = await analysis.finalRecordsSince(cursor, 100);
        for (const record of page.records) {
          counts.records += 1;
          try {
            const audit = await audits.auditRecord(record.recordId, SET, { rebuild: true });
            if (audit === null) counts.skipped += 1;
            else {
              counts.audited += 1;
              audited.set(record.recordId, audit as unknown as Json);
            }
          } catch {
            counts.failed += 1;
          }
        }
        cursor = page.next;
      }
      return { counts, audited };
    }

    const first = await rebuild();
    expect(first.counts).toEqual({ records: 3, audited: 3, skipped: 0, failed: 0 });

    for (const [recordId, audit] of first.audited) {
      const label = labelOf.get(recordId) ?? 'unknown';
      const labels = new Map([[recordId, `<${label} record>`]]);
      const findings = analyses.findings
        .filter((f) => f.recordId === recordId)
        .toSorted((a, b) => a.fingerprint.localeCompare(b.fingerprint));
      for (const a of (audit['attempts'] as Json[] | undefined) ?? []) {
        expect(Object.keys(a)).not.toContain('panel');
      }
      // Sealed when the fake store wrote it: the wall clock, not the record.
      expect(audit['sealedAt']).toBeInstanceOf(Date);
      const sealed = { ...audit, sealedAt: '<sealedAt>' };
      expect(normalised({ audit: sealed, findings }, labels)).toMatchSnapshot(label);
    }

    const second = await rebuild();
    expect(second.counts).toEqual({ records: 3, audited: 0, skipped: 3, failed: 0 });
  });
});
