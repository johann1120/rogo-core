// Deciding on a retrospective's findings over HTTP, against the fakes
// (_plans/cr-retro/run-retrospective-service.md, Phase 6): an accept files one Tech debt item in
// the CR's customer and links it, however many accepts arrive at once; a recurring finding links
// the item already accepted; a filing that fails is shown and filed only when a person asks;
// "not now" carries to a later finding and refuses a bot's proposal, in its scope only; a
// `rogo_*` finding off production offers the draft, not Accept; a System cannot decide. A person
// says a finding was fixed and where, once, after an accept too; a run that started after the fix
// raises it again (_plans/retro-findings-tool.md, Phase 2).

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FindingTarget } from '../../src/run-insights/core/run-analysis/domain/finding.js';
import { COST } from '../../src/run-insights/core/run-retrospectives/types/cost.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { writeFixtureRecord } from '../_helpers/run-records.js';
import {
  type RetrospectivesRig,
  type RigOptions,
  resetRetrospectivesRig,
  retrospectivesRig,
} from '../_helpers/run-retrospectives.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const SYSTEM = { 'x-test-user': 'pm-client@clients' };
const OTHER_SYSTEM = { 'x-test-user': 'pm-other@clients' };
const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';
const FP_TARGET = 'a'.repeat(64);
const FP_ROGO = 'b'.repeat(64);

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('deciding on findings', () => {
  let h: TestHarness;
  let rig: RetrospectivesRig;
  let customerId: string;
  let clientId: string;

  // A finished retrospective of a new CR, with the given findings, written straight into the
  // stores (no model ran).
  async function finished(
    findings: { fingerprint: string; target?: FindingTarget }[],
    customer = customerId,
    recordId: string = randomUUID(),
  ) {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
      'tester',
    );
    const retrospective = await rig.store.create({
      id: randomUUID(),
      changeRequestId: cr.id,
      customerId: customer,
      repositoryId: TEST_IDS.repositoryId,
      recordId,
      typeId: COST,
      trigger: 'manual',
      requestedBy: { kind: 'person', id: 'ada@example.com' },
      note: null,
      onSnapshot: false,
    });
    if (retrospective === null) throw new Error('created');
    const analysisId = randomUUID();
    await rig.analyses.create({
      id: analysisId,
      asker: { kind: 'service', name: 'run-retrospectives', customerId: customer },
      customerId: customer,
      changeRequestId: cr.id,
      conversationId: null,
      scopeRequest: { recordIds: [retrospective.recordId] },
      recordIds: [retrospective.recordId],
      analyst: 'model',
      checks: null,
      kind: COST,
      question: 'q',
      state: 'running',
    });
    const rows = findings.map((f) => ({ ...f, id: randomUUID() }));
    const ids = rows.map((f) => f.id);
    await rig.analyses.add(
      rows.map((f) => ({
        id: f.id,
        analysisId,
        recordId: retrospective.recordId,
        source: 'model' as const,
        checkOrKind: COST,
        step: 'developer',
        category: 'failed_attempt',
        target: f.target ?? 'target_documents',
        key: 'max-turns',
        severity: 'major' as const,
        title: 'The developer ran out of turns',
        suggestion: 'Raise the cap for this step',
        fingerprint: f.fingerprint,
        evidence: [{ attempt: 'a1#1' }],
      })),
    );
    await rig.analyses.end(analysisId, {
      state: 'answered',
      answerText: 'Most of the cost was one failed attempt.',
      answer: null,
      evidence: [],
    });
    await rig.store.link(retrospective.id, { checksAnalysisId: null, analysisId });
    return { crId: cr.id, retrospectiveId: retrospective.id, findingIds: ids };
  }

  const decide = (findingId: string, decision: 'accepted' | 'not_now', who = PERSON) =>
    request(h.app)
      .post(`/api/run-findings/${findingId}/decision`)
      .set(who)
      .send({ decision, note: decision === 'not_now' ? 'not this quarter' : undefined });

  const propose = (findingId: string, who = SYSTEM, customer = customerId) =>
    request(h.app)
      .post(`/api/run-findings/${findingId}/proposals`)
      .set(who)
      .send({
        customerId: customer,
        rationale: 'Seen in three runs.',
        draft: { title: 'Raise the developer’s turn cap', cost: 'One failed attempt per CR' },
      });

  async function pageOf(crId: string) {
    const res = await request(h.app)
      .get(`/api/change-requests/${crId}/run-retrospectives`)
      .set(PERSON);
    return res.body.data as {
      retrospectives: {
        findings: {
          id: string;
          decision: string | null;
          filing: string | null;
          workItemId: string | null;
          canAccept: boolean;
          scopeDecision: string | null;
          seenInCrs: number;
          proposals: unknown[];
        }[];
      }[];
    };
  }

  function setUp(options: RigOptions = {}): void {
    rig = retrospectivesRig(options);
  }

  beforeEach(async () => {
    h = buildTestApp();
    const customer = first(h.store.customers.values());
    customerId = customer.id;
    clientId = customer.clientId;
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops',
    });
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-other',
      customerId: OTHER_CUSTOMER,
      createdBy: 'ops',
    });
    setUp();
  });

  afterEach(() => {
    resetRetrospectivesRig();
    resetAllPorts();
  });

  it('an accept files one Tech debt item in the CR’s customer, with its client and cost, and links it', async () => {
    const { crId, findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const [findingId = ''] = findingIds;
    expect((await propose(findingId)).status).toBe(201);
    const res = await decide(findingId, 'accepted');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ decision: 'accepted', filed: true, filingError: null });
    const items = [...h.workItems.items.values()];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: res.body.data.workItemId,
      kind: 'tech_debt',
      customerId,
      clientId,
      // The bot's draft.
      title: 'Raise the developer’s turn cap',
      cost: 'One failed attempt per CR',
      proposedFix: 'Raise the cap for this step',
      createdBy: { kind: 'person', sub: 'ada@example.com' },
    });
    expect(items[0]).toMatchObject({ foundIn: expect.stringMatching(/^CR-\d+ · Cost$/) });
    const [finding] = (await pageOf(crId)).retrospectives[0]?.findings ?? [];
    expect(finding).toMatchObject({
      decision: 'accepted',
      filing: 'filed',
      workItemId: res.body.data.workItemId,
      canAccept: true,
    });
    expect(rig.published.filter((e) => e.type === 'cr.finding.decided').map((e) => e.data)).toEqual(
      [
        expect.objectContaining({
          findingId,
          decision: 'accepted',
          workItemId: res.body.data.workItemId,
        }),
      ],
    );
    // An accept is final.
    expect((await decide(findingId, 'not_now')).body.error.code).toBe('ALREADY_ACCEPTED');
  });

  it('two accepts at once file one item', async () => {
    const { findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const [findingId = ''] = findingIds;
    const results = await Promise.all([
      decide(findingId, 'accepted'),
      decide(findingId, 'accepted'),
    ]);
    expect(results.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([201, 409]);
    expect(h.workItems.items.size).toBe(1);
  });

  it('an accept on a fingerprint already accepted links that item and files nothing', async () => {
    const one = await finished([{ fingerprint: FP_TARGET }]);
    const accepted = await decide(one.findingIds[0] ?? '', 'accepted');
    const two = await finished([{ fingerprint: FP_TARGET }]);
    const [later] = (await pageOf(two.crId)).retrospectives[0]?.findings ?? [];
    expect(later).toMatchObject({ seenInCrs: 2, scopeDecision: 'accepted' });
    const linked = await decide(two.findingIds[0] ?? '', 'accepted');
    expect(linked.body.data).toMatchObject({
      filed: false,
      workItemId: accepted.body.data.workItemId,
    });
    expect(h.workItems.items.size).toBe(1);
    expect((await pageOf(two.crId)).retrospectives[0]?.findings[0]?.filing).toBe('linked');
  });

  it('a filing that fails is shown, and filed only when a person asks', async () => {
    resetRetrospectivesRig();
    let fail = true;
    setUp({
      workItems: {
        create: (input, actor, opId) =>
          fail
            ? Promise.reject(new Error('the work item store is down'))
            : import('../../src/work-tracking/core/ports/WorkItemCreator.port.js').then((m) =>
                m.getWorkItemCreator().create(input, actor, opId, EVERYONE),
              ),
      },
    });
    const { crId, findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const [findingId = ''] = findingIds;
    const res = await decide(findingId, 'accepted');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      decision: 'accepted',
      workItemId: null,
      filingError: 'the work item store is down',
    });
    // The failure is kept on the accept: the page says it, not "filing"
    // (failures-always-visible 2.6).
    expect((await pageOf(crId)).retrospectives[0]?.findings[0]).toMatchObject({
      filing: 'did_not_finish',
      filingError: 'the work item store is down',
    });
    // Nothing files it on its own.
    await rig.reconciler.tick();
    expect(h.workItems.items.size).toBe(0);

    fail = false;
    const filed = await request(h.app)
      .post(`/api/run-findings/${findingId}/decision/file`)
      .set(PERSON);
    expect(filed.status).toBe(200);
    expect(filed.body.data).toMatchObject({ filed: true });
    expect(h.workItems.items.size).toBe(1);
    expect((await pageOf(crId)).retrospectives[0]?.findings[0]?.filing).toBe('filed');
  });

  it('"not now" carries to a later finding and refuses a bot, in its customer only; a person may reconsider', async () => {
    const one = await finished([{ fingerprint: FP_TARGET }]);
    expect((await decide(one.findingIds[0] ?? '', 'not_now')).status).toBe(201);
    const two = await finished([{ fingerprint: FP_TARGET }]);
    const [later] = (await pageOf(two.crId)).retrospectives[0]?.findings ?? [];
    expect(later).toMatchObject({ decision: null, scopeDecision: 'not_now', seenInCrs: 2 });
    const refused = await propose(two.findingIds[0] ?? '');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('DECIDED_NOT_NOW');

    // Another customer's same fingerprint is another history.
    const theirs = await finished([{ fingerprint: FP_TARGET }], OTHER_CUSTOMER);
    expect((await propose(theirs.findingIds[0] ?? '', OTHER_SYSTEM, OTHER_CUSTOMER)).status).toBe(
      201,
    );

    // A person reconsiders.
    const reconsidered = await decide(one.findingIds[0] ?? '', 'accepted');
    expect(reconsidered.status).toBe(201);
    expect(reconsidered.body.data.filed).toBe(true);
  });

  it('a rogo_* finding off production offers the draft, not Accept', async () => {
    const { crId, findingIds } = await finished([{ fingerprint: FP_ROGO, target: 'rogo_prompt' }]);
    const [finding] = (await pageOf(crId)).retrospectives[0]?.findings ?? [];
    expect(finding?.canAccept).toBe(false);
    const res = await decide(findingIds[0] ?? '', 'accepted');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_ROGO_REPOSITORY');
    expect(h.workItems.items.size).toBe(0);
    // "Not now" still may be said.
    expect((await decide(findingIds[0] ?? '', 'not_now')).status).toBe(201);
  });

  it('a rogo_* finding is filed in Rogo’s own repository’s customer where it is registered', async () => {
    resetRetrospectivesRig();
    setUp({ rogoRepository: { repositoryId: TEST_IDS.repositoryId, customerId } });
    const { findingIds } = await finished([{ fingerprint: FP_ROGO, target: 'rogo_prompt' }]);
    const res = await decide(findingIds[0] ?? '', 'accepted');
    expect(res.status).toBe(201);
    expect(first(h.workItems.items.values())).toMatchObject({ customerId, kind: 'tech_debt' });
  });

  it('a System cannot decide', async () => {
    const { findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const res = await decide(findingIds[0] ?? '', 'accepted', SYSTEM);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
  });
  // ── fixed (_plans/retro-findings-tool.md, Phase 2) ──

  const markFixed = (findingId: string, fixedIn?: string, who = PERSON) =>
    request(h.app)
      .post(`/api/run-findings/${findingId}/decision`)
      .set(who)
      .send({ decision: 'fixed', ...(fixedIn !== undefined && { fixedIn }) });

  // A record of a run whose one attempt started at `startedAt`, in the CR's customer.
  const runStartedAt = async (startedAt: Date) =>
    (
      await writeFixtureRecord(rig.records, {
        customerId,
        repositoryId: TEST_IDS.repositoryId,
        attempts: [
          { id: randomUUID(), activityType: 'developer', startedAt: startedAt.toISOString() },
        ],
      })
    ).recordId;

  it('fixed names where; it is allowed once, after an accept, and keeps the accept’s work item', async () => {
    const { crId, findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const [findingId = ''] = findingIds;
    const accepted = await decide(findingId, 'accepted');
    expect(accepted.status).toBe(201);

    // `fixedIn` is required with `fixed`, and refused with anything else.
    expect((await markFixed(findingId)).status).toBe(400);
    const notNowWithWhere = await request(h.app)
      .post(`/api/run-findings/${findingId}/decision`)
      .set(PERSON)
      .send({ decision: 'not_now', fixedIn: 'abc1234' });
    expect(notNowWithWhere.status).toBe(400);
    await expect(
      rig.decisions.decide(findingId, { sub: 'ada@example.com' }, 'fixed', undefined, '   '),
    ).rejects.toMatchObject({ code: 'FIXED_IN_REQUIRED' });

    const fixed = await markFixed(findingId, 'abc1234');
    expect(fixed.status).toBe(201);
    expect(fixed.body.data).toMatchObject({
      decision: 'fixed',
      fixedIn: 'abc1234',
      decidedBy: 'ada@example.com',
      workItemId: null,
    });
    expect(h.workItems.items.size).toBe(1);
    expect(
      rig.published
        .filter((e) => e.type === 'cr.finding.decided')
        .map((e) => (e.data as { decision: string }).decision),
    ).toEqual(['accepted', 'fixed']);

    const [finding] = (await pageOf(crId)).retrospectives[0]?.findings ?? [];
    expect(finding).toMatchObject({
      decision: 'fixed',
      accepted: true,
      fixedIn: 'abc1234',
      filing: 'filed',
      workItemId: accepted.body.data.workItemId,
      scopeDecision: 'fixed',
      scopeFixedIn: 'abc1234',
      raisedAfterFix: false,
    });

    // Once: a second `fixed` is refused, and so is anything else after the accept.
    const again = await markFixed(findingId, 'CR-23');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('DECIDED_FIXED');
    expect((await decide(findingId, 'not_now')).body.error.code).toBe('ALREADY_ACCEPTED');
    expect((await decide(findingId, 'accepted')).body.error.code).toBe('ALREADY_ACCEPTED');
  });

  it('fixed needs no accept, and two at once store one', async () => {
    const { findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const [findingId = ''] = findingIds;
    const results = await Promise.all([
      markFixed(findingId, 'CR-23'),
      markFixed(findingId, 'CR-24'),
    ]);
    expect(results.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([201, 409]);
    expect(await rig.store.decisionsOf(findingId)).toHaveLength(1);
    expect(h.workItems.items.size).toBe(0);
  });

  it('a System never tells fixed', async () => {
    const { findingIds } = await finished([{ fingerprint: FP_TARGET }]);
    const [findingId = ''] = findingIds;
    expect((await propose(findingId)).status).toBe(201);
    const told = await request(h.app)
      .post(`/api/run-findings/${findingId}/decisions`)
      .set(SYSTEM)
      .send({ customerId, decision: 'fixed', approvedBy: 'telegram:1', fixedIn: 'CR-23' });
    expect(told.status).toBe(400);
    await expect(
      rig.decisions.decideFor(
        { systemId: randomUUID(), name: 'Postmortems', customerId },
        findingId,
        {
          decision: 'fixed',
          approvedBy: 'telegram:1',
        },
      ),
    ).rejects.toMatchObject({ code: 'PERSON_ONLY' });
    const res = await markFixed(findingId, 'CR-23', SYSTEM);
    expect(res.status).toBe(403);
    expect(await rig.store.decisionsOf(findingId)).toEqual([]);
  });

  it('a run started after the fix raises it again; one started before it does not', async () => {
    const fixedRun = await finished(
      [{ fingerprint: FP_TARGET }],
      customerId,
      await runStartedAt(new Date('2026-10-01T00:00:00Z')),
    );
    expect((await markFixed(fixedRun.findingIds[0] ?? '', 'abc1234')).status).toBe(201);

    // The pre-fix build, looked back on after the fix was marked: not raised again.
    const before = await finished(
      [{ fingerprint: FP_TARGET }],
      customerId,
      await runStartedAt(new Date(Date.now() - 60_000)),
    );
    const [old] = (await pageOf(before.crId)).retrospectives[0]?.findings ?? [];
    expect(old).toMatchObject({
      scopeDecision: 'fixed',
      scopeFixedIn: 'abc1234',
      raisedAfterFix: false,
    });
    const refused = await propose(before.findingIds[0] ?? '');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('DECIDED_FIXED');

    // A run that started after the fix: the fix did not hold.
    const after = await finished(
      [{ fingerprint: FP_TARGET }],
      customerId,
      await runStartedAt(new Date(Date.now() + 60_000)),
    );
    const [again] = (await pageOf(after.crId)).retrospectives[0]?.findings ?? [];
    expect(again).toMatchObject({ scopeDecision: 'fixed', raisedAfterFix: true, decision: null });
    expect((await propose(after.findingIds[0] ?? '')).status).toBe(201);
  });
});
