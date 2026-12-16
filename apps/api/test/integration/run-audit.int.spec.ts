// A CR's run audit over HTTP, against the fakes (_plans/cr-retro/run-audit-service.md, 5.1): the
// audit with its checks, findings and cost; `pending` while the sealed record waits for it;
// `not_recorded` with no final record; a System reads its own customer's, after the CR is deleted
// too, and is refused another customer's. Under `audit@6` it carries how each reviewer attested and
// where a panel's consolidator confirmed a member's dispute (in-session-doer-validation 10.3, 11.0),
// what backed a doer's claims per document, the judge's run and which of the doer's checks caught
// each ready-check item (10.4, 11.0); under `audit@5`, none of them.

import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CheckRegistry } from '../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { InMemoryAnalysisStore } from '../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { RunAnalysisService } from '../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import {
  AUDIT_SETS,
  registerAuditChecks,
} from '../../src/run-insights/core/run-audit/check-sets.js';
import { InMemoryRunAuditStore } from '../../src/run-insights/core/run-audit/ports/__fakes__/InMemoryRunAuditStore.js';
import {
  RunAuditService,
  registerRunAuditService,
  resetRunAuditService,
} from '../../src/run-insights/core/run-audit/RunAuditService.js';
import { InMemoryRunRecordStore } from '../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import { gateView } from '../fixtures/run-records/doer-validation.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

// One attestation of solution_architect's chk.retry#1, and a review delivering it.
function attest(assessment: string, reason?: string): Record<string, unknown> {
  return {
    activityType: 'solution_architect',
    documentId: 'chk.retry',
    obligationId: 'chk.retry#1',
    assessment,
    ...(reason !== undefined && { reason }),
  };
}

function review(row: Record<string, unknown>): Record<string, unknown> {
  return {
    contractId: 'design_review@1',
    payload: { verdict: 'approve' },
    upstreamConformance: [row],
  };
}

function l3(
  id: string,
  stepKey: string,
  panel: Record<string, unknown>,
  row: Record<string, unknown>,
) {
  return {
    id,
    activityType: 'design_review_l3',
    extra: { inputData: { stepKey, panel }, outputData: review(row) },
  };
}

describe('a CR’s run audit', () => {
  let h: TestHarness;
  let records: InMemoryRunRecordStore;
  let service: RunAuditService;
  let crId: string;
  let customerId: string;

  const read = (who: Record<string, string> = PERSON, id = crId) =>
    request(h.app).get(`/api/change-requests/${id}/run-audit`).set(who);

  async function seal(): Promise<string> {
    const { recordId } = await writeFixtureRecord(records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [
        { id: 'a1', activityType: 'solution_architect' },
        { id: 'a2', activityType: 'developer', status: 'failed' },
      ],
    });
    return recordId;
  }

  // The design gate's L3 panel in cycle 1: m2 disputed solution_architect's chk.retry#1 and the
  // consolidator confirmed it; design_review_l1 confirmed #1 with no reason beside the panel.
  async function sealPanel(): Promise<string> {
    const gate = 'default-cr-9';
    const { recordId } = await writeFixtureRecord(records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: [
        {
          id: 'sa',
          activityType: 'solution_architect',
          startedAt: '2026-10-02T00:00:00.000Z',
          extra: {
            inputData: { stepKey: `${gate}--solution_architect/cycle-1` },
            outputData: { documentConformance: [] },
          },
        },
        {
          id: 'l1',
          activityType: 'design_review_l1',
          startedAt: '2026-10-02T00:01:00.000Z',
          extra: {
            inputData: { stepKey: `${gate}--design_review_l1/cycle-1` },
            outputData: review(attest('confirmed')),
          },
        },
        {
          ...l3(
            'm1',
            `${gate}--design_review_l3~m1/cycle-1`,
            { role: 'member', key: 'm1' },
            attest('confirmed', 'the cap is in retry.ts:12'),
          ),
          startedAt: '2026-10-02T00:01:00.000Z',
        },
        {
          ...l3(
            'm2',
            `${gate}--design_review_l3~m2/cycle-1`,
            { role: 'member', key: 'm2' },
            attest('disputed', 'no ceiling on the retry'),
          ),
          startedAt: '2026-10-02T00:01:00.000Z',
        },
        {
          ...l3(
            'c',
            `${gate}--design_review_l3/cycle-1`,
            {
              role: 'consolidator',
              keys: ['m1', 'm2'],
              memberRecordIds: ['m1', 'm2'],
              assignmentId: 'assignment-l3',
              level: 'L3',
            },
            attest('confirmed', 'the queue bounds it'),
          ),
          startedAt: '2026-10-02T00:02:00.000Z',
        },
      ],
    });
    return recordId;
  }

  // The design gate whose doer ran its in-session checks (`fixtures/run-records/doer-validation.ts`):
  // a gate refusal naming chk.retry#1, a ready turn, two judge rounds, design_review_l1 after it.
  async function sealDoer(): Promise<string> {
    const { recordId } = await writeFixtureRecord(records, {
      crId,
      customerId,
      repositoryId: TEST_IDS.repositoryId,
      attempts: gateView().attempts.map((attempt) => ({
        id: attempt.activityRecordId,
        activityType: attempt.activityType,
        ...(attempt.startedAt !== null && { startedAt: attempt.startedAt }),
        extra: {
          completedAt: attempt.completedAt,
          outputData: attempt.outputData,
          submitRejections: attempt.submitRejections,
          inputData: { stepKey: attempt.stepKey },
        },
      })),
    });
    return recordId;
  }

  beforeEach(async () => {
    h = buildTestApp();
    customerId = first(h.store.customers.values()).id;
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops@example.com',
    });
    await h.systems.add({
      name: 'Elsewhere',
      auth0ClientId: 'else-client',
      customerId: OTHER_CUSTOMER,
      createdBy: 'ops@example.com',
    });
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    crId = cr.id;
    records = new InMemoryRunRecordStore();
    const analyses = new InMemoryAnalysisStore();
    const logger = pino({ level: 'silent' });
    const analysis = new RunAnalysisService({
      reader: records,
      catalog: records,
      snapshots: { snapshot: () => Promise.resolve(null) },
      analyses,
      findings: analyses,
      checks: registerAuditChecks(new CheckRegistry()),
      logger,
    });
    service = new RunAuditService({ checks: analysis, store: new InMemoryRunAuditStore(), logger });
    registerRunAuditService(service);
  });

  afterEach(() => {
    resetRunAuditService();
    resetAllPorts();
  });

  it('is not recorded while the CR has no final record', async () => {
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ state: 'not_recorded' });
  });

  it('is pending once the record is sealed, until its audit is written', async () => {
    const recordId = await seal();
    const res = await read();
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      state: 'pending',
      recordId,
      sealedAt: expect.any(String),
      // The run the record is of (_plans/one-redo-always-available.md 1.8): the first.
      generation: 0,
    });
  });

  it('shows the audit: its checks, findings and what the run cost', async () => {
    const recordId = await seal();
    await service.auditRecord(recordId);
    const res = await read();
    expect(res.status).toBe(200);
    const audit = res.body.data.audit;
    expect(res.body.data.state).toBe('audited');
    expect(audit).toMatchObject({
      recordId,
      changeRequestId: crId,
      checkSet: 'audit@14',
      complete: true,
      errored: 0,
    });
    expect(audit.checks.map((c: { checkId: string }) => c.checkId)).toEqual(AUDIT_SETS['audit@14']);
    expect(audit.checks.find((c: { checkId: string }) => c.checkId === 'steps.failed@1')).toEqual({
      checkId: 'steps.failed@1',
      title: expect.any(String),
      severity: 'advisory',
      status: 'fail',
      error: null,
    });
    expect(audit.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: 'steps.failed@1',
          severity: 'advisory',
          step: 'developer',
        }),
      ]),
    );
    expect(audit.cost).toMatchObject({ attempts: 2, costUsd: 1, tokensIn: 200, tokensOut: 40 });
  });

  it('carries each reviewer’s attestation and the panel’s divergences under audit@6', async () => {
    await service.auditRecord(await sealPanel(), 'audit@6');
    const res = await read();
    expect(res.status).toBe(200);
    const audit = res.body.data.audit;
    expect(audit.checkSet).toBe('audit@6');
    expect(
      audit.attestations.map((r: { reviewer: string; role: string }) => `${r.reviewer} ${r.role}`),
    ).toEqual([
      'design_review_l1 reviewer',
      'design_review_l3~m1 panel_member',
      'design_review_l3~m2 panel_member',
      'design_review_l3 consolidator',
    ]);
    expect(audit.attestations[0]).toEqual({
      reviewer: 'design_review_l1',
      activityType: 'design_review_l1',
      role: 'reviewer',
      memberKey: null,
      panelRecordId: null,
      stepId: 'default-cr-9',
      cycle: 1,
      producer: 'solution_architect',
      superseded: false,
      person: false,
      attested: 1,
      confirmed: 1,
      confirmedNoReason: 1,
      disputed: 0,
      confirmRate: 1,
    });
    expect(audit.attestations[2]).toMatchObject({
      memberKey: 'm2',
      panelRecordId: 'c',
      confirmed: 0,
      disputed: 1,
      confirmRate: 0,
    });
    expect(audit.panelDivergences).toEqual([
      {
        reviewer: 'design_review_l3',
        panelRecordId: 'c',
        stepId: 'default-cr-9',
        cycle: 1,
        producer: 'solution_architect',
        obligationId: 'chk.retry#1',
        disputedBy: ['m2'],
        membersDisputing: 1,
        reason: 'the queue bounds it',
        memberReason: 'no ceiling on the retry',
        superseded: false,
      },
    ]);
  });

  it('carries no attestation rows for an audit under audit@5', async () => {
    await service.auditRecord(await sealPanel(), 'audit@5');
    const audit = (await read()).body.data.audit;
    expect(audit.checkSet).toBe('audit@5');
    expect(audit.checks.map((c: { checkId: string }) => c.checkId)).not.toContain(
      'attestation.quality@1',
    );
    expect(audit.attestations).toEqual([]);
    expect(audit.panelDivergences).toEqual([]);
  });

  it('carries the doer’s claims per document, the judge’s run and the ready-check catches under audit@6', async () => {
    await service.auditRecord(await sealDoer(), 'audit@6');
    const audit = (await read()).body.data.audit;
    expect(audit.checkSet).toBe('audit@6');
    expect(audit.doerClaims).toEqual([
      {
        producer: 'solution_architect',
        documentId: 'chk.retry',
        claims: 5,
        codeChecked: 1,
        judged: 4,
        reviewerAttested: 1,
        claimOnly: 1,
        judgeCalledOut: 4,
        judgeFixed: 1,
        judgeAnswered: 1,
        judgeNotRejudged: 1,
        judgeUnresolved: 1,
      },
      expect.objectContaining({ documentId: 'doc.x', claims: 1, claimOnly: 1, judged: 0 }),
      expect.objectContaining({
        documentId: 'std.api',
        claims: 3,
        judged: 1,
        reviewerAttested: 2,
        claimOnly: 0,
        judgeCalledOut: 0,
      }),
    ]);
    expect(audit.judgeRuns).toEqual([
      {
        producer: 'solution_architect',
        attemptId: 'sa-1#1',
        final: true,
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
      },
    ]);
    expect(
      audit.readyChecks.map((r: { ref: string; caughtBy: string }) => `${r.ref} ${r.caughtBy}`),
    ).toEqual([
      'chk.retry#1 gate',
      'chk.retry#2 judge',
      'chk.retry#3 ready_check',
      'chk.retry#4 judge',
      'chk.retry#5 judge',
      'std.api#1 none',
      'T1 ready_check',
      'weakest-1 none',
    ]);
    expect(audit.readyChecks[0]).toEqual({
      activityType: 'solution_architect',
      role: 'doer',
      attemptId: 'sa-1#1',
      ref: 'chk.retry#1',
      kind: 'obligation',
      outcome: 'confirmed',
      caughtByGate: true,
      caughtByReadyCheck: false,
      caughtByJudge: false,
      judgeDropped: false,
      caughtBy: 'gate',
      disputedLater: false,
      disputedBy: null,
    });
    // The judge's calls left standing are the check's findings, on the producer's step.
    expect(
      audit.findings
        .filter((f: { checkId: string }) => f.checkId === 'doer.claims@1')
        .map((f: { key: string }) => f.key),
    ).toEqual(['chk.retry#4', 'std.api#1']);
  });

  it('carries none of the doer’s claims or catches for an audit under audit@5', async () => {
    await service.auditRecord(await sealDoer(), 'audit@5');
    const audit = (await read()).body.data.audit;
    expect(audit.checkSet).toBe('audit@5');
    expect(audit.doerClaims).toEqual([]);
    expect(audit.judgeRuns).toEqual([]);
    expect(audit.readyChecks).toEqual([]);
  });

  it('a System reads its own customer’s, even after the CR is deleted', async () => {
    await service.auditRecord(await seal());
    const system = { 'x-test-user': 'pm-client@clients' };
    expect((await read(system)).body.data.state).toBe('audited');
    h.store.changeRequests.delete(crId);
    const after = await read(system);
    expect(after.status).toBe(200);
    expect(after.body.data.state).toBe('audited');
  });

  it('refuses another customer’s System, whatever state the audit is in', async () => {
    const elsewhere = { 'x-test-user': 'else-client@clients' };
    expect((await read(elsewhere)).status).toBe(403);
    const recordId = await seal();
    expect((await read(elsewhere)).body.error.code).toBe('OUTSIDE_CUSTOMER');
    await service.auditRecord(recordId);
    const res = await read(elsewhere);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('OUTSIDE_CUSTOMER');
  });

  it('refuses a System on a CR that does not exist, and a malformed id', async () => {
    const system = { 'x-test-user': 'pm-client@clients' };
    expect((await read(system, '00000000-0000-4000-8000-000000000999')).status).toBe(403);
    expect((await read(PERSON, 'not-a-uuid')).status).toBe(400);
  });
});
