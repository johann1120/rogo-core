// `audit@2` over panel runs (_plans/review-panels.md, 5.3), the sibling of the Phase 1.0 baseline
// (review-panels-run-audit-baseline.spec.ts, which pins `audit@1` and stays as it is).
//
// `audit@2` is `audit@1` with the document ledger's three checks at `@2` — a panel member's record
// claims nothing, attests nothing and is no reviewer there; its consolidator stands for the panel —
// and `panels.one_family@1`, the panels whose members and consolidator all ran on one family.
//
// Records are written as the Run Recorder seals them (test/_helpers/run-records.ts) and audited
// the way `pnpm run-audit:rebuild` does, under each set beside the other:
//
//   panel, one family     a developer's claims, then a code_review_l2 panel — m1, m2 and the
//                         consolidator, all on `anthropic`; m1 disputes two of the developer's
//                         claims, the consolidator confirms one and drops the other
//   panel, two families   the same panel with m2 on `openai`
//   no panel              the baseline's single-reviewer records: `audit@2` gives `audit@1`'s
//                         results, apart from the set's name and the one-family check, which has
//                         nothing to look at

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { Finding } from '../../../src/run-insights/core/run-analysis/domain/finding.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import { documentLedger } from '../../../src/run-insights/core/run-audit/checks/document-ledger.js';
import type { RunAudit } from '../../../src/run-insights/core/run-audit/domain.js';
import { InMemoryRunAuditStore } from '../../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import { RunAuditService } from '../../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { type FixtureAttempt, writeFixtureRecord } from '../../_helpers/run-records.js';
import {
  attemptOf,
  attestationOf,
  claimOf,
  deliveryOf,
  eventOf,
  viewOf,
} from '../../fixtures/run-records/views.js';

type Json = Record<string, unknown>;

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

// One attempt of a step, `minutes` long from `start`, in the step folder `stepKey`; `input` joins
// the record's `inputData`.
function attempt(
  id: string,
  activityType: string,
  stepKey: string,
  start: number,
  extra: Json = {},
  minutes = 5,
  input: Json = {},
): FixtureAttempt {
  return {
    id,
    activityType,
    startedAt: at(start),
    ...(extra['status'] === 'failed' && { status: 'failed' }),
    extra: {
      completedAt: at(start + minutes),
      inputData: { stepKey, ...input },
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

// A reviewer's verdict, its own claim on the blocking document, and its attestations of the
// producer's claims.
function review(decision: 'approved' | 'rejected', attestations: Json[]): Json {
  return {
    outputData: {
      decision,
      payload: { verdict: decision === 'approved' ? 'approve' : 'revise' },
      documentConformance: [claimOf('rule.a')],
      upstreamConformance: attestations,
    },
  };
}

function attesting(producer: string, assessment: string, documentId = 'rule.a'): Json {
  return attestationOf(
    producer,
    documentId,
    assessment,
    assessment === 'confirmed' ? undefined : 'the locator names no test',
  );
}

// What the executor writes under `inputData.execution`: the family the run actually ran on.
function ranOn(family: string): Json {
  return { execution: { agentId: `agent-${family}`, mode: 'headless', family, link: 0 } };
}

const DESIGN = 'default-cr-3';
const PLAN = 'default-cr-6';
const CODE = 'phase-1--default-phase-2';
const PANEL_TYPE = 'code_review_l2';

// A developer, then a code_review_l2 panel: m1 disputes the developer's two claims, m2 confirms
// the blocking one, and the consolidator — after both — confirms the blocking one and drops m1's
// dispute of the advisory one. `families` is what m1, m2 and the consolidator ran on.
function panelRecord(prefix: string, families: [string, string, string]): FixtureAttempt[] {
  const [m1, m2, consolidator] = families;
  const ids = { m1: `${prefix}-m1`, m2: `${prefix}-m2`, cons: `${prefix}-cons` };
  return [
    attempt(`${prefix}-dev`, 'developer', 'phase-1--default-phase-1--developer/cycle-1', 0, CLAIMS),
    attempt(
      ids.m1,
      PANEL_TYPE,
      `${CODE}--${PANEL_TYPE}~m1/cycle-1`,
      25,
      review('rejected', [
        attesting('developer', 'disputed'),
        attesting('developer', 'disputed', 'std.b'),
      ]),
      5,
      { panel: { role: 'member', key: 'm1' }, ...ranOn(m1) },
    ),
    attempt(
      ids.m2,
      PANEL_TYPE,
      `${CODE}--${PANEL_TYPE}~m2/cycle-1`,
      25,
      review('approved', [attesting('developer', 'confirmed')]),
      6,
      { panel: { role: 'member', key: 'm2' }, ...ranOn(m2) },
    ),
    attempt(
      ids.cons,
      PANEL_TYPE,
      `${CODE}--${PANEL_TYPE}/cycle-1`,
      32,
      review('approved', [attesting('developer', 'confirmed')]),
      5,
      {
        panel: {
          role: 'consolidator',
          keys: ['m1', 'm2'],
          memberRecordIds: [ids.m1, ids.m2],
          assignmentId: 'assignment-1',
          level: 'L2',
        },
        ...ranOn(consolidator),
      },
    ),
  ];
}

// The baseline's single-reviewer records (no attempt carries a `panel` key), each review also
// filing its own claim on the blocking document.
const SINGLE: { label: string; crStatus?: string; attempts: FixtureAttempt[]; events?: Json[] }[] =
  [
    {
      label: 'design-and-plan',
      attempts: [
        attempt(
          'sa-1',
          'solution_architect',
          'default-cr-2--solution_architect/cycle-1',
          0,
          CLAIMS,
        ),
        attempt(
          'dr2-1',
          'design_review_l2',
          `${DESIGN}--design_review_l2/cycle-1`,
          10,
          review('rejected', [attesting('solution_architect', 'disputed')]),
          6,
        ),
        attempt(
          'drs-1',
          'design_review_security',
          `${DESIGN}--design_review_security/cycle-1`,
          10,
          review('approved', [attesting('solution_architect', 'confirmed')]),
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
          review('approved', [attesting('solution_architect', 'confirmed')]),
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
          review('approved', [attesting('release_planner', 'disputed')]),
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
      attempts: [
        attempt('dev-1', 'developer', 'phase-1--default-phase-1--developer/cycle-1', 0, CLAIMS, 20),
        attempt(
          'cr2-1',
          PANEL_TYPE,
          `${CODE}--${PANEL_TYPE}/cycle-1`,
          30,
          review('rejected', [attesting('developer', 'disputed')]),
        ),
        attempt('dev-2', 'developer', `${CODE}--developer/cycle-2`, 40, {
          ...CLAIMS,
          trigger: { trigger: 'send_back', cycle: 2 },
        }),
        attempt(
          'cr2-2',
          PANEL_TYPE,
          `${CODE}--${PANEL_TYPE}/cycle-2`,
          65,
          review('approved', [attesting('developer', 'confirmed')]),
        ),
        attempt(
          'crr-1',
          'cr_reviewer',
          'default-cr-8--cr_reviewer/cycle-1',
          80,
          review('approved', [attesting('developer', 'confirmed')]),
        ),
      ],
    },
    {
      label: 'cancelled',
      crStatus: 'cancelled',
      attempts: [
        attempt(
          'sa-c',
          'solution_architect',
          'default-cr-2--solution_architect/cycle-1',
          0,
          CLAIMS,
        ),
        attempt('dr1-c', 'design_review_l1', `${DESIGN}--design_review_l1/cycle-1`, 10, {
          status: 'failed',
          errorMessage: 'design_review_l1 ended before calling submit_design_review',
          outputData: null,
        }),
      ],
    },
  ];

interface Audited {
  audit: RunAudit;
  findings: Finding[];
}

function harness() {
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

  async function seal(
    attempts: FixtureAttempt[],
    over: { crStatus?: string; events?: Json[] } = {},
  ): Promise<string> {
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts,
      ...(over.events !== undefined && { events: over.events }),
      ...(over.crStatus !== undefined && { crStatus: over.crStatus }),
    });
    return recordId;
  }

  // As `pnpm run-audit:rebuild -- --set <set>` audits one record.
  async function auditOf(recordId: string, set: string): Promise<Audited> {
    const audit = await audits.auditRecord(recordId, set, { rebuild: true });
    if (audit === null) throw new Error(`${recordId} was already audited under ${set}`);
    const findings = analyses.findings.filter((f) => f.analysisId === audit.analysisId);
    return { audit, findings };
  }

  return { seal, auditOf };
}

const ONE_FAMILY = 'panels.one_family@1';

function checkOf(audit: RunAudit, checkId: string) {
  return audit.checks.find((check) => check.checkId === checkId);
}

function keysOf(findings: readonly Finding[], checkId: string): string[] {
  return findings
    .filter((f) => f.checkOrKind === checkId)
    .map((f) => `${f.step ?? ''}/${f.key ?? ''}`)
    .toSorted((a, b) => a.localeCompare(b));
}

// `documents.disputed@2` → `documents.disputed`.
function unversioned(checkId: string): string {
  const atSign = checkId.lastIndexOf('@');
  return atSign === -1 ? checkId : checkId.slice(0, atSign);
}

// What names the set an audit was taken under: its id, set, version and analysis; a finding's id
// and analysis.
const SET_NAMING = new Set(['id', 'checkSet', 'setVersion', 'analysisId']);

function without(row: object): Json {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !SET_NAMING.has(key)));
}

// An audit and its findings with what names the set taken out — and each check's and finding's
// version — and the one-family check left aside.
function setFree({ audit, findings }: Audited): Json {
  return {
    ...without(audit),
    checks: audit.checks
      .filter((check) => check.checkId !== ONE_FAMILY)
      .map((check) => ({ ...check, checkId: unversioned(check.checkId) })),
    findings: findings
      .toSorted(
        (a, b) => a.fingerprint.localeCompare(b.fingerprint) || a.title.localeCompare(b.title),
      )
      .map((finding) => ({ ...without(finding), checkOrKind: unversioned(finding.checkOrKind) })),
  };
}

// The developer's rows of the panel record's ledger: each document, its attestation and by whom.
function developerRows(audit: RunAudit): (string | null)[][] {
  return audit.ledger
    .filter((row) => row.attemptId === 'one-dev#1')
    .map((row) => [row.documentId, row.attestation, row.attestedByAttemptId]);
}

// The members' rows of the panel record's ledger.
function memberRows(audit: RunAudit) {
  return audit.ledger.filter((row) => row.attemptId === 'one-m1#1' || row.attemptId === 'one-m2#1');
}

describe('audit@2 over a panel', () => {
  it('leaves the members out of the ledger: they attest nothing and are no reviewers', () => {
    const member = (key: string, start: number) =>
      attemptOf(
        {
          activityType: PANEL_TYPE,
          activityRecordId: `${key}-rec`,
          inputData: { panel: { role: 'member', key } },
          outputData: { upstreamConformance: [attesting('developer', 'disputed')] },
        },
        start,
      );
    const consolidator = attemptOf(
      {
        activityType: PANEL_TYPE,
        activityRecordId: 'cons-rec',
        inputData: {
          panel: {
            role: 'consolidator',
            keys: ['m1', 'm2'],
            memberRecordIds: ['m1-rec', 'm2-rec'],
          },
        },
        outputData: { upstreamConformance: [attesting('developer', 'confirmed')] },
      },
      20,
    );
    const view = viewOf({
      attempts: [
        attemptOf({ activityType: 'developer', ...(CLAIMS as { outputData: Json }) }),
        member('m1', 10),
        member('m2', 10),
        consolidator,
      ],
    });
    const reviewersOf = (folds: 'every_run' | 'no_members') =>
      documentLedger(view, folds).reviewers.map((run) => run.activityRecordId);
    expect(reviewersOf('every_run')).toEqual(['m1-rec', 'm2-rec', 'cons-rec']);
    expect(reviewersOf('no_members')).toEqual(['cons-rec']);
    // audit@1's fold is the default, as `documents.*@1` and `run.document_ledger@1` call it.
    expect(documentLedger(view).reviewers).toEqual(documentLedger(view, 'every_run').reviewers);
  });

  it('counts only the consolidator, and flags a panel that ran on one family', async () => {
    const h = harness();
    const recordId = await h.seal(panelRecord('one', ['anthropic', 'anthropic', 'anthropic']));
    const v1 = await h.auditOf(recordId, 'audit@1');
    const v2 = await h.auditOf(recordId, 'audit@2');

    expect(v2.audit).toMatchObject({ checkSet: 'audit@2', setVersion: 2, complete: true });

    // audit@1 counts the members: m1's dispute of std.b stands (the consolidator dropped it), and
    // each member's own blocking claim went unattested by the consolidator that decided after it.
    expect(keysOf(v1.findings, 'documents.disputed@1')).toEqual(['developer/std.b']);
    expect(keysOf(v1.findings, 'documents.unattested@1')).toEqual([
      `${PANEL_TYPE}/rule.a`,
      `${PANEL_TYPE}/rule.a`,
    ]);
    // audit@2 does not: the consolidator's attestation is the panel's.
    expect(checkOf(v2.audit, 'documents.disputed@2')?.status).toBe('pass');
    expect(checkOf(v2.audit, 'documents.unattested@2')?.status).toBe('pass');
    expect(keysOf(v2.findings, 'documents.disputed@2')).toEqual([]);
    expect(keysOf(v2.findings, 'documents.unattested@2')).toEqual([]);

    // The ledger rows: the developer's claims as each set attests them; the members' attempts keep
    // their own rows (delivered, claimed), never attested.
    expect(developerRows(v1.audit)).toEqual([
      ['rule.a', 'confirmed', 'one-cons#1'],
      ['std.b', 'disputed', 'one-m1#1'],
    ]);
    expect(developerRows(v2.audit)).toEqual([
      ['rule.a', 'confirmed', 'one-cons#1'],
      ['std.b', null, null],
    ]);
    expect(memberRows(v2.audit).map((row) => `${row.attemptId} ${row.documentId}`)).toEqual([
      'one-m1#1 rule.a',
      'one-m1#1 std.b',
      'one-m2#1 rule.a',
      'one-m2#1 std.b',
    ]);
    expect(memberRows(v2.audit)).toEqual(memberRows(v1.audit));
    expect(memberRows(v2.audit).every((row) => row.attestation === null)).toBe(true);

    // The one-family check: advisory, its finding on the step with the keys and the family.
    expect(checkOf(v2.audit, ONE_FAMILY)).toMatchObject({
      status: 'fail',
      severity: 'advisory',
      metrics: { panels: 1, oneFamily: 1 },
    });
    const flagged = v2.findings.filter((f) => f.checkOrKind === ONE_FAMILY);
    expect(flagged).toEqual([
      expect.objectContaining({
        category: 'panel_one_family',
        severity: 'minor',
        target: 'rogo_harness',
        step: PANEL_TYPE,
        key: 'm1,m2:anthropic',
      }),
    ]);
    expect(flagged[0]?.title).toBe(
      `${PANEL_TYPE}'s panel (m1, m2 and its consolidator) all ran on one family: anthropic`,
    );
    expect(flagged[0]?.evidence.map((e) => e.attempt)).toEqual([
      'one-cons#1',
      'one-m1#1',
      'one-m2#1',
    ]);
    // Never blocking: the documents now pass, and only advisory checks fail.
    expect(v2.audit.blockingFailed).toBe(0);
    expect(v1.audit.blockingFailed).toBeGreaterThan(0);
  });

  it('leaves a panel that ran on two families alone', async () => {
    const h = harness();
    const recordId = await h.seal(panelRecord('two', ['anthropic', 'openai', 'anthropic']));
    const v2 = await h.auditOf(recordId, 'audit@2');

    expect(checkOf(v2.audit, ONE_FAMILY)).toMatchObject({
      status: 'pass',
      metrics: { panels: 1, oneFamily: 0 },
    });
    expect(v2.findings.filter((f) => f.checkOrKind === ONE_FAMILY)).toEqual([]);
    expect(checkOf(v2.audit, 'documents.disputed@2')?.status).toBe('pass');
    expect(checkOf(v2.audit, 'documents.unattested@2')?.status).toBe('pass');
  });
});

describe('audit@2 over records with no panel', () => {
  it.each(SINGLE)("gives audit@1's results on $label, apart from the set", async (record) => {
    const h = harness();
    const recordId = await h.seal(record.attempts, {
      ...(record.crStatus !== undefined && { crStatus: record.crStatus }),
      ...(record.events !== undefined && { events: record.events }),
    });
    const v1 = await h.auditOf(recordId, 'audit@1');
    const v2 = await h.auditOf(recordId, 'audit@2');

    expect([v1.audit.checkSet, v2.audit.checkSet]).toEqual(['audit@1', 'audit@2']);
    expect(v2.audit.checks.map((check) => check.checkId)).toContain('documents.unattested@2');
    expect(setFree(v2)).toEqual(setFree(v1));
    // The one-family check had nothing to look at.
    expect(checkOf(v2.audit, ONE_FAMILY)).toEqual({
      checkId: ONE_FAMILY,
      status: 'not_applicable',
      severity: 'advisory',
      error: null,
      metrics: { panels: 0, oneFamily: 0 },
    });
  });

  it('compares something: the single-reviewer records fail document checks under both sets', async () => {
    const h = harness();
    const [design] = SINGLE;
    if (design === undefined) throw new Error('the fixture has records');
    const recordId = await h.seal(design.attempts, { events: design.events ?? [] });
    const v1 = await h.auditOf(recordId, 'audit@1');
    const v2 = await h.auditOf(recordId, 'audit@2');
    // dr2-1's dispute of the first design stands (it decided after the security lens), and
    // pr2-2 disputed the plan.
    const DISPUTED = ['release_planner/rule.a', 'solution_architect/rule.a'];
    expect(keysOf(v1.findings, 'documents.disputed@1')).toEqual(DISPUTED);
    expect(keysOf(v2.findings, 'documents.disputed@2')).toEqual(DISPUTED);
    expect(v1.audit.ledger.length).toBeGreaterThan(0);
    expect(v2.audit.ledger).toEqual(v1.audit.ledger);
  });
});
