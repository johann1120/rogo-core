import { FakePipelineFacts } from '../../src/change-requests/core/pipeline/in-flight/__fakes__/FakePipelineFacts.js';
import { getCrStore } from '../../src/change-requests/core/ports/CrStore.port.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installCrFixture } from '../_helpers/projected-cr-fixture.js';
// The start admission through every start path (_plans/functional-areas/
// functional-area-hierarchy.md, 1.7, 1.8, 1.13 and 5.3), against the fakes: a start of a draft
// that overlaps the customer's started work is held. Switched off, a person is warned (409
// `OVERLAP_WARNING`) and the same request with `anyway` starts it; switched on, it is refused
// (409 `OVERLAP_HELD`) until a person lets the two run together. Admission and claim are one step,
// one at a time (the harness's admission queues as the Prisma adapter's lock does), so of two
// overlapping drafts started at once — by two people, or by a person and the Dispatcher — exactly
// one starts. Every blocker is named; a completed change request its closer integrated but did
// not merge holds until the Dispatcher has recorded its merge (the admission never reads git);
// the dev start routes are exempt, and what they start is started work for everyone else.
// `dispatch-baseline.int.spec.ts` pins the same warning on the work items route.

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { stopArrivalOf } from '../../src/change-requests/core/domain/stop-arrival.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import type { ReleaseOptions } from '../../src/dispatch/core/ports/StartAdmission.port.js';
import { FUNCTIONAL_AREA_LIST_PATH } from '../../src/governance/core/code-map-driven-governance/area-map.js';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  DISPATCH_DECISION,
  DISPATCH_STOP_AFTER,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import { AlreadyStartedError } from '../../src/shared/core/domain/errors.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { placeFixtureAttempts } from '../_helpers/projected-cr-fixture.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { customerId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };

describe('start admission — a start that overlaps started work is held (Phase 5, 5.3)', () => {
  let h: TestHarness;

  function stopCheckpoint(crId: string): void {
    const row = h.store.changeRequests.get(crId);
    if (row === undefined) throw new Error('missing stop fixture');
    installCrFixture(h.store, {
      crId,
      status: row.releasedAt == null ? 'paused' : 'implementation',
      definition: h.store.crDefinitions.get(crId),
      stop: {
        stopAfter: row.stopAfter ?? null,
        stoppedAt: row.releasedAt == null ? (row.stoppedAt ?? null) : null,
        releasedBy: row.releasedBy ?? null,
        releasedAt: row.releasedAt ?? null,
      },
    });
  }

  function release(id: string, options: Omit<ReleaseOptions, 'arrival'>) {
    const state = h.store.crProjections.get(id)?.state;
    const arrival = state === undefined ? null : stopArrivalOf(state);
    return h.startAdmission.admitRelease(id, {
      ...options,
      arrival: arrival ?? {
        generation: state?.generation ?? 0,
        epoch: state?.control.stop.epoch ?? 0,
        parkId: 'not-at-stop',
      },
    });
  }

  // A change request of the test repository declaring these functional areas, in this status.
  const cr = async (declared: string[], status?: string) => {
    const seeded = await seedChangeRequest(h, {
      title: `Declares ${declared.join(', ')}`,
      ...(status !== undefined && { status }),
    });
    const row = h.store.changeRequests.get(seeded.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(seeded.id, {
      ...row,
      metadata: {
        ...row.metadata,
        areas: declared.map((area, i) => ({ area, role: i === 0 ? 'primary' : 'touched' })),
      },
    });
    return { ...seeded, ref: `CR-${String(seeded.number)}` };
  };

  const start = (id: string, body?: object, user = auth) => {
    const req = request(h.app).post(`/api/change-requests/${id}/start`).set(user);
    return body === undefined ? req : req.send(body);
  };

  const startedBy = (id: string) => h.store.changeRequests.get(id)?.startedBy ?? null;

  function designDelivery(crId: string, area: string, canonical: boolean, member = false) {
    const now = new Date();
    const id = randomUUID();
    h.store.activityRecords.set(id, {
      id,
      changeRequestId: crId,
      phaseId: null,
      activityType: 'detailed_design',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: member ? { panel: { role: 'member' } } : {},
      outputData: { areas: [area] },
      errorMessage: null,
      correlationId: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    if (canonical) {
      const snapshot = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
      h.store.crDefinitions.set(crId, { ...snapshot, hash: hashDefinitions(snapshot) });
      const state = h.store.crProjections.get(crId)?.state;
      const [key, step] =
        Object.entries(state?.steps ?? {}).find(
          ([, candidate]) => candidate.activityType === 'detailed_design',
        ) ?? [];
      if (state === undefined || key === undefined || step === undefined)
        throw new Error('missing canonical design step');
      step.status = 'success';
      step.cycle = Math.max(1, step.cycle);
      // The design's attempt, placed in its round (one-cr-store 8.4).
      placeFixtureAttempts(h.store, state, [{ key, recordId: id, cycle: 1 }]);
    }
  }

  // The switch read slowly, inside the admission and the Dispatcher's pass alike: two starts at
  // once are both mid-decision, so only the admission's one-at-a-time keeps the second from
  // deciding before the first has claimed.
  const slowSwitch = () => {
    const acts = h.dispatchStore.acts.bind(h.dispatchStore);
    vi.spyOn(h.dispatchStore, 'acts').mockImplementation(async (customer) => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return acts(customer);
    });
  };

  // The closer's record, as it writes its output.
  const closed = (changeRequestId: string, output: Record<string, unknown>) => {
    const now = new Date();
    const id = randomUUID();
    h.store.activityRecords.set(id, {
      id,
      changeRequestId,
      phaseId: null,
      activityType: 'cr_closer',
      agentId: null,
      status: 'success',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: null,
      outputData: { shape: 'system_result', ...output },
      errorMessage: null,
      correlationId: null,
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  };

  beforeEach(async () => {
    h = buildTestApp();
    // These kept specs pin the legacy no-stop admission, not the default plan-review stop.
    await h.settings.override(DISPATCH_STOP_AFTER, 'none', {
      level: 'repository',
      id: repositoryId,
    });
    await h.settings.override(DISPATCH_DECISION, 'hold', { level: 'repository', id: repositoryId });
    // The test repository's code map: payments with refunds under it, and ledger beside it.
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(repositoryId);
    if (map === null) throw new Error('no code map');
    h.baseMoves.addRepository(repositoryId, {
      index: map.index,
      at: new Date('2026-01-01T00:00:00.000Z'),
    });
  });

  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  it('switched off: warns a person, claims nothing, and starts it when they say start it anyway', async () => {
    const running = await cr(['payments'], 'design');
    const draft = await cr(['refunds']);

    const warned = await start(draft.id);
    expect(warned.status, JSON.stringify(warned.body)).toBe(409);
    expect(warned.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      retriable: false,
      details: {
        reason: 'overlap',
        waitsFor: [{ changeRequestId: running.id, ref: running.ref, functionalAreas: ['refunds'] }],
      },
    });
    expect(warned.body.error.message).toContain(running.ref);
    expect(startedBy(draft.id)).toBeNull();
    expect(h.store.startedWorkflows.size).toBe(0);

    // A draft with no work item: `anyway` reaches the start as the acknowledgement.
    const anyway = await start(draft.id, { anyway: true });
    expect(anyway.status, JSON.stringify(anyway.body)).toBe(202);
    expect(startedBy(draft.id)).toBe('auth0|ops');
    expect([...h.store.startedWorkflows.keys()]).toEqual([`cr-${draft.id}`]);
  });

  it('starts one that meets nothing, with no warning', async () => {
    await cr(['payments'], 'design');
    const draft = await cr(['ledger']);
    const res = await start(draft.id);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
  });

  it('holds against the exact accepted design and ignores newer unreferenced/member records', async () => {
    const active = await cr([], 'implementation');
    designDelivery(active.id, 'payments', true);
    designDelivery(active.id, 'ledger', false);
    designDelivery(active.id, 'ledger', false, true);
    const payments = await cr(['payments']);
    const held = await start(payments.id);
    expect(held.status, JSON.stringify(held.body)).toBe(409);
    expect(held.body.error.details.waitsFor).toMatchObject([{ changeRequestId: active.id }]);
    const ledger = await cr(['ledger']);
    expect((await start(ledger.id)).status).toBe(202);
  });

  it('switched on: refuses it whatever a person says, and starts it once a person lets the two run together', async () => {
    const running = await cr(['payments'], 'implementation');
    const draft = await cr(['refunds']);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');

    for (const body of [undefined, { anyway: true }]) {
      const held = await start(draft.id, body);
      expect(held.status, JSON.stringify(held.body)).toBe(409);
      expect(held.body.error).toMatchObject({
        code: 'OVERLAP_HELD',
        details: { reason: 'overlap', waitsFor: [{ changeRequestId: running.id }] },
      });
    }
    expect(startedBy(draft.id)).toBeNull();

    const granted = await request(h.app)
      .post('/api/dispatch/permissions')
      .set(auth)
      .send({ customerId, earlierChangeRequestId: running.id, laterChangeRequestId: draft.id });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);

    const started = await start(draft.id);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    expect(startedBy(draft.id)).toBe('auth0|ops');
  });

  it('switched on: a revoked permission holds the pair again', async () => {
    const running = await cr(['payments'], 'implementation');
    const draft = await cr(['refunds']);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');

    const granted = await request(h.app)
      .post('/api/dispatch/permissions')
      .set(auth)
      .send({
        customerId,
        earlierChangeRequestId: running.id,
        laterChangeRequestId: draft.id,
        declared: ['refunds'],
      });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    const revoked = await request(h.app)
      .delete(`/api/dispatch/permissions/${granted.body.data.id as string}`)
      .query({ customerId })
      .set(auth);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(204);

    const held = await start(draft.id);
    expect(held.status, JSON.stringify(held.body)).toBe(409);
    expect(held.body.error).toMatchObject({
      code: 'OVERLAP_HELD',
      details: { reason: 'overlap', waitsFor: [{ changeRequestId: running.id }] },
    });
    expect(startedBy(draft.id)).toBeNull();
    expect(h.store.startedWorkflows.size).toBe(0);
  });

  it('names every blocker: a draft that meets two running change requests waits for both', async () => {
    const first = await cr(['payments'], 'design');
    const second = await cr(['refunds'], 'implementation');
    await cr(['ledger'], 'design');
    const draft = await cr(['payments', 'ledger']);

    const res = await start(draft.id);
    expect(res.status).toBe(409);
    expect(res.body.error.details.waitsFor).toEqual([
      { changeRequestId: first.id, ref: first.ref, functionalAreas: ['payments'] },
      { changeRequestId: second.id, ref: second.ref, functionalAreas: ['payments'] },
      expect.objectContaining({ functionalAreas: ['ledger'] }),
    ]);
  });

  it('a completed change request whose PR is open holds until its merge is recorded — a merge that only landed still holds', async () => {
    const first = await cr(['payments'], 'design');
    const draft = await cr(['payments']);
    await getChangeRequestService().setPrUrl(first.id, 'https://example.com/pull/1');
    closed(first.id, {
      merged: false,
      integrated: true,
      prUrl: 'https://example.com/pull/1',
      mergeSha: null,
    });
    await setCrFixtureStatus(h.store, first.id, 'completed');

    const held = await start(draft.id);
    expect(held.status).toBe(409);
    expect(held.body.error.details.waitsFor).toEqual([
      { changeRequestId: first.id, ref: first.ref, functionalAreas: ['payments'] },
    ]);

    // A person merges the PR on the host. The admission reads no git: until the Dispatcher's
    // evaluation records the merge, it still holds.
    const createdAt = h.store.changeRequests.get(first.id)?.createdAt ?? new Date();
    h.baseMoves.merge(
      repositoryId,
      [['README.md']],
      new Date(createdAt.getTime() + 60_000),
      first.id,
    );
    await h.baseMoves.refresh(repositoryId);
    expect((await start(draft.id)).status).toBe(409);

    await h.dispatch.evaluate(customerId);
    expect(await h.dispatchStore.mergesSeen(customerId)).toMatchObject([
      { changeRequestId: first.id },
    ]);
    const released = await start(draft.id);
    expect(released.status, JSON.stringify(released.body)).toBe(202);
  });

  it('a completed change request whose PR closed unmerged holds until a person releases it (POST /api/dispatch/released)', async () => {
    const first = await cr(['payments'], 'design');
    const draft = await cr(['payments']);
    const busy = await cr(['ledger'], 'design');
    closed(first.id, {
      merged: false,
      integrated: true,
      prUrl: 'https://example.com/pull/1',
      mergeSha: null,
    });
    await setCrFixtureStatus(h.store, first.id, 'completed');
    expect((await start(draft.id)).status).toBe(409);

    const release = (changeRequestId: string, customer: string = customerId) =>
      request(h.app)
        .post('/api/dispatch/released')
        .set(auth)
        .send({ customerId: customer, changeRequestId });

    // Only a completed change request still counted as unmerged.
    const running = await release(busy.id);
    expect(running.status, JSON.stringify(running.body)).toBe(409);
    expect(running.body.error.code).toBe('NOT_UNMERGED');
    const unknown = await release(randomUUID());
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');

    const res = await release(first.id);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await h.dispatchStore.mergesSeen(customerId)).toMatchObject([
      { changeRequestId: first.id, sha: 'released' },
    ]);
    expect(h.workSignal.of('dispatch', customerId)).toHaveLength(1);
    // Released once: no longer waited for.
    expect((await release(first.id)).body.error.code).toBe('NOT_UNMERGED');

    const started = await start(draft.id);
    expect(started.status, JSON.stringify(started.body)).toBe(202);
  });

  it('two people start two overlapping drafts at once: exactly one starts, the other is warned of it', async () => {
    const a = await cr(['payments']);
    const b = await cr(['refunds']);
    slowSwitch();

    const [ra, rb] = await Promise.all([
      start(a.id, undefined, { 'x-test-user': 'alice' }),
      start(b.id, undefined, { 'x-test-user': 'bob' }),
    ]);
    expect([ra.status, rb.status].toSorted((x, y) => x - y)).toEqual([202, 409]);
    const [winner, loser] = ra.status === 202 ? [a, rb] : [b, ra];
    expect(loser.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      details: { waitsFor: [{ changeRequestId: winner.id, ref: winner.ref }] },
    });
    expect([startedBy(a.id), startedBy(b.id)].filter((x) => x !== null)).toHaveLength(1);
    expect([...h.store.startedWorkflows.keys()]).toEqual([`cr-${winner.id}`]);
  });

  it('a person and the Dispatcher at once, switched on: exactly one of two overlapping drafts starts', async () => {
    const a = await cr(['payments']);
    const b = await cr(['refunds']);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
    slowSwitch();

    const [, person] = await Promise.all([h.dispatch.evaluate(customerId), start(b.id)]);
    const claimed = [a.id, b.id].filter((id) => startedBy(id) !== null);
    expect(claimed).toHaveLength(1);
    expect(h.store.startedWorkflows.size).toBe(1);
    if (person.status === 202) {
      expect(claimed).toEqual([b.id]);
    } else {
      expect(person.status).toBe(409);
      expect(person.body.error.code).toBe('OVERLAP_HELD');
      expect(claimed).toEqual([a.id]);
    }
  });

  // _plans/mvp-rework/10-cr-orchestration.md, "Admission": with `dispatcher.stopAfter` set on the
  // repository, a start asks no hold (designs run in parallel) and claims its stop with it; the hold
  // moves to the release, which is claimed once. An exempt start gets no stop.
  it('with a stop point, starts whatever overlaps and records its stop; the release holds and is claimed once', async () => {
    const stopAfter = await request(h.app)
      .put('/api/settings/dispatcher.stopAfter')
      .set(auth)
      .send({ scope: { level: 'repository', id: repositoryId }, value: 'detailed_design' });
    expect(stopAfter.status, JSON.stringify(stopAfter.body)).toBe(200);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');
    const running = await cr(['payments'], 'design');
    const first = await cr(['refunds']);
    const second = await cr(['refunds']);

    // Running work without a stop holds nothing at a start any more, nor does a designing one.
    for (const draft of [first, second]) {
      const res = await start(draft.id);
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(h.store.changeRequests.get(draft.id)).toMatchObject({
        startedBy: 'auth0|ops',
        stopAfter: 'detailed_design',
      });
      expect(h.startAdmission.answered.at(-1)?.admission).toMatchObject({
        admitted: true,
        stopAfter: 'detailed_design',
      });
    }

    expect(h.store.crDocuments.get(first.id)?.view.control?.stop.source).toMatchObject({
      kind: 'repository_policy',
      repositoryId,
      setting: 'dispatcher.stopAfter',
    });
    // Not waiting at its stop yet: no release.
    expect(await release(first.id, { by: 'auth0|ops', acknowledged: false })).toMatchObject({
      admitted: false,
      code: 'NOT_AT_STOP_POINT',
    });
    // On its way to its stop, a started change request designs (one-cr-store 7.6, prod CR-21): its
    // stop is the one its start set in the CR store, read before the run arrives there.
    const [onItsWay] = await new FakePipelineFacts(h.store).byIds([first.id]);
    expect(onItsWay?.stop).toMatchObject({ stopAfter: 'detailed_design', stoppedAt: null });
    // Both arrive (`stopReached`, the run's own record of it). The running one (started before the
    // setting, no stop) is implementing work.
    await arrive(first.id);
    await arrive(second.id);
    stopCheckpoint(first.id);
    stopCheckpoint(second.id);
    expect(await release(first.id, { by: 'auth0|ops', acknowledged: true })).toMatchObject({
      admitted: false,
      code: 'OVERLAP_HELD',
      waitsFor: [{ changeRequestId: running.id }],
    });
    // The running one lands; the first is released, once.
    await setCrFixtureStatus(h.store, running.id, 'cancelled');
    expect(
      await release(first.id, {
        by: 'system:dispatcher',
        acknowledged: false,
      }),
    ).toEqual({ admitted: true });
    expect(h.store.changeRequests.get(first.id)).toMatchObject({
      releasedBy: 'system:dispatcher',
      releasedAt: expect.any(Date),
    });
    stopCheckpoint(first.id);
    expect(await release(first.id, { by: 'auth0|ops', acknowledged: false })).toMatchObject({
      admitted: false,
      code: 'ALREADY_RELEASED',
    });
    stopCheckpoint(first.id);
    // Released, it is implementing work: the second, meeting it, is held now.
    expect(await release(second.id, { by: 'auth0|ops', acknowledged: true })).toMatchObject({
      admitted: false,
      code: 'OVERLAP_HELD',
      waitsFor: [{ changeRequestId: first.id }],
    });

    // The dev start route is exempt: no stop.
    const dev = await cr(['ledger']);
    const res = await request(h.app).post(`/api/dev/change-requests/${dev.id}/start`).set(auth);
    expect(res.status).toBe(202);
    expect(h.store.changeRequests.get(dev.id)?.stopAfter ?? null).toBeNull();
  });

  it('the dev start route is exempt, and what it starts holds every other start', async () => {
    await cr(['payments'], 'design');
    const draft = await cr(['refunds']);
    const later = await cr(['refunds']);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');

    const dev = await request(h.app).post(`/api/dev/change-requests/${draft.id}/start`).set(auth);
    expect(dev.status, JSON.stringify(dev.body)).toBe(202);
    expect(dev.body).toEqual({ workflowId: `cr-${draft.id}`, correlationId: expect.any(String) });
    expect(startedBy(draft.id)).toBe('auth0|ops');
    expect(h.startAdmission.answered.at(-1)).toMatchObject({
      changeRequestId: draft.id,
      options: { exempt: true },
    });

    const held = await start(later.id);
    expect(held.status).toBe(409);
    expect(
      held.body.error.details.waitsFor.map((w: { changeRequestId: string }) => w.changeRequestId),
    ).toContain(draft.id);

    // Still claimed once.
    const again = await request(h.app).post(`/api/dev/change-requests/${draft.id}/start`).set(auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_STARTED');
  });

  it('with a code map that cannot be trusted, a person is warned even switched on and starts it anyway; overlapping work still holds; the dev routes start anyway', async () => {
    // An unknown parent makes the central list invalid.
    h.store.branchFiles.set(
      `${repositoryId}:develop`,
      new Map([
        [
          FUNCTIONAL_AREA_LIST_PATH,
          'functionalAreas:\n  - id: payments\n    name: Payments\n    purpose: Money in.\n    parent: nowhere\n',
        ],
      ]),
    );
    await getFunctionalAreaStore().refresh(repositoryId);
    const running = await cr(['ledger'], 'design');
    const overlapping = await cr(['ledger']);
    const draft = await cr(['payments']);
    await h.dispatchStore.setActs(customerId, true, 'auth0|ops');

    // It stops only what starts on its own: switched on, a person is warned, and Start anyway
    // starts it.
    const warned = await start(draft.id);
    expect(warned.status, JSON.stringify(warned.body)).toBe(409);
    expect(warned.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      details: { reason: 'code_map_invalid', waitsFor: [] },
    });
    const anyway = await start(draft.id, { anyway: true });
    expect(anyway.status, JSON.stringify(anyway.body)).toBe(202);

    // Started work it meets still holds it, switched on, whatever a person says.
    for (const body of [undefined, { anyway: true }]) {
      const held = await start(overlapping.id, body);
      expect(held.status, JSON.stringify(held.body)).toBe(409);
      expect(held.body.error).toMatchObject({
        code: 'OVERLAP_HELD',
        details: {
          reason: 'code_map_invalid',
          waitsFor: [{ changeRequestId: running.id, functionalAreas: ['ledger'] }],
        },
      });
    }
    expect(startedBy(overlapping.id)).toBeNull();

    const created = await request(h.app).post('/api/dev/change-requests').set(auth).send({
      repositoryId,
      title: 'Made and started by a harness',
      requirements: 'r',
      start: true,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.workflowId).toBe(`cr-${created.body.data.id as string}`);
  });
});

// Formerly start-admission.prisma.e2e "authorizes only canonical drafts under the lock, including
// exempt and stop-after shortcuts": admission reads the canonical state, not the legacy row. A
// change request the canonical state says is started is refused AlreadyStartedError even when its
// row still reads a draft — plain, exempt and with a stop point alike — and claims nothing; a
// start whose claim another start took first is refused the same way; a row the canonical state
// calls a draft is admitted; a change request with no canonical state fails, claiming nothing.
describe('start admission — a claim another start took rejects AlreadyStartedError', () => {
  let h: TestHarness;
  const OFF = { acknowledged: false, exempt: false, by: 'auth0|alice' };
  const startedBy = (id: string) => h.store.changeRequests.get(id)?.startedBy ?? null;

  // A change request the canonical state calls `status`, its row set back to a draft no one started.
  async function rowSaysDraft(status: string): Promise<string> {
    const seeded = await seedChangeRequest(h, { title: `canonical ${status}`, status });
    const row = h.store.changeRequests.get(seeded.id);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(seeded.id, { ...row, status: 'draft', startedBy: null });
    return seeded.id;
  }

  beforeEach(async () => {
    h = buildTestApp();
    // These kept specs pin the legacy no-stop admission, not the default plan-review stop.
    await h.settings.override(DISPATCH_STOP_AFTER, 'none', {
      level: 'repository',
      id: repositoryId,
    });
    await h.settings.override(DISPATCH_DECISION, 'hold', { level: 'repository', id: repositoryId });
  });

  afterEach(() => {
    resetAllPorts();
    vi.restoreAllMocks();
  });

  for (const shortcut of ['none', 'exempt', 'stop-after'] as const) {
    it(`authorizes only canonical drafts (${shortcut})`, async () => {
      if (shortcut === 'stop-after') {
        const set = await request(h.app)
          .put('/api/settings/dispatcher.stopAfter')
          .set(auth)
          .send({ scope: { level: 'repository', id: repositoryId }, value: 'detailed_design' });
        expect(set.status, JSON.stringify(set.body)).toBe(200);
      }
      const options = { ...OFF, exempt: shortcut === 'exempt' };

      const active = await rowSaysDraft('design');
      await expect(h.startAdmission.admit(active, options)).rejects.toBeInstanceOf(
        AlreadyStartedError,
      );
      expect(startedBy(active)).toBeNull();

      // The row says cancelled; the canonical state says draft: it is admitted and claimed.
      const draft = await seedChangeRequest(h, { title: 'canonical draft' });
      const row = h.store.changeRequests.get(draft.id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(draft.id, { ...row, status: 'cancelled' });
      expect(await h.startAdmission.admit(draft.id, options)).toMatchObject({ admitted: true });
      expect(startedBy(draft.id)).toBe('auth0|alice');

      const missing = await seedChangeRequest(h, { title: 'no canonical state' });
      h.store.crProjections.delete(missing.id);
      // The fake's facts read refuses it first (the Prisma adapter's message is "Missing
      // canonical start state"); either way nothing is claimed.
      await expect(h.startAdmission.admit(missing.id, options)).rejects.toThrow(
        /no durable state projection|Missing canonical start state/,
      );
      expect(startedBy(missing.id)).toBeNull();
    });
  }

  it('a start whose claim another start took is refused AlreadyStartedError, and keeps the other’s claim', async () => {
    const draft = await seedChangeRequest(h, { title: 'claimed elsewhere' });
    // Another start claims it between this one's decision and its claim.
    const crs = getChangeRequestService();
    const claimStart = crs.claimStart.bind(crs);
    vi.spyOn(crs, 'claimStart').mockImplementationOnce(async (id, _by, stopAfter) => {
      expect(await claimStart(id, 'auth0|bob', stopAfter)).toBe(true);
      return claimStart(id, 'auth0|alice', stopAfter);
    });

    await expect(h.startAdmission.admit(draft.id, OFF)).rejects.toBeInstanceOf(AlreadyStartedError);
    expect(startedBy(draft.id)).toBe('auth0|bob');
    expect(h.startAdmission.answered.map((a) => a.changeRequestId)).not.toContain(draft.id);

    // Over HTTP the same refusal is a 409 ALREADY_STARTED.
    const again = await request(h.app).post(`/api/change-requests/${draft.id}/start`).set(auth);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_STARTED');
    expect(startedBy(draft.id)).toBe('auth0|bob');
  });
});

// The run arriving at its stop, as the workflow records it through the CR store (7.5).
async function arrive(id: string): Promise<void> {
  const store = getCrStore();
  const read = await store.read(id);
  if (read === null) throw new Error(`no CR row ${id}`);
  await store.apply(
    id,
    { generation: read.generation, version: read.version, opId: `stop:${id}:e1:arrived` },
    {
      kind: 'stopReached',
      at: 'arrived',
      stopAfter: 'detailed_design',
      stepIndex: 0,
      epoch: 1,
      when: new Date().toISOString(),
    },
  );
}
