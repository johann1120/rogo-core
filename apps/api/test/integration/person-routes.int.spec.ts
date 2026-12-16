import express, { Router } from 'express';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import {
  registerStepIns,
  resetStepIns,
} from '../../src/change-requests/core/ports/StepIns.port.js';
import { env } from '../../src/env.js';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';
import { registerSubjectResolvers } from '../../src/platform/core/ports/SubjectCustomers.port.js';
import { authBypassMiddleware } from '../../src/platform/features/middleware/authBypass.js';
import { errorMiddleware } from '../../src/platform/features/middleware/errors.js';
import { guardPeople } from '../../src/platform/features/middleware/people.js';
import { routeAccess } from '../../src/platform/features/middleware/route-access.js';
import { guardSystems, routesOf } from '../../src/platform/features/middleware/systems.js';
import { buildExpressApp } from '../../src/server.js';
import { onLoopback } from '../_helpers/loopback.js';
import { TestStepIns } from '../_helpers/store-records.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
afterEach(resetStepIns);

function mounted(mode: 'production' | 'development', people: FakePeopleStore) {
  const original = env.NODE_ENV;
  const mounts = vi.spyOn(Router.prototype as Router, 'use');
  try {
    env.NODE_ENV = mode;
    const { app, store } = buildTestApp(people);
    const paths = new Map<unknown, string>();
    for (const args of mounts.mock.calls as unknown[][]) {
      const [prefix, ...handlers] = args;
      if (typeof prefix !== 'string') continue;
      for (const handler of handlers) paths.set(handler, prefix);
    }
    const [root] = app.listeners('request') as unknown as { router: Router }[];
    if (!root) throw new Error('Missing Express listener');
    function descend(router: unknown, base: string) {
      paths.set(router, base);
      for (const layer of (router as { stack: { handle: { stack?: unknown } }[] }).stack) {
        if (layer.handle.stack) descend(layer.handle, base + (paths.get(layer.handle) ?? ''));
      }
    }
    descend(root.router, '');
    const rows = routesOf(root.router).flatMap((route) => {
      const path = (paths.get(route.router) ?? '') + route.path;
      return route.methods.map((method) => ({ method, path, people: route.people }));
    });
    return { app, rows, store };
  } finally {
    mounts.mockRestore();
    env.NODE_ENV = original;
  }
}

const id = '00000000-0000-4000-8000-000000001111';
const methods = ['get', 'post', 'patch', 'put', 'delete'] as const;

it.each([
  'production',
  'development',
] as const)('pins the operator response on every %s mount', async (mode) => {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  const { app, rows } = mounted(mode, people);
  expect(rows.some((row) => row.path.startsWith('/api/dev/bench/'))).toBe(mode === 'development');
  const statuses: string[] = [];
  for (const row of rows) {
    const method = methods.find((entry) => entry === row.method);
    if (!method) throw new Error(row.method);
    const path = row.path.replaceAll(/:\w+/g, id);
    const call = request(app)[row.method as typeof method](path).set('x-test-user', 'operator');
    if (method !== 'get') call.send({});
    const result = await call.timeout(3000);
    statuses.push([method, row.path, result.status].join(' '));
  }
  expect(statuses.length).toBeGreaterThan(200);
  expect(statuses).toMatchSnapshot();
});

it('keeps the bypass operator and refuses an unknown machine before the route', async () => {
  buildTestApp();
  registerGrants(new FakeGrants().grant('dev-bypass-user', 'super_admin', '*'));
  const app = onLoopback(buildExpressApp({ authMiddleware: authBypassMiddleware }));
  await request(app).get('/api/clients').expect(200);
  await request(app).get('/api/clients').set('x-rogo-dev-system', 'unknown').expect(403);
});

const outsideApi = new Set([
  'post /api/github/webhook',
  'get /livez',
  'get /health',
  'get /api/debug/agent-trace/:id/turns',
  'get /api/debug/agent-trace/:id/activities/:activityRecordId/turns',
  'get /api/debug/agent-trace/:id/export',
]);
it.each([
  'production',
  'development',
] as const)('requires an explicit permission for every %s route', (mode) => {
  const { rows } = mounted(mode, new FakePeopleStore());
  for (const { method, path, people } of rows) {
    const key = method + ' ' + path;
    if (outsideApi.has(key)) continue;
    const apiPath = path.slice(4);
    if (!apiPath.startsWith('/dev/bench/')) expect(people?.path, key).toBe(apiPath);
    expect(routeAccess(method, apiPath, people?.frozen), key).toBeDefined();
  }
});
it('denies undeclared operations even for an operator', async () => {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  buildTestApp(people);
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { actor: { kind: 'person', sub: 'operator' } });
    next();
  });
  const router = Router();
  const effect = vi.fn();
  router.post('/new', (_req, res) => {
    effect();
    res.end();
  });
  app.use(guardSystems(router, guardPeople));
  app.use(errorMiddleware);
  await request(onLoopback(app)).post('/new').expect(403);
  expect(effect).not.toHaveBeenCalled();
});

it('admits a stored operator to the handler of every declared operation before input validation', async () => {
  const store = new FakePeopleStore();
  await store.bootstrap(['operator']);
  const { rows } = mounted('development', store);
  const app = express();
  const operator = { kind: 'person', sub: 'operator' };
  app.use((req, _res, next) => {
    Object.assign(req, { actor: operator });
    next();
  });
  const probes = rows.filter((row) => !outsideApi.has(row.method + ' ' + row.path));
  for (const [index, row] of probes.entries()) {
    app.all(
      `/probe/${index}`,
      guardPeople(row.path.slice(4), row.people?.frozen ?? false, (_req, res) => {
        res.sendStatus(204);
      }),
    );
  }
  app.use(errorMiddleware);
  const server = onLoopback(app);
  for (const [index, row] of probes.entries()) {
    const method = methods.find((m) => m === row.method);
    if (!method) throw new Error(row.method);
    const probe = request(server)[row.method as typeof method];
    await probe(`/probe/${index}`).expect(204);
  }
});
const absent = () => Promise.resolve(null);
const levels = ['customer', 'product', 'project'] as const;
const subjects = ['operator', ...levels, 'other', 'none', 'offline'];
async function matrixPeople() {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  for (const sub of subjects.slice(1)) {
    const person = await people.create({
      name: sub,
      identities: [{ provider: 'auth0', subject: sub }],
    });
    for (const level of levels) {
      if (sub === level)
        await people.give(person.id, 'viewer', { kind: level, id: TEST_IDS[`${level}Id`] });
    }
    if (sub === 'other') await people.give(person.id, 'viewer', { kind: 'customer', id });
    if (sub === 'offline') {
      const grants = people.grantsFor.bind(people);
      vi.spyOn(people, 'grantsFor').mockImplementation((key) =>
        key === person.id ? Promise.reject(new Error('offline')) : grants(key),
      );
    }
  }
  return people;
}
it('pins each route for operator, customer, product, project, other customer, no grant and unreadable grants', async () => {
  const { app, rows, store } = mounted('development', await matrixPeople());
  registerStepIns(new TestStepIns(store));
  registerSubjectResolvers({ retrospectiveId: absent, analysisId: absent, findingId: absent });
  const matrix: string[] = [];
  for (const row of rows) {
    const method = methods.find((m) => m === row.method);
    if (!method) throw new Error(row.method);
    const path = row.path.replaceAll(/:\w+/g, id);
    const statuses = await Promise.all(
      subjects.map(async (sub) => {
        const call = request(app)[row.method as typeof method](path).set('x-test-user', sub);
        if (method !== 'get') call.send({});
        const result = await call.timeout(3000);
        return result.status;
      }),
    );
    const key = row.method + ' ' + row.path;
    if (!outsideApi.has(key)) {
      expect.soft(statuses.at(-1), key).toBe(503);
      expect.soft(statuses.at(-2), key).toBeOneOf([403, 404]);
    }
    matrix.push(key + ' | ' + statuses.join(' '));
  }
  expect(matrix).toHaveLength(rows.length);
  expect(matrix).toMatchSnapshot();
}, 30_000);
