// The document ledger's two folds (_plans/review-panels.md, 5.3 and 3.6): `audit@1` is frozen as
// it was before panels — a set never changes (`check-sets.ts`) — so a panel member's record is
// any run there: a claimant, a reviewer, and a producer an attestation can land on. `audit@2`
// (current) folds only the runs that are not a member's, so an attestation never lands on a
// member; the panel's output is its consolidator's.
//
// "As before panels" is shown two ways: `audit@1` over a record with member runs gives exactly
// what it gives over the same record with every `panel` key taken out (the code before panels
// never read that key), and the attestation that tells the folds apart — one naming the panel's
// type, decided after the members started and before the consolidator did — lands on a member
// under `audit@1` and nowhere under `audit@2`.
//
// Records are written as the Run Recorder seals them (test/_helpers/run-records.ts) and audited
// the way `pnpm run-audit:rebuild` does. The no-panel baseline is
// review-panels-run-audit-baseline.spec.ts; `audit@2` over panels, review-panels-run-audit-audit2.

import pino from 'pino';
import { describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import type { Finding } from '../../../src/run-insights/core/run-analysis/domain/finding.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { registerAuditChecks } from '../../../src/run-insights/core/run-audit/check-sets.js';
import {
  documentLedger,
  type LedgerRuns,
} from '../../../src/run-insights/core/run-audit/checks/document-ledger.js';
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
  viewOf,
} from '../../fixtures/run-records/views.js';

type Json = Record<string, unknown>;
type Attempt = ReturnType<typeof attemptOf>;

const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const CR = 'c0000000-0000-4000-8000-000000000010';
const CLOCK = Date.parse('2026-10-05T12:00:00.000Z');
const logger = pino({ level: 'silent' });
const now = (): Date => new Date(CLOCK);

const PANEL_TYPE = 'code_review_l2';
const CODE = 'phase-1--default-phase-2';
const DELIVERED = deliveryOf([
  ['rule.a', 'blocking'],
  ['std.b', 'advisory'],
]);

const MEMBER = (key: string): Json => ({ panel: { role: 'member', key } });
const CONSOLIDATOR = (memberRecordIds: string[]): Json => ({
  panel: {
    role: 'consolidator',
    keys: memberRecordIds.map((_, i) => `m${String(i + 1)}`),
    memberRecordIds,
    assignmentId: 'assignment-1',
    level: 'L2',
  },
});

// Every `panel` key taken out of an `inputData`: the record as the code before panels saw it.
function withoutPanel(inputData: Attempt['inputData']): Attempt['inputData'] {
  if (inputData === null) return null;
  return Object.fromEntries(Object.entries(inputData).filter(([key]) => key !== 'panel'));
}

function attestedRecords(attempts: Attempt[], folds: LedgerRuns): string[] {
  return documentLedger(viewOf({ attempts }), folds)
    .entries.filter((e) => e.attestation !== null)
    .map((e) => `${e.producer.activityRecordId} ${e.documentId}`);
}

// The producers whose claim a review said was not delivered to it.
function notDeliveredRecords(attempts: Attempt[], folds: LedgerRuns): string[] {
  return documentLedger(viewOf({ attempts }), folds)
    .entries.filter((e) => e.notDeliveredTo !== null)
    .map((e) => `${e.producer.activityRecordId} ${e.documentId}`);
}

// What a ledger folded, by ids: each entry's producer, document, claim, attestation and the
// review it missed; the reviewers. No `folds`: the default, as the `@1` checks call it.
function ledgerOf(attempts: Attempt[], folds?: LedgerRuns) {
  const view = viewOf({ attempts });
  const { entries, reviewers } =
    folds === undefined ? documentLedger(view) : documentLedger(view, folds);
  return {
    entries: entries.map((e) => ({
      producer: e.producer.activityRecordId,
      documentId: e.documentId,
      severity: e.severity,
      claim: e.claim,
      attestation:
        e.attestation === null
          ? null
          : { ...e.attestation, by: e.attestation.by.key, at: e.attestation.at },
      notDeliveredTo: e.notDeliveredTo?.reviewer.key ?? null,
    })),
    reviewers: reviewers.map((run) => run.activityRecordId),
  };
}

describe('the document ledger: audit@1 folds a member as any run, audit@2 leaves it out', () => {
  // A code_review_l2 panel's records, each claiming rule.a, and a review that names the panel's
  // type: on rule.a it attests, and on std.b it says the claim was not delivered to it.
  function claimant(activityRecordId: string, start: number, inputData: Json): Attempt {
    return attemptOf(
      {
        activityType: PANEL_TYPE,
        activityRecordId,
        inputData,
        documentsDelivered: DELIVERED,
        outputData: { documentConformance: [claimOf('rule.a')] },
      },
      start,
      5,
    );
  }
  const attester = attemptOf(
    {
      activityType: 'integration_review',
      documentsDelivered: deliveryOf([['rule.a', 'blocking']], {
        claimsNotDelivered: [{ activityType: PANEL_TYPE, documentId: 'std.b' }],
      }),
      outputData: {
        documentConformance: [],
        upstreamConformance: [attestationOf(PANEL_TYPE, 'rule.a', 'disputed', 'no such file')],
      },
    },
    20,
    5,
  );
  const consolidator = claimant('consolidator-rec', 0, CONSOLIDATOR(['member-rec']));
  // Started after the consolidator and before the attestation: the latest of its type by start.
  const member = claimant('member-rec', 5, MEMBER('m1'));
  const single = claimant('single-rec', 0, { stepKey: `${PANEL_TYPE}/cycle-1` });

  it('audit@1 (every_run): the attestation lands on the latest record by start, a member too', () => {
    expect(attestedRecords([consolidator, member, attester], 'every_run')).toEqual([
      'member-rec rule.a',
    ]);
    expect(attestedRecords([single, member, attester], 'every_run')).toEqual(['member-rec rule.a']);
    expect(attestedRecords([member, attester], 'every_run')).toEqual(['member-rec rule.a']);
    // The default is audit@1's fold, as `documents.*@1` and `run.document_ledger@1` call it.
    expect(ledgerOf([consolidator, member, attester])).toEqual(
      ledgerOf([consolidator, member, attester], 'every_run'),
    );
  });

  it('audit@2 (no_members): never on a member — the consolidator, a single agent, or nowhere', () => {
    expect(attestedRecords([consolidator, member, attester], 'no_members')).toEqual([
      'consolidator-rec rule.a',
    ]);
    expect(attestedRecords([single, member, attester], 'no_members')).toEqual([
      'single-rec rule.a',
    ]);
    expect(attestedRecords([member, attester], 'no_members')).toEqual([]);
  });

  it('a claim not delivered to a review follows the same fold', () => {
    const attempts = [consolidator, member, attester];
    expect(notDeliveredRecords(attempts, 'every_run')).toEqual(['member-rec std.b']);
    expect(notDeliveredRecords(attempts, 'no_members')).toEqual(['consolidator-rec std.b']);
  });

  it('audit@1 folds a record with member runs exactly as it folds the record with no panel key', () => {
    const attempts = [consolidator, member, attester];
    const stripped = attempts.map((a) => ({ ...a, inputData: withoutPanel(a.inputData) }));
    expect(stripped.map((a) => a.inputData)).not.toContainEqual(
      expect.objectContaining({ panel: expect.anything() }),
    );
    expect(ledgerOf(attempts, 'every_run')).toEqual(ledgerOf(stripped, 'every_run'));
    // …and audit@2 does not: it is the fold that tells a member apart.
    expect(ledgerOf(attempts, 'no_members')).not.toEqual(ledgerOf(stripped, 'no_members'));
  });
});

// ── the run audit, as `pnpm run-audit:rebuild` takes it ─────────────────────────────────────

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
  extra: Json,
  minutes: number,
  input: Json = {},
): FixtureAttempt {
  return {
    id,
    activityType,
    startedAt: at(start),
    extra: {
      completedAt: at(start + minutes),
      inputData: { stepKey, ...input },
      documentsDelivered: DELIVERED,
      trigger: { trigger: 'first', cycle: 1 },
      ...extra,
    },
  };
}

// A producer that filed its claims on the delivered documents.
const CLAIMS: Json = {
  outputData: {
    documentConformance: [claimOf('rule.a'), claimOf('std.b', 'not_checked', 'advisory')],
  },
};

// A reviewer's verdict, its own claim on the blocking document, and its attestations.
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

// A developer, then a code_review_l2 panel — m1 at :25 disputes the developer's two claims, m2 at
// :26 confirms the blocking one, the consolidator at :32 confirms it too — and an integration
// review at :27, deciding at :30, between the members' start and the consolidator's, that
// disputes code_review_l2's own claim on rule.a. `strip` takes every `panel` key out.
function panelRecord(strip: boolean): FixtureAttempt[] {
  const panel = (input: Json): Json => (strip ? {} : input);
  return [
    attempt('dev', 'developer', 'phase-1--default-phase-1--developer/cycle-1', 0, CLAIMS, 20),
    attempt(
      'm1',
      PANEL_TYPE,
      `${CODE}--${PANEL_TYPE}~m1/cycle-1`,
      25,
      review('rejected', [
        attesting('developer', 'disputed'),
        attesting('developer', 'disputed', 'std.b'),
      ]),
      5,
      panel(MEMBER('m1')),
    ),
    attempt(
      'm2',
      PANEL_TYPE,
      `${CODE}--${PANEL_TYPE}~m2/cycle-1`,
      26,
      review('approved', [attesting('developer', 'confirmed')]),
      5,
      panel(MEMBER('m2')),
    ),
    attempt(
      'ir',
      'integration_review',
      'default-cr-9--integration_review/cycle-1',
      27,
      review('rejected', [attesting(PANEL_TYPE, 'disputed')]),
      3,
    ),
    attempt(
      'cons',
      PANEL_TYPE,
      `${CODE}--${PANEL_TYPE}/cycle-1`,
      32,
      review('approved', [attesting('developer', 'confirmed')]),
      5,
      panel(CONSOLIDATOR(['m1', 'm2'])),
    ),
  ];
}

interface Audited {
  audit: RunAudit;
  findings: Finding[];
}

async function audited(attempts: FixtureAttempt[], set: string): Promise<Audited> {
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
    crId: CR,
    customerId: CUSTOMER,
    attempts,
  });
  const audit = await audits.auditRecord(recordId, set, { rebuild: true });
  if (audit === null) throw new Error(`${recordId} was already audited under ${set}`);
  const findings = analyses.findings.filter((f) => f.analysisId === audit.analysisId);
  return { audit, findings };
}

// An audit and its findings with the ids the fakes mint taken out (the fixture's own ids — the
// CR, the customer, the attempts — are kept) and the findings in a fixed order.
function comparable({ audit, findings }: Audited): unknown {
  const text = JSON.stringify({
    audit: { ...audit, auditedAt: '<auditedAt>', sealedAt: '<sealedAt>' },
    findings: findings.toSorted(
      (a, b) => a.fingerprint.localeCompare(b.fingerprint) || a.title.localeCompare(b.title),
    ),
  });
  return JSON.parse(
    text.replaceAll(
      /\b(?!c0000000-|6f1d1c1e-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
      '<id>',
    ),
  ) as unknown;
}

function keysOf(findings: readonly Finding[], checkId: string): string[] {
  return findings
    .filter((f) => f.checkOrKind === checkId)
    .map((f) => `${f.step ?? ''}/${f.key ?? ''}`)
    .toSorted((a, b) => a.localeCompare(b));
}

function rowsOf(audit: RunAudit, attemptId: string): (string | null)[][] {
  return audit.ledger
    .filter((row) => row.attemptId === attemptId)
    .map((row) => [row.documentId, row.attestation, row.attestedByAttemptId]);
}

describe('the run audit over a record with member runs', () => {
  it('audit@1 gives what it gives with every panel key taken out: members are any run, as before panels', async () => {
    const withPanels = await audited(panelRecord(false), 'audit@1');
    const stripped = await audited(panelRecord(true), 'audit@1');
    expect(comparable(withPanels)).toEqual(comparable(stripped));
    // It compares something: the members' attestations and claims are in it.
    expect(keysOf(withPanels.findings, 'documents.disputed@1')).toEqual([
      `${PANEL_TYPE}/rule.a`,
      'developer/std.b',
    ]);
  });

  it('audit@1 lands the attestation naming the panel type on a member; audit@2 never does', async () => {
    const v1 = await audited(panelRecord(false), 'audit@1');
    const v2 = await audited(panelRecord(false), 'audit@2');

    // audit@1: the integration review decided at :30, after m2 started (:26) and before the
    // consolidator did (:32) — its dispute lands on m2, the latest code_review_l2 record by start.
    expect(rowsOf(v1.audit, 'm2#1')).toEqual([
      ['rule.a', 'disputed', 'ir#1'],
      ['std.b', null, null],
    ]);
    expect(keysOf(v1.findings, 'documents.disputed@1')).toEqual([
      `${PANEL_TYPE}/rule.a`,
      'developer/std.b',
    ]);
    // m1's blocking claim went unattested though m2 and the consolidator decided after it; m2's
    // was attested (disputed); the integration review's own went unattested.
    expect(keysOf(v1.findings, 'documents.unattested@1')).toEqual([
      `${PANEL_TYPE}/rule.a`,
      'integration_review/rule.a',
    ]);

    // audit@2: no code_review_l2 record that is not a member's had started by :30, so the dispute
    // lands nowhere; m1's dispute of std.b is not the panel's either.
    expect(rowsOf(v2.audit, 'm2#1')).toEqual([
      ['rule.a', null, null],
      ['std.b', null, null],
    ]);
    expect(rowsOf(v2.audit, 'dev#1')).toEqual([
      ['rule.a', 'confirmed', 'cons#1'],
      ['std.b', null, null],
    ]);
    expect(keysOf(v2.findings, 'documents.disputed@2')).toEqual([]);
    expect(keysOf(v2.findings, 'documents.unattested@2')).toEqual(['integration_review/rule.a']);
  });
});
