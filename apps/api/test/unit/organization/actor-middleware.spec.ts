// Who is calling (detailed-design-stage4.md, decision 16): `req.actor` from the verified token's
// `payload.sub`, from the dev bypass's and the test middleware's `auth.sub`; no subject is 401.
// A machine token (chunk 11) is the active system registered for its client, or 403.
import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ActorResolver } from '../../../src/organization/core/identity/actor-resolver.js';
import { FakeSystemStore } from '../../../src/organization/core/identity/ports/__fakes__/FakeSystemStore.js';
import { FakePeopleStore } from '../../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { registerActors, resetActors } from '../../../src/organization/core/ports/Actors.port.js';
import { actorMiddleware, actorOf } from '../../../src/platform/features/middleware/actor.js';
import { errorMiddleware } from '../../../src/platform/features/middleware/errors.js';
import { actorId, DISPATCHER } from '../../../src/shared/core/domain/actor.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

function appWith(auth: unknown) {
  const setAuth: RequestHandler = (req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = auth;
    next();
  };
  const app = express();
  app.use(setAuth, actorMiddleware);
  app.get('/who', (req, res) => {
    res.json(actorOf(req));
  });
  app.use(errorMiddleware);
  // Bound to 127.0.0.1 before supertest sees it (test/_helpers/loopback.ts).
  return onLoopback(app);
}

const CUSTOMER = '00000000-0000-4000-8000-00000000c001';

let systems: FakeSystemStore;

beforeEach(() => {
  systems = new FakeSystemStore();
  registerActors(new ActorResolver(systems));
});

afterEach(() => {
  resetActors();
  closeLoopbackServers();
});

describe('actorMiddleware', () => {
  it("reads a verified Auth0 token's payload.sub", async () => {
    const res = await request(
      appWith({ header: {}, payload: { sub: 'auth0|abc' }, token: 't' }),
    ).get('/who');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ kind: 'person', sub: 'auth0|abc' });
  });

  it('reads the bypass and test middlewares’ auth.sub', async () => {
    const res = await request(appWith({ sub: 'dev-bypass-user' })).get('/who');
    expect(res.body).toEqual({ kind: 'person', sub: 'dev-bypass-user' });
  });

  it('resolves the provider identity and keeps the subject for attribution', async () => {
    const people = new FakePeopleStore();
    const { id: personId } = await people.create({
      name: 'Alice',
      identities: [
        { provider: 'auth0', subject: 'known' },
        { provider: 'other', subject: 'other' },
      ],
    });
    registerActors(new ActorResolver(systems, people));
    const res = await request(appWith({ sub: 'known' }))
      .get('/who')
      .expect(200);
    expect(res.body).toEqual({ kind: 'person', sub: 'known', personId });
    expect(actorId({ kind: 'person', sub: 'known', personId })).toBe('known');
    await request(appWith({ sub: 'other' }))
      .get('/who')
      .expect(403);
    registerActors(
      new ActorResolver(systems, { byIdentity: () => Promise.reject(new Error('unavailable')) }),
    );
    await request(appWith({ sub: 'known' }))
      .get('/who')
      .expect(503);
  });

  it('resolves a machine token to its registered system', async () => {
    const system = await systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId: CUSTOMER,
      createdBy: null,
    });
    const res = await request(
      appWith({ header: {}, payload: { sub: 'pm-client@clients' }, token: 't' }),
    ).get('/who');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      kind: 'system',
      systemId: system.id,
      name: 'Postmortems',
      customerId: CUSTOMER,
    });
  });

  it('refuses a machine token no active system is registered for: 403 UNKNOWN_SYSTEM', async () => {
    const res = await request(appWith({ sub: 'stranger@clients' })).get('/who');
    expect(res.status).toBe(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('UNKNOWN_SYSTEM');
  });

  it('refuses a request with no subject', async () => {
    for (const auth of [undefined, {}, { payload: {} }, { sub: '' }, { payload: { sub: 42 } }]) {
      const res = await request(appWith(auth)).get('/who');
      expect(res.status).toBe(401);
      expect((res.body as { error: { code: string } }).error.code).toBe('UNAUTHENTICATED');
    }
  });
});

describe('actorId', () => {
  it("is a person's sub, or system:<id>", () => {
    expect(actorId({ kind: 'person', sub: 'auth0|abc' })).toBe('auth0|abc');
    expect(actorId(DISPATCHER)).toBe('system:dispatcher');
  });
});
