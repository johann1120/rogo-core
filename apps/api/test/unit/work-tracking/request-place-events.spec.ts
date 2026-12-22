import { randomUUID } from 'node:crypto';
import { type WorkItemKind, workItemInputSchema } from '@rogo/api-schemas';
import { beforeEach, describe, expect, it } from 'vitest';
import { releaseAnnouncer } from '../../../src/change-requests/core/customer-releases/announce.js';
import { person } from '../../../src/shared/core/domain/actor.js';
import { PlaceEventHub } from '../../../src/shared/core/place-events/PlaceEventHub.js';
import { FakeWorkItemStore } from '../../../src/work-tracking/core/work-items/ports/__fakes__/FakeWorkItemStore.js';
import { RequestPlaceEvents } from '../../../src/work-tracking/core/work-items/request-place-events.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

function pending() {
  const held: { done: (value: true) => void } = {
    done: () => {
      throw new Error('not pending');
    },
  };
  const finished = new Promise<true>((resolve) => {
    held.done = resolve;
  });
  return {
    finished,
    done: (value: true) => {
      held.done(value);
    },
  };
}

const customerId = randomUUID();
const clientId = randomUUID();
const projectId = randomUUID();

describe('request place events', () => {
  let store: FakeWorkItemStore;
  let hub: PlaceEventHub;
  let signals: RequestPlaceEvents;
  let intakes: Map<string, string>;
  let warned: string[];

  const raised = () => hub.after('e.0').events;

  async function work(kind: WorkItemKind = 'request') {
    const own = new Map<WorkItemKind, Record<string, unknown>>([
      ['initiative', { successMeasure: 'More' }],
      ['bug', { severity: 'high', expected: 'It works' }],
    ]);
    return store.create(
      workItemInputSchema.parse({
        kind,
        status: 'todo',
        customerId,
        clientId,
        projectIds: kind === 'initiative' ? [] : [projectId],
        title: 'Export',
        description: 'Export text',
        functionalAreas: [],
        ...own.get(kind),
      }),
      person('auth0|operator'),
    );
  }

  beforeEach(() => {
    store = new FakeWorkItemStore();
    hub = new PlaceEventHub({ epoch: 'e' });
    intakes = new Map();
    warned = [];
    signals = new RequestPlaceEvents({
      requestId: (_, id) => Promise.resolve(id),
      store: () => store,
      events: () => hub,
      workItemOfIntake: (id) => Promise.resolve(intakes.get(id) ?? null),
      warn: (message) => warned.push(message),
    });
  });

  it('raises a created and a changed request with its id and its projects', async () => {
    const item = await work();
    await signals.subject(customerId, { type: 'work_item', id: item.id }, true, EVERYONE);
    await signals.subject(customerId, { type: 'work_item', id: item.id }, false, EVERYONE);
    expect(raised()).toEqual([
      {
        cursor: 'e.1',
        customerId,
        productId: null,
        projectIds: [projectId],
        event: { type: 'request.created', id: item.id },
      },
      {
        cursor: 'e.2',
        customerId,
        productId: null,
        projectIds: [projectId],
        event: { type: 'request.changed', id: item.id },
      },
    ]);
  });

  it('raises the request of a change request that moved and of an intake', async () => {
    const item = await work('bug');
    const changeRequestId = randomUUID();
    await store.link(
      item.id,
      {
        changeRequestId,
        repositoryId: randomUUID(),
        covers: [],
        after: [],
        source: { feature: 'manual', id: null },
      },
      EVERYONE,
    );
    await signals.subject(
      customerId,
      { type: 'change_request', id: changeRequestId },
      false,
      EVERYONE,
    );
    await signals.subject(
      customerId,
      { type: 'change_request', id: randomUUID() },
      false,
      EVERYONE,
    );
    intakes.set('intake-1', item.id);
    await signals.subject(customerId, { type: 'intake', id: 'intake-1' }, false, EVERYONE);
    await signals.subject(customerId, { type: 'intake', id: 'unknown' }, false, EVERYONE);
    expect(raised().map((event) => event.event)).toEqual([
      { type: 'request.changed', id: item.id },
      { type: 'request.changed', id: item.id },
    ]);
  });

  it('raises nothing for work a site does not show, a work item that is gone or another signal', async () => {
    const initiative = await work('initiative');
    await signals.subject(customerId, { type: 'work_item', id: initiative.id }, true, EVERYONE);
    await signals.subject(customerId, { type: 'work_item', id: randomUUID() }, false, EVERYONE);
    await signals.subject(
      randomUUID(),
      { type: 'work_item', id: (await work()).id },
      false,
      EVERYONE,
    );
    await signals.subject(customerId, { type: 'dispatch', id: customerId }, false, EVERYONE);
    await signals.changes([], EVERYONE);
    expect(raised()).toEqual([]);
  });

  it('logs a failed read and never throws', async () => {
    const broken = new RequestPlaceEvents({
      requestId: (_, id) => Promise.resolve(id),
      store: () => {
        throw new Error('down');
      },
      events: () => hub,
      workItemOfIntake: () => Promise.reject(new Error('down')),
      warn: (message) => warned.push(message),
    });
    await broken.subject(customerId, { type: 'work_item', id: randomUUID() }, false, EVERYONE);
    await broken.subject(customerId, { type: 'intake', id: 'x' }, false, EVERYONE);
    await broken.changes([randomUUID()], EVERYONE);
    expect(warned).toEqual([
      'request_place_events.failed',
      'request_place_events.failed',
      'request_place_events.failed',
    ]);
  });

  it('announces a release to the requests of the repository’s changes', async () => {
    const item = await work();
    const changeRequestId = randomUUID();
    const repositoryId = randomUUID();
    await store.link(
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
    const asked: string[] = [];
    const { finished, done } = pending();
    const announce = releaseAnnouncer({
      changesOf: (repository) => {
        asked.push(repository);
        return Promise.resolve([changeRequestId]);
      },
      changed: async (ids) => {
        await signals.changes(ids, EVERYONE);
        done(true);
      },
      warn: (message) => warned.push(message),
    });
    announce({
      id: randomUUID(),
      repositoryId,
      commit: 'a'.repeat(40),
      source: 'operator',
      by: 'auth0|operator',
      at: new Date(),
    });
    await finished;
    expect(asked).toEqual([repositoryId]);
    expect(raised().map((event) => event.event)).toEqual([
      { type: 'request.changed', id: item.id },
    ]);
  });

  it('logs a release it could not announce', async () => {
    const { finished, done } = pending();
    const announce = releaseAnnouncer({
      changesOf: () => Promise.reject(new Error('down')),
      changed: () => Promise.resolve(),
      warn: (message) => {
        warned.push(message);
        done(true);
      },
    });
    announce({
      id: randomUUID(),
      repositoryId: randomUUID(),
      commit: 'a'.repeat(40),
      source: 'operator',
      by: 'auth0|operator',
      at: new Date(),
    });
    await finished;
    expect(warned).toEqual(['customer_release.announce_failed']);
  });
});
