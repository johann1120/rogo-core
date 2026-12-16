import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
// "These may run together" over HTTP (_plans/functional-areas/functional-area-hierarchy.md,
// Phase 5, 5.4), against the fakes: `POST /api/dispatch/permissions` keeps a grant with the later
// change request's repository and its declared functional areas, sorted; a second grant for the
// pair replaces the first; `GET` lists the live ones of the customer only; `DELETE` revokes one,
// 404 once gone or for another customer; each change signals the room. Refused: the same change
// request twice (400), one that is not the customer's (404), an earlier one nobody started, an
// ended one, a completed later one, and repositories no capability joins (409); a claimed draft
// counts as started and a capability joins two repositories.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { CODE_MAP, CODE_MAP_B } from '../_helpers/dispatch.js';

import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, productId, repositoryId } = TEST_IDS;
const auth = { 'x-test-user': 'auth0|ops' };

const WEB_PROJECT = '00000000-0000-4000-8000-0000000000d1';
const WEB = '00000000-0000-4000-8000-0000000000d2';

function base() {
  const now = new Date('2026-09-01');
  return { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
}

describe('/api/dispatch/permissions — these may run together (Phase 5, 5.4)', () => {
  let h: TestHarness;

  // A change request declaring these functional areas, in this status; `claimedBy` claims a
  // draft (a start under way).
  const cr = async (
    declared: string[],
    input: { status?: string; repositoryId?: string; claimedBy?: string } = {},
  ): Promise<string> => {
    const seeded = await seedChangeRequest(h, {
      title: `Declares ${declared.join(', ')}`,
      ...(input.status !== undefined && { status: input.status }),
      ...(input.repositoryId !== undefined && { repositoryId: input.repositoryId }),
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
    if (input.claimedBy !== undefined) {
      expect(await getChangeRequestService().claimStart(seeded.id, input.claimedBy)).toBe(true);
    }
    return seeded.id;
  };

  const grant = (
    earlierChangeRequestId: string,
    laterChangeRequestId: string,
    customer: string = customerId,
  ) =>
    request(h.app)
      .post('/api/dispatch/permissions')
      .set(auth)
      .send({ customerId: customer, earlierChangeRequestId, laterChangeRequestId });

  const list = async (customer: string = customerId) => {
    const res = await request(h.app)
      .get('/api/dispatch/permissions')
      .query({ customerId: customer })
      .set(auth);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.data as Record<string, unknown>[];
  };

  const revoke = (id: string, customer: string = customerId) =>
    request(h.app)
      .delete(`/api/dispatch/permissions/${id}`)
      .query({ customerId: customer })
      .set(auth);

  // The customer's second repository, with a code map of its own.
  function seedWeb(): void {
    h.store.projects.set(WEB_PROJECT, { ...base(), id: WEB_PROJECT, productId, name: 'Web' });
    h.store.repositories.set(WEB, {
      ...base(),
      id: WEB,
      projectId: WEB_PROJECT,
      name: 'web',
      repoUrl: 'https://example.com/web.git',
      defaultBranch: 'develop',
      clonePath: null,
    });
    h.store.branchFiles.set(`${WEB}:develop`, new Map(CODE_MAP_B));
    h.baseMoves.addRepository(WEB, { at: new Date('2026-01-01T00:00:00.000Z') });
  }

  // Another customer with a repository of its own.
  function seedOtherCustomer(): { customer: string; repository: string } {
    const customer = randomUUID();
    const product = randomUUID();
    const project = randomUUID();
    const repository = randomUUID();
    h.store.customers.set(customer, { ...base(), id: customer, clientId, name: 'Another' });
    h.store.products.set(product, { ...base(), id: product, customerId: customer, name: 'P' });
    h.store.projects.set(project, { ...base(), id: project, productId: product, name: 'Q' });
    h.store.repositories.set(repository, {
      ...base(),
      id: repository,
      projectId: project,
      name: 'theirs',
      repoUrl: 'https://example.com/theirs.git',
      defaultBranch: 'main',
      clonePath: null,
    });
    h.baseMoves.addRepository(repository, { at: new Date('2026-01-01T00:00:00.000Z') });
    return { customer, repository };
  }

  beforeEach(() => {
    h = buildTestApp();
    h.store.branchFiles.set(`${repositoryId}:develop`, new Map(CODE_MAP));
    h.baseMoves.addRepository(repositoryId, { at: new Date('2026-01-01T00:00:00.000Z') });
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('grants with the later one’s repository and declared functional areas, lists it, and signals the room', async () => {
    const earlier = await cr(['payments'], { status: 'implementation' });
    const later = await cr(['refunds', 'ledger']);

    const res = await grant(earlier, later);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({
      customerId,
      repositoryId,
      earlierChangeRequestId: earlier,
      laterChangeRequestId: later,
      declaredAtGrant: ['ledger', 'refunds'],
      grantedBy: 'auth0|ops',
    });
    expect(typeof res.body.data.grantedAt).toBe('string');
    expect(await list()).toEqual([res.body.data]);
    expect(h.workSignal.of('dispatch', customerId)).toHaveLength(1);
  });

  it('keeps what it was granted on: the earlier one’s declared functional areas and where the two met', async () => {
    const earlier = await cr(['payments', 'ledger'], { status: 'implementation' });
    const later = await cr(['refunds', 'ledger']);
    expect((await grant(earlier, later)).status).toBe(201);
    expect(h.dispatchStore.permissions).toMatchObject([
      {
        declaredAtGrant: ['ledger', 'refunds'],
        earlierDeclaredAtGrant: ['ledger', 'payments'],
        metAtGrant: ['refunds', 'ledger'],
      },
    ]);
  });

  it('refuses a grant on a scope the person did not see (409 SCOPE_CHANGED); grants on the one they did', async () => {
    const earlier = await cr(['payments'], { status: 'implementation' });
    const later = await cr(['refunds', 'ledger']);
    const send = (declared: string[]) =>
      request(h.app).post('/api/dispatch/permissions').set(auth).send({
        customerId,
        earlierChangeRequestId: earlier,
        laterChangeRequestId: later,
        declared,
      });

    const changed = await send(['refunds']);
    expect(changed.status, JSON.stringify(changed.body)).toBe(409);
    expect(changed.body.error.code).toBe('SCOPE_CHANGED');
    expect(await list()).toEqual([]);

    // In any order: the scope is a set.
    const res = await send(['refunds', 'ledger']);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await list()).toHaveLength(1);
  });

  it('lists only the permissions in force: not lapsed, and both change requests still work', async () => {
    const setDeclared = (id: string, declared: string[]) => {
      const row = h.store.changeRequests.get(id);
      if (row === undefined) throw new Error('no CR');
      h.store.changeRequests.set(id, {
        ...row,
        metadata: { ...row.metadata, areas: declared.map((area) => ({ area, role: 'primary' })) },
      });
    };
    // Lapsed: the earlier one's declared functional areas changed since.
    const earlier = await cr(['payments'], { status: 'implementation' });
    const later = await cr(['refunds']);
    expect((await grant(earlier, later)).status).toBe(201);
    expect(await list()).toHaveLength(1);
    setDeclared(earlier, ['payments', 'ledger']);
    expect(await list()).toEqual([]);
    setDeclared(earlier, ['payments']);
    expect(await list()).toHaveLength(1);
    // Lapsed: the later one's.
    setDeclared(later, ['refunds', 'ledger']);
    expect(await list()).toEqual([]);
    setDeclared(later, ['refunds']);

    // Ended: the earlier one cancelled, or the later one.
    await setCrFixtureStatus(h.store, earlier, 'cancelled');
    expect(await list()).toEqual([]);
    const other = await cr(['payments'], { status: 'implementation' });
    const waiting = await cr(['refunds']);
    expect((await grant(other, waiting)).status).toBe(201);
    expect(await list()).toHaveLength(1);
    await setCrFixtureStatus(h.store, waiting, 'cancelled');
    expect(await list()).toEqual([]);
    // Still not revoked: only the read leaves them out.
    expect(h.dispatchStore.permissions.filter((p) => p.revokedAt === null)).toHaveLength(2);
  });

  it('replaces the live permission of the pair with a second grant', async () => {
    const earlier = await cr(['payments'], { status: 'implementation' });
    const later = await cr(['refunds']);
    const first = await grant(earlier, later);
    const row = h.store.changeRequests.get(later);
    if (row === undefined) throw new Error('no CR');
    h.store.changeRequests.set(later, {
      ...row,
      metadata: { ...row.metadata, areas: [{ area: 'payments', role: 'primary' }] },
    });

    const second = await grant(earlier, later);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.data.id).not.toBe(first.body.data.id);
    expect(await list()).toEqual([
      expect.objectContaining({ id: second.body.data.id, declaredAtGrant: ['payments'] }),
    ]);
  });

  it('lists the customer’s own permissions only', async () => {
    await grant(await cr(['payments'], { status: 'implementation' }), await cr(['refunds']));
    const { customer } = seedOtherCustomer();

    expect(await list()).toHaveLength(1);
    expect(await list(customer)).toEqual([]);
  });

  it('revokes a live permission: 204, then 404; 404 for another customer', async () => {
    const earlier = await cr(['payments'], { status: 'implementation' });
    const granted = await grant(earlier, await cr(['refunds']));
    const id = granted.body.data.id as string;
    const { customer } = seedOtherCustomer();

    expect((await revoke(id, customer)).status).toBe(404);
    expect(await list()).toHaveLength(1);

    const res = await revoke(id);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await list()).toEqual([]);
    expect(h.workSignal.of('dispatch', customerId)).toHaveLength(2);

    const again = await revoke(id);
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe('NOT_FOUND');
    expect((await revoke(randomUUID())).status).toBe(404);
  });

  it('counts a claimed draft as started', async () => {
    const earlier = await cr(['payments'], { claimedBy: 'auth0|ada' });
    const res = await grant(earlier, await cr(['refunds']));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it('allows two repositories a capability joins', async () => {
    seedWeb();
    const capability = await request(h.app)
      .post('/api/capabilities')
      .set(auth)
      .send({
        customerId,
        name: 'Money',
        members: [
          { repositoryId, functionalAreaId: 'payments' },
          { repositoryId: WEB, functionalAreaId: 'billing' },
        ],
      });
    expect(capability.status, JSON.stringify(capability.body)).toBe(201);
    const earlier = await cr(['payments'], { status: 'implementation' });
    const later = await cr(['billing'], { repositoryId: WEB });

    const res = await grant(earlier, later);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data).toMatchObject({ repositoryId: WEB, declaredAtGrant: ['billing'] });
  });

  describe('refusals', () => {
    it('refuses the same change request twice (400)', async () => {
      const one = await cr(['payments'], { status: 'implementation' });
      const res = await grant(one, one);
      expect(res.status).toBe(400);
      expect(await list()).toEqual([]);
    });

    it('refuses a change request that is not the customer’s (404)', async () => {
      const earlier = await cr(['payments'], { status: 'implementation' });
      const { repository } = seedOtherCustomer();
      const theirs = await cr(['payments'], { repositoryId: repository });

      for (const res of [
        await grant(earlier, theirs),
        await grant(theirs, earlier),
        await grant(earlier, randomUUID()),
      ]) {
        expect(res.status, JSON.stringify(res.body)).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
      }
      expect(await list()).toEqual([]);
    });

    it('refuses an earlier draft nobody started (409 NOT_STARTED)', async () => {
      const res = await grant(await cr(['payments']), await cr(['refunds']));
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error.code).toBe('NOT_STARTED');
    });

    it('refuses an ended change request and a completed later one (409 ENDED)', async () => {
      const running = await cr(['payments'], { status: 'implementation' });
      for (const res of [
        await grant(await cr(['payments'], { status: 'cancelled' }), await cr(['refunds'])),
        await grant(await cr(['payments'], { status: 'failed' }), await cr(['refunds'])),
        await grant(running, await cr(['refunds'], { status: 'cancelled' })),
        await grant(running, await cr(['refunds'], { status: 'completed' })),
      ]) {
        expect(res.status, JSON.stringify(res.body)).toBe(409);
        expect(res.body.error.code).toBe('ENDED');
      }
      expect(await list()).toEqual([]);
    });

    it('refuses two repositories no capability joins (409 NOT_JOINED)', async () => {
      seedWeb();
      const res = await grant(
        await cr(['payments'], { status: 'implementation' }),
        await cr(['billing'], { repositoryId: WEB }),
      );
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error.code).toBe('NOT_JOINED');
    });
  });
});
