// Work items created by a system (_plans/initiatives-and-epics/detailed-design-stage4.md, 11),
// against the fakes. An `x-test-user` ending `@clients` is an Auth0 machine token: it resolves
// through the real resolver over the harness's systems.
//
// - every route of the api refuses a system unless it declares `allowsSystems()`: the spec
//   walks the mounted router and fails on a route that neither allows nor refuses one, or that
//   allows one without being on the list checked here
// - a system creates a Request, a Bug or Tech debt in its customer, with the customer's client;
//   it is refused in another customer and on any other route; it lists and reads every work item
//   of its customer (_plans/cr-retro/improvement-bot.md, 3.2)
// - the list says who created each work item and filters by it; the pane reads it too
// - the Systems page's routes: list, add, edit, deactivate, a person's only

import type { RequestHandler, Router } from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentInterfaceRouter } from '../../src/change-requests/features/agent-interface/mcp.routes.js';
import { functionalAreasRouter } from '../../src/governance/features/functional-areas/functional-areas.routes.js';
import type { StoredSystem } from '../../src/organization/core/identity/ports/SystemStore.port.js';
import { actorMiddleware } from '../../src/platform/features/middleware/actor.js';
import { type GuardedRoute, routesOf } from '../../src/platform/features/middleware/systems.js';
import { botToolsRouter } from '../../src/run-insights/features/bot-tools/mcp.routes.js';
import { runAnalysisRouter } from '../../src/run-insights/features/run-analysis/run-analysis.routes.js';
import { crRunAuditRouter } from '../../src/run-insights/features/run-audit/run-audit.routes.js';
import {
  runFindingsRouter,
  runRetrospectivesRouter,
} from '../../src/run-insights/features/run-retrospectives/run-retrospectives.routes.js';
import { buildExpressApp } from '../../src/server.js';
import { workAgentInterfaceRouter } from '../../src/work-tracking/features/agent-interface/mcp.routes.js';
import { choicesRouter } from '../../src/work-tracking/features/work-items/choices.routes.js';
import { workItemsRouter } from '../../src/work-tracking/features/work-items/work-items.routes.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';
const OTHER_CLIENT = '00000000-0000-4000-8000-00000000bb02';
const SYSTEM_TOKEN = 'pm-client@clients';
const PERSON = 'ops@example.com';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

function codeOf(res: request.Response): string {
  return (res.body as { error: { code: string } }).error.code;
}

const asSystem = (token = SYSTEM_TOKEN) => ({ 'x-test-user': token });

// Auth is the harness's to stand in for; the walk only reads what is mounted after it.
const noAuth: RequestHandler = (_req, _res, next) => {
  next();
};

const routeName = (route: GuardedRoute) => `${route.methods.join(',')} ${route.path}`;

// The routes a system may call, each checked below. A route that allows systems and is not
// here fails the walk: add it here with its own test first.
const ALLOWED: { router: Router; path: string; method: string }[] = [
  { router: workItemsRouter, path: '/', method: 'post' },
  { router: workItemsRouter, path: '/:id', method: 'get' },
  { router: choicesRouter, path: '/', method: 'get' },
  { router: functionalAreasRouter, path: '/', method: 'get' },
  // The list of its customer's work items, any author (improvement-bot, 3.2).
  { router: workItemsRouter, path: '/', method: 'get' },
  // A question about a CR's run and its answer (run-analysis-service 8.1); their refusals are in
  // run-analysis.int.spec.ts.
  { router: runAnalysisRouter, path: '/:crId/questions', method: 'post' },
  { router: runAnalysisRouter, path: '/questions/:analysisId', method: 'get' },
  // The bots' run retrospective routes (run-retrospective-service, Phase 8): the feed, a
  // retrospective, a follow-up question and a proposal; their refusals are in
  // run-retrospectives.int.spec.ts.
  { router: runRetrospectivesRouter, path: '/', method: 'get' },
  { router: runRetrospectivesRouter, path: '/:retroId', method: 'get' },
  { router: runRetrospectivesRouter, path: '/:retroId/follow-ups', method: 'post' },
  { router: runFindingsRouter, path: '/:findingId/proposals', method: 'post' },
  // A bot runs a retrospective, and records a person's decision it was told (improvement-bot,
  // 3.1, 3.3); their refusals are in bot-decisions.int.spec.ts.
  { router: runRetrospectivesRouter, path: '/', method: 'post' },
  { router: runFindingsRouter, path: '/:findingId/decisions', method: 'post' },
  // The bots' toolset (improvement-bot, phase 4): each tool checks its call as its route does;
  // bot-tools.int.spec.ts lists every tool and its refusals.
  { router: botToolsRouter, path: '/', method: 'post' },
  // The ops toolset (hermes-bot-platform, 4.1): an operations System only; ops-tools.int.spec.ts
  // lists every tool and its refusals.
  { router: botToolsRouter, path: '/ops', method: 'post' },
  // The change request agent interface (change-request-agent-interface, 1.2): an operations
  // System only; agent-interface.int.spec.ts lists every tool and its refusals.
  { router: agentInterfaceRouter, path: '/mcp', method: 'post' },
  // The work tracking agent interface (work-tracking-agent-interface, 2.2): an operations System
  // only; work-agent-interface.int.spec.ts lists every tool and its refusals.
  { router: workAgentInterfaceRouter, path: '/mcp', method: 'post' },
  // A CR's run audit (run-audit-service 5.1); its refusals are in run-audit.int.spec.ts.
  { router: crRunAuditRouter, path: '/', method: 'get' },
];

// The routes a system could reach before the CR retrospective plan
// (_plans/cr-retro/detailed-design.md, step 0.0). The list above may only grow past these.
const BASELINE_ALLOWED: { router: Router; path: string; method: string }[] = [
  { router: workItemsRouter, path: '/', method: 'post' },
  { router: workItemsRouter, path: '/:id', method: 'get' },
  { router: choicesRouter, path: '/', method: 'get' },
  { router: functionalAreasRouter, path: '/', method: 'get' },
];

describe('the api refuses a system by default', () => {
  it('every mounted route after auth allows systems (and is on the list) or refuses them', () => {
    const app = buildExpressApp({ authMiddleware: noAuth }) as unknown as {
      router: { stack: { handle: unknown }[] };
    };
    const stack = app.router.stack;
    const afterActor = stack.findIndex((layer) => layer.handle === actorMiddleware);
    expect(afterActor).toBeGreaterThan(0);
    const routes = routesOf({ stack: stack.slice(afterActor + 1) });
    // The api is there: well over a hundred routes.
    expect(routes.length).toBeGreaterThan(100);

    const neither = routes.filter((route) => !route.allowsSystems && !route.refusesSystems);
    expect(neither.map((route) => routeName(route))).toEqual([]);
    const unchecked = routes.filter(
      (route) =>
        route.allowsSystems &&
        !ALLOWED.some(
          (allowed) =>
            allowed.router === route.router &&
            allowed.path === route.path &&
            route.methods.length === 1 &&
            route.methods[0] === allowed.method,
        ),
    );
    expect(unchecked.map((route) => routeName(route))).toEqual([]);
    expect(routes.filter((route) => route.allowsSystems)).toHaveLength(ALLOWED.length);
  });

  it('the allowed list only grows past the baseline', () => {
    expect(ALLOWED).toEqual(expect.arrayContaining(BASELINE_ALLOWED));
  });
});

describe('work items created by a system', () => {
  let h: TestHarness;
  let clientId: string;
  let customerId: string;
  let projectId: string;
  let repositoryId: string;
  let system: StoredSystem;

  const bug = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'bug',
    customerId,
    title: 'Checkout 500s after the deploy',
    description: 'The postmortem found checkout failing for 12 minutes.',
    expected: 'Checkout succeeds',
    projectIds: [projectId],
    ...overrides,
  });

  const fileAsSystem = (body: Record<string, unknown>, token = SYSTEM_TOKEN) =>
    request(h.app).post('/api/work-items').set(asSystem(token)).send(body);

  const fileAsPerson = (body: Record<string, unknown>) =>
    request(h.app)
      .post('/api/work-items')
      .set('x-test-user', PERSON)
      .send({ clientId, ...body });

  beforeEach(async () => {
    h = buildTestApp();
    const customer = first(h.store.customers.values());
    customerId = customer.id;
    clientId = customer.clientId;
    projectId = first(h.store.projects.keys());
    repositoryId = first(h.store.repositories.keys());
    h.store.branchFiles.set(
      `${repositoryId}:develop`,
      new Map([['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Everything.\n']]),
    );
    system = await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: PERSON,
    });
  });

  afterEach(() => {
    resetAllPorts();
  });

  it("creates a Bug in its customer, with the customer's client, marked as its own", async () => {
    // No client in the body: a system names only its customer.
    const res = await fileAsSystem(bug());
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      kind: 'bug',
      displayNumber: 'B-1',
      clientId,
      customerId,
      createdBy: { kind: 'system', name: 'Postmortems' },
    });
    // A client it names is not taken: the customer's is.
    const named = await fileAsSystem(bug({ clientId: OTHER_CLIENT }));
    expect(named.status).toBe(201);
    expect(named.body.data.clientId).toBe(clientId);
    // What it created records the system.
    const [stored] = [...h.workItems.items.values()];
    expect(stored?.createdBy).toEqual({ kind: 'system', systemId: system.id });
  });

  it('files a Request and Tech debt too, with the same validation as a person', async () => {
    expect((await fileAsSystem({ ...bug(), kind: 'request', expected: undefined })).status).toBe(
      201,
    );
    expect(
      (await fileAsSystem({ ...bug(), kind: 'tech_debt', cost: 'Pages at night' })).status,
    ).toBe(201);
    const invalid = await fileAsSystem(bug({ title: ' ', expected: '' }));
    expect(invalid.status).toBe(422);
    const fields = invalid.body.error.details.problems.map((p: { field: string }) => p.field);
    expect(fields).toEqual(expect.arrayContaining(['title', 'expected']));
  });

  it('is refused an Initiative or an Epic', async () => {
    for (const body of [
      { ...bug(), kind: 'epic', projectIds: [projectId], expected: undefined },
      { ...bug(), kind: 'initiative', projectIds: [], expected: undefined },
    ]) {
      const res = await fileAsSystem(body);
      expect(res.status).toBe(403);
      expect(codeOf(res)).toBe('SYSTEM_NOT_ALLOWED');
    }
    expect(h.workItems.items.size).toBe(0);
  });

  it('is refused in another customer, on every route it may call', async () => {
    const outside = [
      await fileAsSystem(bug({ customerId: OTHER_CUSTOMER })),
      await request(h.app)
        .get('/api/work-items/choices')
        .query({ customerId: OTHER_CUSTOMER })
        .set(asSystem()),
      await request(h.app)
        .get('/api/functional-areas')
        .query({ repositoryIds: '00000000-0000-4000-8000-00000000dead' })
        .set(asSystem()),
    ];
    const own = await fileAsSystem(bug());
    outside.push(
      await request(h.app)
        .get(`/api/work-items/${String(own.body.data.id)}`)
        .query({ customerId: OTHER_CUSTOMER })
        .set(asSystem()),
    );
    for (const res of outside) {
      expect(res.status).toBe(403);
      expect(codeOf(res)).toBe('OUTSIDE_CUSTOMER');
    }
  });

  it('reads the choices and the functional areas of its own customer', async () => {
    await fileAsPerson({
      kind: 'initiative',
      customerId,
      title: 'Faster checkout',
      description: 'Checkout under a second.',
    });
    const choices = await request(h.app)
      .get('/api/work-items/choices')
      .query({ customerId })
      .set(asSystem());
    expect(choices.status).toBe(200);
    expect(choices.body.data.products.length).toBeGreaterThan(0);
    // An Initiative by its number and title, and nothing of who wrote it.
    expect(choices.body.data.initiatives).toEqual([
      expect.objectContaining({ displayNumber: 'I-1', title: 'Faster checkout' }),
    ]);
    expect(choices.body.data.initiatives[0]).not.toHaveProperty('createdBy');
    const areas = await request(h.app)
      .get('/api/functional-areas')
      .query({ repositoryIds: repositoryId })
      .set(asSystem());
    expect(areas.status).toBe(200);
    expect(areas.body.data.repositories[0].areas[0].id).toBe('app');
  });

  it('is refused on any other route', async () => {
    const theirs = await fileAsSystem(bug());
    const id = String(theirs.body.data.id);
    const refused = [
      await request(h.app)
        .patch(`/api/work-items/${id}`)
        .set(asSystem())
        .send({ ...bug({ clientId }), updatedAt: theirs.body.data.updatedAt }),
      await request(h.app).delete(`/api/work-items/${id}`).query({ customerId }).set(asSystem()),
      await request(h.app)
        .get('/api/work-items/by-number/B-1')
        .query({ customerId })
        .set(asSystem()),
      await request(h.app).post('/api/work-items/aids/similar-work').set(asSystem()).send(bug()),
      await request(h.app).get('/api/tenants').set(asSystem()),
      await request(h.app).get('/api/change-requests').set(asSystem()),
      await request(h.app).get('/api/in-flight').query({ customerId }).set(asSystem()),
      await request(h.app).get('/api/dispatch').query({ customerId }).set(asSystem()),
      await request(h.app).get('/api/systems').set(asSystem()),
    ];
    for (const res of refused) {
      expect(res.status).toBe(403);
      expect(codeOf(res)).toBe('SYSTEM_NOT_ALLOWED');
    }
  });

  // _plans/cr-retro/improvement-bot.md, 3.2: a bot that files cannot avoid duplicates otherwise.
  it('reads every work item of its own customer, whoever filed it', async () => {
    const own = await fileAsSystem(bug());
    const persons = await fileAsPerson(bug({ title: 'Filed by hand' }));
    const read = (id: string) =>
      request(h.app).get(`/api/work-items/${id}`).query({ customerId }).set(asSystem());
    const mine = await read(String(own.body.data.id));
    expect(mine.status).toBe(200);
    expect(mine.body.data.createdBy).toEqual({ kind: 'system', name: 'Postmortems' });
    const byHand = await read(String(persons.body.data.id));
    expect(byHand.status).toBe(200);
    expect(byHand.body.data.title).toBe('Filed by hand');

    // Another system of the same customer reads the first one's too.
    await h.systems.add({
      name: 'Alerts',
      auth0ClientId: 'alerts-client',
      customerId,
      createdBy: PERSON,
    });
    const other = await request(h.app)
      .get(`/api/work-items/${String(own.body.data.id)}`)
      .query({ customerId })
      .set(asSystem('alerts-client@clients'));
    expect(other.status).toBe(200);
    const list = await request(h.app).get('/api/work-items').query({ customerId }).set(asSystem());
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(2);
  });

  it('refuses a machine token no active system is registered for', async () => {
    const unknown = await fileAsSystem(bug(), 'stranger@clients');
    expect(unknown.status).toBe(403);
    expect(codeOf(unknown)).toBe('UNKNOWN_SYSTEM');

    await h.systems.update(system.id, { active: false });
    const deactivated = await fileAsSystem(bug());
    expect(deactivated.status).toBe(403);
    expect(codeOf(deactivated)).toBe('UNKNOWN_SYSTEM');
  });

  it('the list says who created each work item, and filters by it', async () => {
    const bySystem = await fileAsSystem(bug());
    const byPerson = await fileAsPerson(bug({ title: 'Filed by hand' }));
    const list = (query: Record<string, string> = {}) =>
      request(h.app)
        .get('/api/work-items')
        .query({ customerId, ...query })
        .set('x-test-user', PERSON);

    const all = await list();
    expect(all.status).toBe(200);
    const createdBy = Object.fromEntries(
      (all.body.data as { id: string; createdBy: unknown }[]).map((row) => [row.id, row.createdBy]),
    );
    expect(createdBy).toEqual({
      [bySystem.body.data.id as string]: { kind: 'system', name: 'Postmortems' },
      [byPerson.body.data.id as string]: { kind: 'person', name: PERSON },
    });
    // The Created by menu: People, then each system, counted, and named.
    expect(all.body.counts.createdBy).toEqual({ people: 1, [system.id]: 1 });
    expect(all.body.names.systems).toEqual({ [system.id]: { name: 'Postmortems' } });

    const people = await list({ createdBy: 'people' });
    expect(people.body.data.map((row: { id: string }) => row.id)).toEqual([byPerson.body.data.id]);
    const postmortems = await list({ createdBy: system.id });
    expect(postmortems.body.data.map((row: { id: string }) => row.id)).toEqual([
      bySystem.body.data.id,
    ]);
    // The counts stay over every work item, whatever is filtered.
    expect(postmortems.body.counts.createdBy).toEqual({ people: 1, [system.id]: 1 });

    // The pane reads it on the work item.
    const pane = await request(h.app)
      .get(`/api/work-items/${String(bySystem.body.data.id)}`)
      .query({ customerId })
      .set('x-test-user', PERSON);
    expect(pane.body.data.createdBy).toEqual({ kind: 'system', name: 'Postmortems' });
  });
});

describe('/api/systems', () => {
  let h: TestHarness;
  let customerId: string;

  const asPerson = { 'x-test-user': PERSON };

  beforeEach(() => {
    h = buildTestApp();
    customerId = first(h.store.customers.keys());
    h.systems.put({
      id: '00000000-0000-4000-8000-000000000301',
      name: 'Dispatcher',
      auth0ClientId: null,
      customerId: null,
      builtIn: true,
      active: true,
      createdBy: 'seed',
      createdAt: new Date(),
    });
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('adds, lists, edits and deactivates a system; Rogo’s own is listed first', async () => {
    const added = await request(h.app)
      .post('/api/systems')
      .set(asPerson)
      .send({ name: 'Postmortems', auth0ClientId: 'pm-client', customerId });
    expect(added.status).toBe(201);
    expect(added.body.data).toMatchObject({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      builtIn: false,
      active: true,
      createdBy: PERSON,
    });
    const id = String(added.body.data.id);

    const listed = await request(h.app).get('/api/systems').set(asPerson);
    expect(listed.body.data.map((s: { name: string }) => s.name)).toEqual([
      'Dispatcher',
      'Postmortems',
    ]);

    const renamed = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ name: 'Incident reviews' });
    expect(renamed.body.data.name).toBe('Incident reviews');

    const off = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ active: false });
    expect(off.body.data.active).toBe(false);
    const refused = await request(h.app)
      .get('/api/work-items/choices')
      .query({ customerId })
      .set('x-test-user', 'pm-client@clients');
    expect(codeOf(refused)).toBe('UNKNOWN_SYSTEM');
  });

  it('refuses a taken client id, an unknown customer, and an edit of Rogo’s own', async () => {
    await request(h.app)
      .post('/api/systems')
      .set(asPerson)
      .send({ name: 'Postmortems', auth0ClientId: 'pm-client', customerId });
    const taken = await request(h.app)
      .post('/api/systems')
      .set(asPerson)
      .send({ name: 'Alerts', auth0ClientId: 'pm-client', customerId });
    expect(taken.status).toBe(409);
    expect(codeOf(taken)).toBe('CLIENT_ID_TAKEN');

    const unknown = await request(h.app)
      .post('/api/systems')
      .set(asPerson)
      .send({ name: 'Alerts', auth0ClientId: 'alerts', customerId: OTHER_CUSTOMER });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.details.problems[0].field).toBe('customerId');

    const machine = await request(h.app)
      .post('/api/systems')
      .set(asPerson)
      .send({ name: 'Alerts', auth0ClientId: 'alerts@clients', customerId });
    expect(machine.status).toBe(400);

    const builtIn = await request(h.app)
      .patch('/api/systems/00000000-0000-4000-8000-000000000301')
      .set(asPerson)
      .send({ active: false });
    expect(builtIn.status).toBe(409);
    expect(codeOf(builtIn)).toBe('BUILT_IN');
  });

  it('registers an operations System — a client id, no customer — which no customer route serves', async () => {
    const added = await request(h.app)
      .post('/api/systems')
      .set(asPerson)
      .send({ name: 'Rogo ops bots', auth0ClientId: 'ops-client', customerId: null });
    expect(added.status).toBe(201);
    expect(added.body.data).toMatchObject({ customerId: null, builtIn: false, active: true });

    const choices = await request(h.app)
      .get('/api/work-items/choices')
      .query({ customerId })
      .set('x-test-user', 'ops-client@clients');
    expect(choices.status).toBe(403);
    expect(codeOf(choices)).toBe('OUTSIDE_CUSTOMER');
    const items = await request(h.app)
      .get('/api/work-items')
      .set('x-test-user', 'ops-client@clients');
    expect(items.status).toBe(403);

    // A person can move it to a customer and back.
    const id = String(added.body.data.id);
    const moved = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ customerId });
    expect(moved.body.data.customerId).toBe(customerId);
    const back = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ customerId: null });
    expect(back.body.data.customerId).toBeNull();
  });

  it('sets where an operations System’s proposals go, and refuses it on a System of a customer', async () => {
    const ops = await request(h.app).post('/api/systems').set(asPerson).send({
      name: 'Rogo ops bots',
      auth0ClientId: 'ops-client',
      customerId: null,
      proposesForCustomerId: customerId,
    });
    expect(ops.status).toBe(201);
    expect(ops.body.data).toMatchObject({ customerId: null, proposesForCustomerId: customerId });
    const id = String(ops.body.data.id);

    const cleared = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ proposesForCustomerId: null });
    expect(cleared.body.data.proposesForCustomerId).toBeNull();
    const set = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ proposesForCustomerId: customerId });
    expect(set.body.data.proposesForCustomerId).toBe(customerId);
    const unknown = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ proposesForCustomerId: OTHER_CUSTOMER });
    expect(unknown.status).toBe(422);
    expect(unknown.body.error.details.problems[0].field).toBe('customerId');

    // Moving it to a customer while it names a proposals customer is refused; clearing both is not.
    const moved = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ customerId });
    expect(moved.status).toBe(422);
    expect(moved.body.error.details.problems[0].field).toBe('proposesForCustomerId');
    const movedClean = await request(h.app)
      .patch(`/api/systems/${id}`)
      .set(asPerson)
      .send({ customerId, proposesForCustomerId: null });
    expect(movedClean.body.data).toMatchObject({ customerId, proposesForCustomerId: null });

    const customers = await request(h.app).post('/api/systems').set(asPerson).send({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      proposesForCustomerId: customerId,
    });
    expect(customers.status).toBe(422);
    expect(customers.body.error.details.problems[0].field).toBe('proposesForCustomerId');

    const listed = await request(h.app).get('/api/systems').set(asPerson);
    expect(listed.body.data[0]).toMatchObject({ name: 'Dispatcher', proposesForCustomerId: null });
  });
});
