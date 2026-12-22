// The Dispatcher's switch, pinned before it moves (_plans/settings-registry/settings-registry.md,
// Phase 0, step 0.3), against the fakes as the api wires them. Settings-registry 6.1 moves
// `dispatch.settings.acts` into the registry through `DispatchService.setActs`; every pin here
// must still hold after it, unchanged, unless 0.4 lists the change as intended.
//
// What `PUT /api/dispatch/settings` does today, and what reads what it wrote:
// - default off: a customer with no switch row reads `acts: false` everywhere;
// - one `dispatch.actions` row per PUT (`switched_on` / `switched_off`, outcome `done`, by the
//   person), even when the value does not change, shown back in the report's `acted`;
// - the answer is the customer's report, and the next `GET /api/dispatch` reads the new value at
//   once (the report cache is dropped);
// - switched on, the customer is evaluated at once, without the PUT waiting for it; switched
//   off, it is not;
// - per customer: one customer's switch never reaches another's report, store row, evaluation
//   or start admission;
// - start admission (the switch's second reader, `PrismaStartAdmission` / `FakeStartAdmission`)
//   reads the switch the PUT wrote, live: on → 409 `OVERLAP_HELD`, off → 409 `OVERLAP_WARNING`;
// - the body is a customer uuid and a boolean, or 400 and nothing is written; a System is
//   refused (default deny), so only a person flips it.
//
// Already pinned elsewhere, and not repeated here:
// - `dispatch.int.spec.ts` › "switched off, starts nothing; switched on, starts a ready draft
//   with its note, and logs it": switch-on's evaluation starts a ready draft through the chain,
//   the action log [switched_off, switched_on, start], the work signals;
// - `dispatch.int.spec.ts` › "refuses a customer id that is not one": the GET's 400;
// - `start-admission.int.spec.ts` › "switched off: warns a person …" and "switched on: refuses
//   it whatever a person says …": WARNING vs HELD with the switch set on the store directly;
// - `dispatch-baseline.int.spec.ts` and `test/unit/dispatch/dispatch-baseline.spec.ts`: the hold with the
//   switch off and on (the hierarchy plan's 1.7 interaction 6.1 must test);
// - the Prisma side (the row and the action in one transaction, the admission reading the row
//   under its lock, each customer's switch and log its own):
//   `test/e2e/dispatch/dispatch-acts-registry.prisma.e2e.spec.ts`, and the DispatchStore contract
//   over Prisma (`test/e2e/dispatch/dispatch-store.contract.e2e.spec.ts`).

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getFunctionalAreaStore } from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import {
  DISPATCH_DECISION,
  DISPATCH_STOP_AFTER,
} from '../../src/platform/core/domain/settings/dispatcher.js';
import { getWorkItemChangeRequests } from '../../src/work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { MANUAL_SOURCE } from '../../src/work-tracking/core/work-items/links.js';
import { CODE_MAP } from '../_helpers/dispatch.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };

// The fields of a report answer, in order.
function keys(body: { data: object }): string[] {
  return Object.keys(body.data).toSorted((x, y) => x.localeCompare(y));
}

describe('PUT /api/dispatch/settings — the switch and its effects (settings-registry 0.3)', () => {
  let h: TestHarness;

  const put = (body: object, user: Record<string, string> = auth) =>
    request(h.app).put('/api/dispatch/settings').set(user).send(body);

  const get = (customer: string = customerId) =>
    request(h.app).get('/api/dispatch').query({ customerId: customer }).set(auth);

  const start = (id: string, body?: object) => {
    const req = request(h.app).post(`/api/change-requests/${id}/start`).set(auth);
    return body === undefined ? req : req.send(body);
  };

  const startedBy = (id: string) => h.store.changeRequests.get(id)?.startedBy ?? null;

  // A change request of a repository, declaring functional areas, in this status.
  const cr = async (declared: string[], input: Parameters<typeof seedChangeRequest>[1] = {}) => {
    const seeded = await seedChangeRequest(h, {
      title: `Declares ${declared.join(', ')}`,
      ...input,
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
    return seeded;
  };

  // A ready draft of this customer: linked to a work item, so the report lists it in `next`.
  const readyDraft = async () => {
    const res = await request(h.app)
      .post('/api/work-items')
      .set(auth)
      .send({
        clientId,
        customerId,
        kind: 'request',
        title: 'A request',
        description: 'Something',
        projectIds: [projectId],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const draft = await cr(['ledger']);
    await getWorkItemChangeRequests().link(
      res.body.data.id as string,
      {
        changeRequestId: draft.id,
        repositoryId: draft.repositoryId,
        covers: [],
        after: [],
        source: MANUAL_SOURCE,
      },
      EVERYONE,
    );
    return draft;
  };

  // Another customer, with a repository carrying the same code map.
  async function anotherCustomer(): Promise<{ customer: string; repo: string }> {
    const now = new Date();
    const base = {
      description: null,
      settings: {},
      isActive: true,
      createdAt: now,
      updatedAt: now,
    };
    const customer = randomUUID();
    const product = randomUUID();
    const project = randomUUID();
    const repo = randomUUID();
    h.store.customers.set(customer, { ...base, id: customer, clientId, name: 'Another' });
    h.store.products.set(product, { ...base, id: product, customerId: customer, name: 'P' });
    h.store.projects.set(project, { ...base, id: project, productId: product, name: 'Q' });
    h.store.repositories.set(repo, {
      ...base,
      id: repo,
      projectId: project,
      name: 'Theirs',
      repoUrl: 'https://example.com/theirs.git',
      defaultBranch: 'develop',
      clonePath: null,
    });
    h.store.branchFiles.set(`${repo}:develop`, new Map(CODE_MAP));
    const map = await getFunctionalAreaStore().get(repo);
    if (map === null) throw new Error('no code map for the other repository');
    h.baseMoves.addRepository(repo, { index: map.index, at: new Date('2026-01-01T00:00:00.000Z') });
    return { customer, repo };
  }

  beforeEach(async () => {
    h = buildTestApp();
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

  // Pins default-off: no switch row means off for the GET, the report's hold and an evaluation.
  // Settings-registry 6.1 must keep it: the registry's default for `acts` is false.
  it('default off: with no switch row, GET reads acts false, a ready draft is held switched_off, and an evaluation starts nothing', async () => {
    const draft = await readyDraft();
    expect(h.dispatchStore.settings.has(customerId)).toBe(false);

    const res = await get();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ customerId, acts: false, acted: [] });
    expect(res.body.data.next).toMatchObject([
      { kind: 'ready', changeRequest: { id: draft.id }, held: 'switched_off' },
    ]);

    await h.dispatch.evaluate(customerId);
    expect(startedBy(draft.id)).toBeNull();
    expect(h.store.startedWorkflows.size).toBe(0);
    expect(h.dispatchStore.actions).toEqual([]);
  });

  // Pins the `dispatch.actions` row each PUT writes with the switch (`PrismaDispatchStore.setActs`
  // writes both in one transaction): one row per PUT, a repeat included, by the person, with no
  // change request or work item, and shown in the report's `acted`. Settings-registry 6.1 must
  // keep it: `setActs` stays the only writer and still logs the switch.
  it('writes one action row per PUT — switched_on / switched_off, outcome done, by the person — a repeat included, shown in acted', async () => {
    for (const acts of [true, true, false, false]) {
      const res = await put({ customerId, acts });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    // Switch-on's evaluation has nothing to start here; let it finish.
    await h.dispatch.evaluate(customerId);

    expect(h.dispatchStore.settings.get(customerId)).toBe(false);
    expect(h.dispatchStore.actions.map((a) => a.kind)).toEqual([
      'switched_on',
      'switched_on',
      'switched_off',
      'switched_off',
    ]);
    for (const action of h.dispatchStore.actions) {
      expect(action).toEqual({
        id: expect.any(String),
        customerId,
        kind: action.kind,
        changeRequestId: null,
        workItemId: null,
        outcome: 'done',
        reason: null,
        by: 'auth0|ops',
        at: expect.any(Date),
        // A switch names no park (_plans/mvp-rework/01-session-resume.md, step 4: the stored
        // action gained the park and step a `resume_interrupted` acts on).
        parkEventId: null,
        stepKey: null,
      });
    }

    const res = await get();
    expect(
      (res.body.data.acted as Record<string, unknown>[]).map((a) => [
        a['kind'],
        a['changeRequest'],
        a['outcome'],
        a['by'],
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['switched_on', null, 'done', 'auth0|ops'],
        ['switched_off', null, 'done', 'auth0|ops'],
      ]),
    );
    expect(res.body.data.acted).toHaveLength(4);
    // Each PUT told the customer's room once; the evaluations found nothing to tell.
    expect(h.workSignal.of('dispatch', customerId)).toHaveLength(4);
  });

  // Pins the PUT's answer and the GET counterpart: the PUT answers with the customer's whole
  // report, and the next GET reads the new value at once, the report cache dropped. Settings-
  // registry 6.1 must keep it: the Dashboard toggle reads `acts` back from the same report.
  it('answers with the report carrying the new value, and the next GET reads it at once', async () => {
    const before = await get();
    expect(before.body.data.acts).toBe(false);

    const on = await put({ customerId, acts: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.data).toMatchObject({ customerId, acts: true });
    expect(keys(on.body as { data: object })).toEqual(keys(before.body as { data: object }));
    // No invalidate here: the PUT dropped the cached report itself.
    expect((await get()).body.data.acts).toBe(true);

    const off = await put({ customerId, acts: false });
    expect(off.body.data).toMatchObject({ customerId, acts: false });
    expect((await get()).body.data.acts).toBe(false);
  });

  // Pins evaluation on switch-on (`DispatchService.setActs`: `if (acts) void this.evaluate(...)`):
  // switched on evaluates the customer once, and the PUT does not wait for it; switched off
  // evaluates nothing. Settings-registry 6.1 must keep it: a registry write of `acts` that skips
  // `setActs` would switch on a Dispatcher that does nothing until its next sweep.
  it('switched on, evaluates the customer at once without the PUT waiting for it; switched off, does not evaluate', async () => {
    const evaluate = vi.spyOn(h.dispatch, 'evaluate');

    expect((await put({ customerId, acts: false })).status).toBe(200);
    expect(evaluate).not.toHaveBeenCalled();

    // An evaluation that never ends: the PUT still answers.
    evaluate.mockReturnValue(
      new Promise<void>(() => {
        // Never settles.
      }),
    );
    const on = await put({ customerId, acts: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate).toHaveBeenCalledWith(customerId);

    expect((await put({ customerId, acts: false })).status).toBe(200);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });

  // Pins per-customer semantics: one customer's switch is that customer's row, report,
  // evaluation and action log only. Settings-registry 6.1 must keep it: `acts` is scoped to a
  // customer, never global.
  it("per customer: switching one customer on leaves another's GET, row, evaluation and action log alone", async () => {
    const { customer: other } = await anotherCustomer();
    const evaluate = vi.spyOn(h.dispatch, 'evaluate');

    expect((await put({ customerId, acts: true })).status).toBe(200);
    expect(evaluate.mock.calls).toEqual([[customerId]]);

    expect((await get()).body.data.acts).toBe(true);
    const theirs = await get(other);
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(200);
    expect(theirs.body.data).toMatchObject({ customerId: other, acts: false, acted: [] });
    expect(h.dispatchStore.settings.has(other)).toBe(false);
    expect(h.dispatchStore.actions.every((a) => a.customerId === customerId)).toBe(true);

    expect((await put({ customerId: other, acts: true })).status).toBe(200);
    expect((await put({ customerId, acts: false })).status).toBe(200);
    expect((await get()).body.data.acts).toBe(false);
    expect((await get(other)).body.data.acts).toBe(true);
    expect(evaluate.mock.calls).toEqual([[customerId], [other]]);
  });

  // Pins the switch's second reader: start admission reads the switch the PUT wrote, live, for
  // the draft's own customer — on, a person's start of a draft overlapping running work is
  // refused `OVERLAP_HELD` (Start anyway too); off, it is warned `OVERLAP_WARNING`. Settings-
  // registry 6.1 must keep it: admission reads `acts` from wherever the row moves, inside its
  // lock, or it reads a stale switch.
  // With no stop point and the `hold` policy the start itself is admitted or held; the running
  // ones implementing (one still designing holds nothing).
  it('start admission reads the switch the PUT wrote, live and per customer: on → OVERLAP_HELD, off → OVERLAP_WARNING', async () => {
    await h.settings.override(DISPATCH_STOP_AFTER, 'none');
    await h.settings.override(DISPATCH_DECISION, 'hold');
    const running = await cr(['payments'], { status: 'implementation' });
    const draft = await cr(['refunds']);
    const { customer: other, repo } = await anotherCustomer();
    await cr(['payments'], { status: 'implementation', repositoryId: repo });
    const theirs = await cr(['refunds'], { repositoryId: repo });

    expect((await put({ customerId, acts: true })).status).toBe(200);
    for (const body of [undefined, { anyway: true }]) {
      const held = await start(draft.id, body);
      expect(held.status, JSON.stringify(held.body)).toBe(409);
      expect(held.body.error).toMatchObject({
        code: 'OVERLAP_HELD',
        details: { reason: 'overlap', waitsFor: [{ changeRequestId: running.id }] },
      });
    }
    // The other customer's switch is still off: its person is warned, not held.
    const warnedTheirs = await start(theirs.id);
    expect(warnedTheirs.status, JSON.stringify(warnedTheirs.body)).toBe(409);
    expect(warnedTheirs.body.error.code).toBe('OVERLAP_WARNING');

    expect((await put({ customerId, acts: false })).status).toBe(200);
    const warned = await start(draft.id);
    expect(warned.status, JSON.stringify(warned.body)).toBe(409);
    expect(warned.body.error).toMatchObject({
      code: 'OVERLAP_WARNING',
      retriable: false,
      details: { reason: 'overlap', waitsFor: [{ changeRequestId: running.id }] },
    });
    expect(startedBy(draft.id)).toBeNull();
    expect(startedBy(theirs.id)).toBeNull();
    expect(h.startAdmission.answered.map((a) => [a.changeRequestId, a.admission])).toMatchObject([
      [draft.id, { admitted: false, code: 'OVERLAP_HELD' }],
      [draft.id, { admitted: false, code: 'OVERLAP_HELD' }],
      [theirs.id, { admitted: false, code: 'OVERLAP_WARNING' }],
      [draft.id, { admitted: false, code: 'OVERLAP_WARNING' }],
    ]);

    // Its own switch on, the other customer's draft is held too: the warning above was its
    // switch, not its code map.
    expect((await put({ customerId: other, acts: true })).status).toBe(200);
    const heldTheirs = await start(theirs.id);
    expect(heldTheirs.status, JSON.stringify(heldTheirs.body)).toBe(409);
    expect(heldTheirs.body.error.code).toBe('OVERLAP_HELD');
  });

  // Pins the body: a customer uuid and a boolean, nothing else coerced; a refused body writes
  // nothing. Settings-registry 6.1 must keep the route's contract (the Dashboard toggle sends it).
  it.each([
    ['no acts', { customerId }],
    ['acts as a string', { customerId, acts: 'true' }],
    ['acts as a number', { customerId, acts: 1 }],
    ['a customer id that is not one', { customerId: 'nope', acts: true }],
    ['no customer id', { acts: true }],
  ])('refuses a body with %s: 400, nothing written, nothing evaluated', async (_what, body) => {
    const evaluate = vi.spyOn(h.dispatch, 'evaluate');
    const res = await put(body);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(h.dispatchStore.settings.size).toBe(0);
    expect(h.dispatchStore.actions).toEqual([]);
    expect(evaluate).not.toHaveBeenCalled();
  });

  // Pins that the route checks no customer exists: a well-formed uuid nobody has is switched and
  // logged all the same. Settings-registry 6.1 must keep it, or 0.4 lists the change.
  it('switches a well-formed customer id that names no customer, and logs it', async () => {
    const nobody = randomUUID();
    vi.spyOn(h.dispatch, 'evaluate').mockResolvedValue();
    const res = await put({ customerId: nobody, acts: true });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ customerId: nobody, acts: true });
    expect(h.dispatchStore.settings.get(nobody)).toBe(true);
    expect(h.dispatchStore.actions).toMatchObject([
      { customerId: nobody, kind: 'switched_on', by: 'auth0|ops' },
    ]);
  });

  // Pins who may flip it: the route does not allow systems, so a System of the same customer is
  // refused `SYSTEM_NOT_ALLOWED` and nothing is written. Settings-registry 6.1 must keep it
  // (decision 1.8: any person, never a System).
  it('refuses a System of the customer (default deny): 403 SYSTEM_NOT_ALLOWED, nothing written', async () => {
    await h.systems.add({
      name: 'Ops bot',
      auth0ClientId: 'ops-bot-client',
      customerId,
      createdBy: 'auth0|ops',
    });
    const system = { 'x-test-user': 'ops-bot-client@clients' };
    const res = await put({ customerId, acts: true }, system);
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
    expect(h.dispatchStore.settings.size).toBe(0);
    expect(h.dispatchStore.actions).toEqual([]);
  });
});
