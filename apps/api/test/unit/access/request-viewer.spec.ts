import express, { type RequestHandler } from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants, resetGrants } from '../../../src/organization/core/ports/Grants.port.js';
import { errorMiddleware } from '../../../src/platform/features/middleware/errors.js';
import { guardPeople } from '../../../src/platform/features/middleware/people.js';
import { allowsSystems } from '../../../src/platform/features/middleware/systems.js';
import { viewerOf } from '../../../src/platform/features/middleware/viewer.js';
import type { Actor } from '../../../src/shared/core/domain/actor.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const OWN = '00000000-0000-4000-8000-00000000c001';
const OTHER = '00000000-0000-4000-8000-00000000c002';

const shows: RequestHandler = (_req, res) => {
  const viewer = viewerOf(res);
  res.json({
    kind: viewer.kind,
    sub: viewer.sub,
    places: viewer.restrictedTo() ?? 'everything',
    restricted: viewer.isRestricted(),
  });
};

function appFor(actor: Actor) {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { actor });
    next();
  });
  app.get('/open', allowsSystems(), shows);
  app.get('/ops', allowsSystems({ operations: true }), shows);
  app.get('/in-flight', guardPeople('/in-flight/', false, shows));
  app.get('/bare', shows);
  app.use(errorMiddleware);
  return onLoopback(app);
}

afterEach(() => {
  closeLoopbackServers();
  resetGrants();
});

describe('the viewer of a request', () => {
  it('a system gets its customer as its scope, only after its customer check', async () => {
    const app = appFor({ kind: 'system', systemId: 's1', name: 'Bot', customerId: OWN });
    const own = await request(app).get('/open').query({ customerId: OWN }).expect(200);
    expect(own.body).toEqual({
      kind: 'system',
      sub: null,
      places: [{ kind: 'customer', id: OWN }],
      restricted: false,
    });
    await request(app).get('/open').query({ customerId: OTHER }).expect(403);
    await request(app).get('/ops').expect(403);
  });

  it('an operations system sees everything on an operations route', async () => {
    const app = appFor({ kind: 'system', systemId: 's2', name: 'Ops', customerId: null });
    const res = await request(app).get('/ops').expect(200);
    expect(res.body).toMatchObject({ kind: 'system', places: 'everything' });
  });

  it('a person gets their current grants as their scope', async () => {
    const grants = new FakeGrants().grant('ada', 'viewer', { kind: 'project', id: 'p1' });
    registerGrants(grants);
    const app = appFor({ kind: 'person', sub: 'ada' });
    const seen = await request(app).get('/in-flight').query({ customerId: OWN }).expect(200);
    expect(seen.body).toEqual({
      kind: 'person',
      sub: 'ada',
      places: [{ kind: 'project', id: 'p1' }],
      restricted: true,
    });
    grants.revokeAll('ada');
    await request(app).get('/in-flight').query({ customerId: OWN }).expect(403);
  });

  it('a handler with no identity is denied', async () => {
    const app = appFor({ kind: 'person', sub: 'ada' });
    const res = await request(app).get('/bare').expect(403);
    expect((res.body as { error: { code: string } }).error.code).toBe('FORBIDDEN');
  });
});
