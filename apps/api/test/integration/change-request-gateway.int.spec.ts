import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// The CR workflow's published port as the api wires it — `CoreChangeRequestGateway`
// over the CR side's fakes (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4c). The port's contract, then what only the implementation shows:
// what a CR made from an intake result holds, the similarity entry, a
// malformed result refused before anything is written, and restating or
// cancelling a draft.

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InteractiveTicketRow } from '../../src/agent-execution/core/domain/interactive-ticket.js';
import { nullRequestIntakePayload } from '../../src/change-requests/core/activities/request-intake/null-payload.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { registerSimilarityIndex } from '../../src/platform/core/ports/SimilarityIndex.port.js';
import { LexicalSimilarityIndex } from '../../src/platform/infrastructure/data/similarity/LexicalSimilarityIndex.js';
import { AlreadyStartedError } from '../../src/shared/core/domain/errors.js';
import type { ChangeRequest } from '../../src/shared/core/domain/types.js';
import { installCrFixture, installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { describeChangeRequestGatewayContract } from '../port-contracts/ChangeRequestGateway.contract.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const OTHER_REPOSITORY = '00000000-0000-4000-8000-0000000000aa';

// A second repository in the harness's store, beside the seeded one.
function addOtherRepository(harness: TestHarness): void {
  const seeded = harness.store.repositories.get(TEST_IDS.repositoryId);
  if (seeded === undefined) throw new Error('the harness seeds a repository');
  harness.store.repositories.set(OTHER_REPOSITORY, {
    ...seeded,
    id: OTHER_REPOSITORY,
    name: 'other-repo',
  });
}

describeChangeRequestGatewayContract('CoreChangeRequestGateway over the CR fakes', () => {
  resetAllPorts();
  const harness = buildTestApp();
  addOtherRepository(harness);
  return Promise.resolve({
    gateway: harness.changeRequestGateway,
    repositoryId: TEST_IDS.repositoryId,
    repositoryName: harness.store.repositories.get(TEST_IDS.repositoryId)?.name ?? '',
    otherRepositoryId: OTHER_REPOSITORY,
    openTicket: (id) => {
      const cr = harness.store.changeRequests.get(id);
      if (cr === undefined) throw new Error('cr row missing');
      const ticket = pendingTicket(cr);
      harness.store.interactiveTickets.set(`t-${id}`, ticket);
      installStoredCrFixture(harness.store, id);
      installCrFixture(harness.store, {
        crId: id,
        status: 'blocked',
        definition: harness.store.crDefinitions.get(id),
        tickets: [ticket],
      });
      return Promise.resolve();
    },
    complete: async (id) => {
      await setCrFixtureStatus(harness.store, id, 'completed', 'contract');
      installStoredCrFixture(harness.store, id);
    },
    teardown: () => {
      resetAllPorts();
      return Promise.resolve();
    },
  });
});

// A person's pending ticket on the CR, as the human loop opens one.
function pendingTicket(cr: ChangeRequest): InteractiveTicketRow {
  return {
    id: `t-${cr.id}`,
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'design_review_l3',
    activityRecordId: 'rec-1',
    kind: 'user_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    repositoryId: cr.repositoryId,
    worktreePath: '/fake/wt',
    branch: 'feature/x',
    promptSeed: null,
    priorComments: [],
    stepKey: 'default-cr-3--design_review_l3/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: new Date(),
    resolvedAt: null,
    resolvedByUserId: null,
  };
}

describe('CoreChangeRequestGateway', () => {
  let harness: TestHarness;
  let similarity: LexicalSimilarityIndex;

  beforeEach(() => {
    harness = buildTestApp();
    addOtherRepository(harness);
    similarity = new LexicalSimilarityIndex();
    registerSimilarityIndex(similarity);
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('writes the draft, its intake record, its classification and its pins — and no branch', async () => {
    const result = nullRequestIntakePayload('minimal');
    const origin = { feature: 'cr-intake', id: randomUUID(), key: 'C1' };
    const created = await harness.changeRequestGateway.createWithIntake({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Record payments against invoices',
      requirements: 'Payments are recorded.',
      areaIds: ['payments'],
      intakeResult: result,
      origin,
      assignments: [{ activityType: 'design_triage', agentId: TEST_IDS.nullAgentId }],
      createdBy: 'tester',
    });

    const cr = harness.store.changeRequests.get(created.id);
    expect(cr).toMatchObject({
      status: 'draft',
      featureBranchName: null,
      worktreePath: null,
      requirements: 'Payments are recorded.',
      originKey: `cr-intake:${origin.id}:C1`,
      kind: result.request.kind,
      createdBy: 'tester',
    });
    expect(cr?.metadata).toEqual({
      // The projection of its functional area list (15-functional-domain-gates, 15.3).
      areas: [
        { area: 'unmapped', role: 'primary', reason: result.areas[0]?.reason, status: 'existing' },
      ],
      kind: result.request.kind,
      origin,
      requestedAreas: ['payments'],
    });
    // Revision 1 of the list, intake's: the CR is gated by it.
    expect(await harness.functionalAreaLists.history(created.id)).toMatchObject([
      {
        revision: 1,
        revisedBy: 'cr_intake',
        entries: [{ status: 'existing', functionalAreaId: 'unmapped', role: 'primary' }],
        changes: { added: ['unmapped'], dropped: [], changed: [] },
      },
    ]);
    expect((await harness.functionalAreaLists.current(created.id))?.gated).toBe(true);

    // The record every step after intake reads: by CR, type and status, with
    // the result under both keys the readers take.
    const records = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === created.id,
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ activityType: 'request_intake', status: 'success' });
    expect(records[0]?.outputData).toMatchObject({ payload: result, submitted: result });

    const pins = [...harness.store.activityAgents.values()].filter(
      (a) => a.changeRequestId === created.id,
    );
    expect(pins).toMatchObject([
      {
        activityType: 'design_triage',
        agentId: TEST_IDS.nullAgentId,
        scopeLevel: 'change_request',
      },
    ]);
    expect(harness.store.worktrees.size).toBe(0);
  });

  it("keeps the kind the requester stated over the analyst's reading", async () => {
    const result = nullRequestIntakePayload('minimal');
    const created = await harness.changeRequestGateway.createWithIntake({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Login fails after the upgrade',
      requirements: 'It used to work.',
      kind: 'bug',
      areaIds: [],
      intakeResult: result,
      origin: { feature: 'cr-intake', id: randomUUID(), key: 'C1' },
      createdBy: null,
    });

    expect(result.request.kind).not.toBe('bug');
    expect(harness.store.changeRequests.get(created.id)?.kind).toBe('bug');
  });

  it('records the commit the brief was written against, none when it is given none (stage 4, 7b)', async () => {
    const pinned = 'c'.repeat(40);
    const make = (briefSha?: string | null) =>
      harness.changeRequestGateway.createWithIntake({
        repositoryId: TEST_IDS.repositoryId,
        title: 'Record payments against invoices',
        requirements: 'Payments are recorded.',
        areaIds: [],
        intakeResult: nullRequestIntakePayload('minimal'),
        origin: { feature: 'cr-intake', id: randomUUID(), key: 'C1' },
        createdBy: null,
        ...(briefSha !== undefined && { briefSha }),
      });

    const withPin = await make(pinned);
    const withNull = await make(null);
    const without = await make();

    expect(harness.store.changeRequests.get(withPin.id)).toMatchObject({
      briefSha: pinned,
      baseSha: null,
    });
    expect(harness.store.changeRequests.get(withNull.id)?.briefSha).toBeNull();
    expect(harness.store.changeRequests.get(without.id)?.briefSha).toBeNull();
  });

  it('indexes the CR for similarity, and finds it through `similar` in its repositories only', async () => {
    const created = await harness.changeRequestGateway.createWithIntake({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Record card payments against invoices',
      requirements: 'Card payments.',
      areaIds: [],
      intakeResult: nullRequestIntakePayload('minimal'),
      origin: { feature: 'cr-intake', id: randomUUID(), key: 'C1' },
      createdBy: null,
    });

    const found = await harness.changeRequestGateway.similar(
      {
        repositoryIds: [TEST_IDS.repositoryId],
        text: 'card payments against invoices',
        limit: 5,
      },
      EVERYONE,
    );
    expect(found.map((s) => s.id)).toEqual([created.id]);
    expect(
      await harness.changeRequestGateway.similar(
        {
          repositoryIds: [OTHER_REPOSITORY],
          text: 'card payments against invoices',
          limit: 5,
        },
        EVERYONE,
      ),
    ).toEqual([]);
  });

  it('refuses a malformed intake result before it writes anything', async () => {
    await expect(
      harness.changeRequestGateway.createWithIntake({
        repositoryId: TEST_IDS.repositoryId,
        title: 'Broken',
        requirements: 'r',
        areaIds: [],
        intakeResult: { request: { restated: [] } } as never,
        origin: { feature: 'cr-intake', id: randomUUID(), key: 'C1' },
        createdBy: null,
      }),
    ).rejects.toThrow();
    expect(harness.store.changeRequests.size).toBe(0);
    expect(harness.store.activityRecords.size).toBe(0);
  });

  // Stage 4, 9b: a rework restates a draft in one write — the row, its intake record, its pins,
  // its brief commit — then re-indexes it; its origin stays the first intake's.
  it('restates every field of a draft, keeps its origin, and indexes it again', async () => {
    const origin = { feature: 'cr-intake', id: randomUUID(), key: 'C2' };
    const created = await harness.changeRequestGateway.createWithIntake({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Record card payments against invoices',
      requirements: 'Card payments.',
      areaIds: ['payments'],
      intakeResult: nullRequestIntakePayload('minimal'),
      origin,
      assignments: [{ activityType: 'design_triage', agentId: TEST_IDS.nullAgentId }],
      createdBy: 'tester',
      briefSha: 'a'.repeat(40),
    });
    const result = {
      ...nullRequestIntakePayload('full'),
      request: { restated: ['Refund a settled payment to its card.'], kind: 'feature' as const },
      areas: [
        {
          area: 'refunds',
          role: 'primary' as const,
          status: 'existing' as const,
          reason: 'Refunds are changed',
        },
      ],
    };
    expect((await similarity.query('invoices', 5)).map((m) => m.changeRequestId)).toEqual([
      created.id,
    ]);

    await harness.changeRequestGateway.restateDraft(created.id, {
      title: 'Refund settled payments',
      requirements: 'A settled payment is refunded to its card.',
      kind: 'bug',
      areaIds: ['refunds'],
      intakeResult: result,
      assignments: [{ activityType: 'solution_architect', agentId: TEST_IDS.nullAgentId }],
      briefSha: 'b'.repeat(40),
    });

    const cr = harness.store.changeRequests.get(created.id);
    expect(cr).toMatchObject({
      title: 'Refund settled payments',
      requirements: 'A settled payment is refunded to its card.',
      kind: 'bug',
      briefSha: 'b'.repeat(40),
      originKey: `cr-intake:${origin.id}:C2`,
      status: 'draft',
      createdBy: 'tester',
    });
    expect(cr?.metadata).toEqual({
      areas: result.areas,
      kind: 'bug',
      origin,
      requestedAreas: ['refunds'],
    });
    // The restatement is the list's next revision, intake's (15-functional-domain-gates, 15.3).
    expect(
      (await harness.functionalAreaLists.history(created.id)).map((r) => [
        r.revision,
        r.revisedBy,
        r.changes,
      ]),
    ).toEqual([
      [1, 'cr_intake', { added: ['unmapped'], dropped: [], changed: [] }],
      [2, 'cr_intake', { added: ['refunds'], dropped: ['unmapped'], changed: [] }],
    ]);
    const records = [...harness.store.activityRecords.values()].filter(
      (r) => r.changeRequestId === created.id,
    );
    expect(records).toHaveLength(1);
    expect(records[0]?.outputData).toMatchObject({ payload: result, submitted: result });
    const pins = [...harness.store.activityAgents.values()].filter(
      (a) => a.scopeLevel === 'change_request' && a.scopeId === created.id,
    );
    expect(pins.map((p) => p.activityType)).toEqual(['solution_architect']);

    // Its similarity entry is the restated text, not the first one's: only the first title
    // named invoices.
    expect(await similarity.query('invoices', 5)).toEqual([]);
    expect((await similarity.query('refund settled', 5)).map((m) => m.changeRequestId)).toEqual([
      created.id,
    ]);
  });

  it('cancels a canonical draft despite stale terminal compatibility status', async () => {
    const service = getChangeRequestService();
    const draft = await service.create(
      { repositoryId: TEST_IDS.repositoryId, title: 'Draft', requirements: 'Brief' },
      null,
    );
    harness.store.changeRequests.set(draft.id, { ...draft, status: 'completed' });
    await harness.changeRequestGateway.cancelDraft(draft.id, 'No longer needed');
    expect(harness.store.crProjections.get(draft.id)?.state.lifecycle).toMatchObject({
      kind: 'terminal',
      outcome: 'cancelled',
    });
  });

  it('refuses cancellation when start claims the draft after the cancellation preflight', async () => {
    const service = getChangeRequestService();
    const draft = await service.create(
      { repositoryId: TEST_IDS.repositoryId, title: 'Start wins', requirements: 'Brief' },
      null,
    );
    const projector = getCrStateProjection();
    const original = projector.cancelDraft.bind(projector);
    const race = vi.spyOn(projector, 'cancelDraft').mockImplementation(async (...args) => {
      expect(await service.claimStart(draft.id, 'start-owner')).toBe(true);
      return original(...args);
    });
    try {
      await expect(
        harness.changeRequestGateway.cancelDraft(draft.id, 'Too late'),
      ).rejects.toBeInstanceOf(AlreadyStartedError);
      expect(harness.store.crProjections.get(draft.id)?.state.lifecycle.kind).toBe('draft');
      expect(harness.store.changeRequests.get(draft.id)?.startedBy).toBe('start-owner');
    } finally {
      race.mockRestore();
    }
  });

  it('restates nothing of a draft someone claimed', async () => {
    const created = await harness.changeRequestGateway.createWithIntake({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Record payments',
      requirements: 'Payments are recorded.',
      areaIds: [],
      intakeResult: nullRequestIntakePayload('minimal'),
      origin: { feature: 'cr-intake', id: randomUUID(), key: 'C1' },
      assignments: [{ activityType: 'design_triage', agentId: TEST_IDS.nullAgentId }],
      createdBy: null,
      briefSha: 'a'.repeat(40),
    });
    // Claimed, not yet moved by its workflow: still `draft`, no longer a draft nobody started.
    const row = harness.store.changeRequests.get(created.id);
    if (row === undefined) throw new Error('cr row missing');
    harness.store.changeRequests.set(created.id, { ...row, startedBy: 'auth0|jo' });

    await expect(
      harness.changeRequestGateway.restateDraft(created.id, {
        title: 'Refund payments',
        requirements: 'Refunds.',
        areaIds: [],
        intakeResult: nullRequestIntakePayload('full'),
        assignments: [],
        briefSha: 'b'.repeat(40),
      }),
    ).rejects.toBeInstanceOf(AlreadyStartedError);
    expect(harness.store.changeRequests.get(created.id)).toMatchObject({
      title: 'Record payments',
      requirements: 'Payments are recorded.',
      briefSha: 'a'.repeat(40),
    });
    const pins = [...harness.store.activityAgents.values()].filter(
      (a) => a.scopeLevel === 'change_request' && a.scopeId === created.id,
    );
    expect(pins.map((p) => p.activityType)).toEqual(['design_triage']);
    await expect(
      harness.changeRequestGateway.cancelDraft(created.id, 'Dropped'),
    ).rejects.toBeInstanceOf(AlreadyStartedError);
  });
});
