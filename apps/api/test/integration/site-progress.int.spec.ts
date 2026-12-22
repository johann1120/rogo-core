import { randomUUID } from 'node:crypto';
import { type InFlightChangeRequestItem, workItemInputSchema } from '@rogo/api-schemas';
import {
  SITE_STATION_IDS,
  siteRequestReplySchema,
  siteRequestsReplySchema,
  siteStationsReplySchema,
  siteWorkflowReplySchema,
} from '@rogo/site-api';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeCustomerReleaseAnswers } from '../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseAnswers.js';
import { FakeFinishedActivities } from '../../src/change-requests/core/ports/__fakes__/FakeFinishedActivities.js';
import { registerRequestProgress } from '../../src/dispatch/core/ports/RequestProgress.port.js';
import {
  type InFlightSnapshot,
  ProductProgress,
} from '../../src/dispatch/core/product-progress/ProductProgress.js';
import { componentKey } from '../../src/product/core/site/site-functional-areas.js';
import { person } from '../../src/shared/core/domain/actor.js';
import type { FakeWorkItemStore } from '../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { getWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';
import { OPERATOR, type SiteFixture, siteFixture } from '../_helpers/site.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);

const { customerId, clientId, productId, projectId, repositoryId } = TEST_IDS;
const base = (product: string = productId) => `/site/v1/products/${product}`;
const MOMENT = '2026-12-01T10:00:00.000Z';

interface Rig {
  snapshot: InFlightSnapshot;
  histories: FakeFinishedActivities;
  releases: FakeCustomerReleaseAnswers;
  repositories: { id: string; projectId: string }[];
}

function rig(): Rig {
  const made: Rig = {
    snapshot: { items: [], holding: false, unreadable: [] },
    histories: new FakeFinishedActivities(),
    releases: new FakeCustomerReleaseAnswers(),
    repositories: [],
  };
  registerRequestProgress(
    new ProductProgress({
      inFlight: () => Promise.resolve(made.snapshot),
      finished: () => made.histories,
      releases: () => made.releases,
      changedAreas: () => Promise.resolve(new Map()),
      repositories: () => Promise.resolve(made.repositories),
    }),
  );
  return made;
}

function store() {
  return getWorkItemStore() as FakeWorkItemStore;
}

async function work(title: string) {
  const input = workItemInputSchema.parse({
    kind: 'request',
    status: 'in_progress',
    customerId,
    clientId,
    projectIds: [projectId],
    title,
    description: `${title} text`,
    functionalAreas: [],
  });
  return store().create(input, person('auth0|operator'));
}

async function linked(title: string) {
  const item = await work(title);
  const changeRequestId = randomUUID();
  await store().link(
    item.id,
    {
      changeRequestId,
      repositoryId,
      covers: [],
      after: [],
      source: { feature: 'manual', id: null },
    },
    EVERYONE,
  );
  return { item, changeRequestId };
}

function building(id: string): InFlightChangeRequestItem {
  return {
    type: 'change_request',
    id,
    station: 'build',
    state: 'moving',
    step: { activityType: 'developer', label: 'Developer' },
    since: MOMENT,
    lastProgressAt: MOMENT,
    done: null,
    workItemId: null,
  } as InFlightChangeRequestItem;
}

async function idea(f: SiteFixture, title: string) {
  const reply = await request(f.h.app)
    .post('/api/product/ideas')
    .set(OPERATOR)
    .send({ customerId, opId: randomUUID(), projectId, title });
  if (reply.status !== 201) throw new Error(`idea: ${JSON.stringify(reply.body)}`);
  return (reply.body as { data: { id: string } }).data;
}

describe('GET /site/v1/products/{id}/progress/stations', () => {
  it.each([
    'viewer',
    'requester',
    'product_owner',
  ] as const)('gives a %s the stations in order, each with its name', async (role) => {
    const f = await siteFixture();
    const ada = await f.person('ada@example.com', role);
    const reply = await request(f.app).get(`${base()}/progress/stations`).set(ada.headers);
    expect(reply.status).toBe(200);
    const { data } = siteStationsReplySchema.parse(reply.body);
    expect(data.stations.map((station) => station.id)).toEqual([...SITE_STATION_IDS]);
    expect(data.stations.every((station) => station.name.length > 0)).toBe(true);
  });

  it('answers 404 to a person with no role at the place and for a product of another customer', async () => {
    const f = await siteFixture();
    const nobody = await f.person('nobody@example.com');
    const ada = await f.person('ada@example.com', 'viewer');
    await request(f.app).get(`${base()}/progress/stations`).set(nobody.headers).expect(404);
    await request(f.app)
      .get(`${base(f.other.productId)}/progress/stations`)
      .set(ada.headers)
      .expect(404);
  });
});

describe('GET /site/v1/products/{id}/requests/{id}/workflow', () => {
  it('lists each change of the request with its stations and activities', async () => {
    const f = await siteFixture();
    const made = rig();
    const ada = await f.person('ada@example.com', 'viewer');
    const { item, changeRequestId } = await linked('Export');
    made.snapshot = { items: [building(changeRequestId)], holding: false, unreadable: [] };
    made.histories.set(changeRequestId, {
      ending: 'open',
      activities: [
        {
          station: 'design',
          activityType: 'solution_architect',
          phaseNumber: null,
          outcome: 'done',
          rounds: 2,
          startedAt: MOMENT,
          finishedAt: MOMENT,
        },
      ],
    });
    const reply = await request(f.app)
      .get(`${base()}/requests/${item.id}/workflow`)
      .set(ada.headers);
    expect(reply.status).toBe(200);
    const { data } = siteWorkflowReplySchema.parse(reply.body);
    expect(data.upToDate).toBe(true);
    expect(data.changes).toHaveLength(1);
    const stations = new Map(data.changes[0]?.stations.map((station) => [station.id, station]));
    expect(stations.get('build')?.state).toBe('current');
    expect(stations.get('design')?.state).toBe('done');
    expect(stations.get('design')?.activities[0]).toMatchObject({
      outcome: 'done',
      rounds: 2,
      finishedAt: MOMENT,
    });
    expect(stations.get('build')?.activities.some((entry) => entry.outcome === 'running')).toBe(
      true,
    );
    expect(JSON.stringify(reply.body)).not.toContain(changeRequestId);
    expect(JSON.stringify(reply.body)).not.toContain('solution_architect');
  });

  it('keeps two changes separate including one whose first activity is running', async () => {
    const f = await siteFixture();
    const made = rig();
    const ada = await f.person('ada@example.com', 'viewer');
    const { item, changeRequestId } = await linked('Export');
    const second = randomUUID();
    await store().link(
      item.id,
      {
        changeRequestId: second,
        repositoryId,
        covers: [],
        after: [],
        source: { feature: 'manual', id: null },
      },
      EVERYONE,
    );
    const later = '2026-12-02T09:00:00.000Z';
    made.histories.set(changeRequestId, { startedAt: MOMENT, ending: 'completed', activities: [] });
    made.histories.set(second, {
      startedAt: later,
      ending: 'open',
      activities: [],
      running: {
        station: 'design',
        activityType: 'solution_architect',
        phaseNumber: null,
        rounds: 1,
        startedAt: later,
      },
    });
    made.releases.answers.set(changeRequestId, { state: 'released', at: later });
    made.releases.answers.set(second, { state: 'not_released' });
    made.snapshot.items.push({
      ...building(second),
      station: 'design',
      step: { activityType: 'solution_architect', label: 'Design' },
    });
    const reply = await request(f.app)
      .get(`${base()}/requests/${item.id}/workflow`)
      .set(ada.headers)
      .expect(200);
    const { data } = siteWorkflowReplySchema.parse(reply.body);
    expect(data.changes).toMatchObject([
      {
        startedAt: MOMENT,
        status: { station: 'done', released: { state: 'released', at: later } },
      },
      { startedAt: later, status: { station: 'design', released: { state: 'not_released' } } },
    ]);
    expect(
      data.changes.every((change) => change.stations.every((station) => station.summary)),
    ).toBe(true);
    expect(data.changes[1]?.stations.find((station) => station.id === 'design')).toMatchObject({
      summary: 'The design is being written: what will change and how it fits what is there.',
      activities: [{ outcome: 'running' }],
    });
  });

  it('gives a request with no change, and an idea, an empty workflow', async () => {
    const f = await siteFixture();
    rig();
    const ada = await f.person('ada@example.com', 'requester');
    const item = await work('Export');
    const thought = await idea(f, 'Dark mode');
    for (const id of [item.id, thought.id]) {
      const reply = await request(f.app).get(`${base()}/requests/${id}/workflow`).set(ada.headers);
      expect(reply.status).toBe(200);
      expect(siteWorkflowReplySchema.parse(reply.body).data.changes).toEqual([]);
    }
  });

  it('answers 404 for an unknown id, a malformed one and a request outside the place', async () => {
    const f = await siteFixture();
    rig();
    const ada = await f.person('ada@example.com', 'viewer');
    const item = await work('Export');
    await request(f.app)
      .get(`${base()}/requests/${randomUUID()}/workflow`)
      .set(ada.headers)
      .expect(404);
    await request(f.app).get(`${base()}/requests/nope/workflow`).set(ada.headers).expect(404);
    await request(f.app)
      .get(`${base(f.otherProductId)}/requests/${item.id}/workflow`)
      .set(ada.headers)
      .expect(404);
  });
});

describe('the status of a request row', () => {
  it('follows the linked change, the same in the list and on the request', async () => {
    const f = await siteFixture();
    const made = rig();
    const ada = await f.person('ada@example.com', 'viewer');
    const { item, changeRequestId } = await linked('Export');
    made.snapshot = { items: [building(changeRequestId)], holding: false, unreadable: [] };
    made.releases.answers.set(changeRequestId, { state: 'not_released' });
    const list = await request(f.app).get(`${base()}/requests`).set(ada.headers).expect(200);
    const rows = (list.body as { data: { requests: { id: string; status: unknown }[] } }).data
      .requests;
    const row = rows.find((entry) => entry.id === item.id);
    expect(row?.status).toMatchObject({
      bucket: 'in_flight',
      station: 'build',
      waitingOn: null,
      released: { state: 'not_released', at: null },
      upToDate: true,
    });
    const one = await request(f.app)
      .get(`${base()}/requests/${item.id}`)
      .set(ada.headers)
      .expect(200);
    const detail = (one.body as { data: { status: Record<string, unknown> } }).data;
    expect({ ...detail.status, computedAt: '' }).toEqual({
      ...(row?.status as Record<string, unknown>),
      computedAt: '',
    });
  });

  it('shows a pending question only as actionable where the person can answer, on every read', async () => {
    const f = await siteFixture();
    const made = rig();
    const viewer = await f.person('vera@example.com', 'viewer');
    const requester = await f.person('ada@example.com', 'requester');
    const mixed = await f.person('max@example.com', 'viewer', {
      kind: 'product',
      id: TEST_IDS.productId,
    });
    await f.people.give(mixed.id, 'requester', { kind: 'product', id: f.otherProductId });
    const { item, changeRequestId } = await linked('Export');
    made.histories.set(changeRequestId, { ending: 'open', activities: [] });
    made.snapshot.items.push(building(changeRequestId));
    const statuses = async (headers: Record<string, string>, query = '') => {
      const get = async (path: string) =>
        (await request(f.app).get(`${base()}/requests${path}${query}`).set(headers).expect(200))
          .body as unknown;
      return [
        siteRequestsReplySchema.parse(await get('')).data.requests.find((row) => row.id === item.id)
          ?.status,
        siteRequestReplySchema.parse(await get(`/${item.id}`)).data.status,
        siteWorkflowReplySchema.parse(await get(`/${item.id}/workflow`)).data.changes[0]?.status,
      ];
    };
    for (const status of await statuses(requester.headers)) expect(status?.waitingOn).toBeNull();
    await request(f.h.app)
      .post(`/api/work-items/${item.id}/forwarded-questions`)
      .set(OPERATOR)
      .send({ text: 'Which format?', choices: [] })
      .expect(201);
    for (const status of await statuses(requester.headers)) {
      expect(status).toMatchObject({
        waitingOn: 'you',
        label: 'Needs you',
        sentence: 'A question is waiting for your answer.',
      });
    }
    const others = [
      ...(await statuses(viewer.headers)),
      ...(await statuses(mixed.headers)),
      ...(await statuses(mixed.headers, `?project=${projectId}`)),
    ];
    for (const status of others) {
      expect(status).toMatchObject({
        waitingOn: 'delivery',
        label: 'With the delivery team',
        sentence: 'This is with the delivery team. Nothing is needed from you.',
      });
    }
  });

  it('says released once the customer release holds the merged change', async () => {
    const f = await siteFixture();
    const made = rig();
    const ada = await f.person('ada@example.com', 'viewer');
    const { item, changeRequestId } = await linked('Export');
    made.histories.set(changeRequestId, { ending: 'completed', activities: [] });
    made.releases.answers.set(changeRequestId, { state: 'released', at: MOMENT });
    const one = await request(f.app)
      .get(`${base()}/requests/${item.id}`)
      .set(ada.headers)
      .expect(200);
    expect((one.body as { data: { status: unknown } }).data.status).toMatchObject({
      released: { state: 'released', at: MOMENT },
    });
  });

  it('marks the status not up to date when the pipeline view cannot be read', async () => {
    const f = await siteFixture();
    registerRequestProgress(
      new ProductProgress({
        inFlight: () => Promise.reject(new Error('down')),
        finished: () => new FakeFinishedActivities(),
        releases: () => new FakeCustomerReleaseAnswers(),
        changedAreas: () => Promise.resolve(new Map()),
        repositories: () => Promise.resolve([]),
      }),
    );
    const ada = await f.person('ada@example.com', 'viewer');
    const { item } = await linked('Export');
    const one = await request(f.app)
      .get(`${base()}/requests/${item.id}`)
      .set(ada.headers)
      .expect(200);
    expect((one.body as { data: { status: unknown } }).data.status).toMatchObject({
      upToDate: false,
    });
  });
});

describe('GET /site/v1/products/{id}/requests — components', () => {
  it('gives each request its functional areas as components, empty until determined', async () => {
    const f = await siteFixture();
    const made = rig();
    made.repositories = [{ id: repositoryId, projectId }];
    const ada = await f.person('ada@example.com', 'viewer');
    const determined = await linked('Export');
    const undetermined = await linked('Import');
    made.snapshot = {
      items: [
        {
          ...building(determined.changeRequestId),
          repositoryId,
          areas: { declared: ['billing'], changed: [], unclaimed: 0, designed: ['ledger'] },
        },
        {
          ...building(undetermined.changeRequestId),
          repositoryId,
          areas: { declared: [], changed: [], unclaimed: 0 },
        },
      ],
      holding: false,
      unreadable: [],
    };
    const reply = await request(f.app).get(`${base()}/requests`).set(ada.headers).expect(200);
    const { data } = siteRequestsReplySchema.parse(reply.body);
    const byId = new Map(data.requests.map((row) => [row.id, row]));
    expect(byId.get(determined.item.id)?.components).toEqual([
      { projectId, key: componentKey(repositoryId, 'billing') },
      { projectId, key: componentKey(repositoryId, 'ledger') },
    ]);
    expect(byId.get(undetermined.item.id)?.components).toEqual([]);
  });
});
