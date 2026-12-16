// The systems guard (detailed-design-stage4.md, 11 "What a system may call"): default deny,
// `allowsSystems()`, its customer check, and what `routesOf` reports, on a router of its own.
// The api's own router is walked in `test/integration/systems.int.spec.ts`.

import express, { type RequestHandler, Router } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  registerOrgDirectory,
  resetOrgDirectory,
} from '../../../src/organization/core/ports/OrgDirectory.port.js';
import { organizationSubjectResolvers } from '../../../src/organization/core/subject-customers.js';
import {
  registerSubjectResolvers,
  resetSubjectCustomers,
} from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { errorMiddleware } from '../../../src/platform/features/middleware/errors.js';
import {
  allowsSystems,
  guardSystems,
  routesOf,
} from '../../../src/platform/features/middleware/systems.js';
import type { Actor } from '../../../src/shared/core/domain/actor.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import { closeLoopbackServers, onLoopback } from '../../_helpers/loopback.js';

const OWN = '00000000-0000-4000-8000-00000000c001';
const OTHER = '00000000-0000-4000-8000-00000000c002';
const OWN_REPOSITORY = '00000000-0000-4000-8000-00000000e001';
const OTHER_REPOSITORY = '00000000-0000-4000-8000-00000000e002';

const SYSTEM: Actor = { kind: 'system', systemId: 'sys-1', name: 'Postmortems', customerId: OWN };
const PERSON: Actor = { kind: 'person', sub: 'auth0|alice' };

const ok: RequestHandler = (_req, res) => {
  res.json({ ok: true });
};

function routerOf(): Router {
  const router = Router();
  router.get('/closed', ok);
  router.post('/closed', express.json(), ok);
  router.get('/open', allowsSystems(), ok);
  router.post('/open', allowsSystems(), ok);
  router.get(
    '/areas',
    allowsSystems({
      repositories: (req) =>
        ((req.query as { repositoryIds?: string }).repositoryIds ?? '')
          .split(',')
          .filter((id) => id !== ''),
    }),
    ok,
  );
  const nested = Router();
  nested.delete('/:id', ok);
  router.use('/nested', nested);
  return router;
}

function appFor(actor: Actor, router: Router) {
  const setActor: RequestHandler = (req, _res, next) => {
    (req as unknown as { actor: Actor }).actor = actor;
    next();
  };
  const app = express();
  app.use(express.json(), setActor);
  app.use('/api', router);
  app.use(errorMiddleware);
  // Bound to 127.0.0.1 before supertest sees it (test/_helpers/loopback.ts).
  return onLoopback(app);
}

function codeOf(res: request.Response): string {
  return (res.body as { error: { code: string } }).error.code;
}

beforeEach(() => {
  // The repositories' customers are read through `SubjectCustomers` (12-authorize-by-permissions,
  // B2), over the org directory each case registers.
  registerSubjectResolvers(organizationSubjectResolvers());
});

afterEach(() => {
  closeLoopbackServers();
  resetSubjectCustomers();
});

describe('guardSystems', () => {
  let router: Router;

  beforeEach(() => {
    registerOrgDirectory(
      new FakeOrgDirectory({
        clients: [],
        customers: [],
        products: [
          {
            id: 'p1',
            customerId: OWN,
            name: 'Own',
            projects: [{ id: 'pr1', productId: 'p1', name: 'Own' }],
          },
          {
            id: 'p2',
            customerId: OTHER,
            name: 'Other',
            projects: [{ id: 'pr2', productId: 'p2', name: 'Other' }],
          },
        ],
        repositories: [
          { id: OWN_REPOSITORY, projectId: 'pr1', name: 'own', defaultBranch: 'main' },
          { id: OTHER_REPOSITORY, projectId: 'pr2', name: 'other', defaultBranch: 'main' },
        ],
      }),
    );
    router = guardSystems(routerOf());
  });

  afterEach(() => {
    resetOrgDirectory();
  });

  it('refuses a system on every route that does not allow systems, nested ones included', async () => {
    const app = appFor(SYSTEM, router);
    for (const res of [
      await request(app).get('/api/closed'),
      await request(app).post('/api/closed').send({ customerId: OWN }),
      await request(app).delete('/api/nested/x'),
    ]) {
      expect(res.status).toBe(403);
      expect(codeOf(res)).toBe('SYSTEM_NOT_ALLOWED');
    }
  });

  it('lets a person through every route, whatever customer it names', async () => {
    const app = appFor(PERSON, router);
    expect((await request(app).get('/api/closed')).status).toBe(200);
    expect((await request(app).delete('/api/nested/x')).status).toBe(200);
    expect((await request(app).get(`/api/open?customerId=${OTHER}`)).status).toBe(200);
    expect((await request(app).get('/api/open')).status).toBe(200);
  });

  it('lets a system through a route that allows systems, for its own customer only', async () => {
    const app = appFor(SYSTEM, router);
    expect((await request(app).get(`/api/open?customerId=${OWN}`)).status).toBe(200);
    expect((await request(app).post('/api/open').send({ customerId: OWN })).status).toBe(200);

    for (const res of [
      await request(app).get(`/api/open?customerId=${OTHER}`),
      await request(app).post('/api/open').send({ customerId: OTHER }),
      // Naming no customer is not naming its own.
      await request(app).get('/api/open'),
      // Its own in the query and another in the body.
      await request(app).post(`/api/open?customerId=${OWN}`).send({ customerId: OTHER }),
    ]) {
      expect(res.status).toBe(403);
      expect(codeOf(res)).toBe('OUTSIDE_CUSTOMER');
    }
  });

  it("checks each repository a route names against the system's customer", async () => {
    const app = appFor(SYSTEM, router);
    expect((await request(app).get(`/api/areas?repositoryIds=${OWN_REPOSITORY}`)).status).toBe(200);
    for (const ids of [
      OTHER_REPOSITORY,
      `${OWN_REPOSITORY},${OTHER_REPOSITORY}`,
      '00000000-0000-4000-8000-00000000dead',
    ]) {
      const res = await request(app).get(`/api/areas?repositoryIds=${ids}`);
      expect(res.status).toBe(403);
      expect(codeOf(res)).toBe('OUTSIDE_CUSTOMER');
    }
  });

  it('reports each route as allowing or refusing systems, and guards once', async () => {
    guardSystems(router);
    const routes = routesOf(router).map((route) => ({
      path: route.path,
      methods: route.methods,
      allowsSystems: route.allowsSystems,
      refusesSystems: route.refusesSystems,
    }));
    expect(routes).toEqual([
      { path: '/closed', methods: ['get'], allowsSystems: false, refusesSystems: true },
      { path: '/closed', methods: ['post'], allowsSystems: false, refusesSystems: true },
      { path: '/open', methods: ['get'], allowsSystems: true, refusesSystems: false },
      { path: '/open', methods: ['post'], allowsSystems: true, refusesSystems: false },
      { path: '/areas', methods: ['get'], allowsSystems: true, refusesSystems: false },
      { path: '/:id', methods: ['delete'], allowsSystems: false, refusesSystems: true },
    ]);
    // Guarded twice, a person still reaches it: nothing was wrapped twice into a refusal.
    expect((await request(appFor(PERSON, router)).post('/api/closed')).status).toBe(200);
  });

  it('reports an unguarded route as neither', () => {
    const bare = Router();
    bare.get('/', (_req, res) => {
      res.end();
    });
    expect(routesOf(bare)).toMatchObject([
      { path: '/', allowsSystems: false, refusesSystems: false },
    ]);
  });
});
