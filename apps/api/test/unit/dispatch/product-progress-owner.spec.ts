import { randomUUID } from 'node:crypto';
import type {
  InFlightChangeRequestItem,
  InFlightIntakeItem,
  InFlightItem,
} from '@rogo/api-schemas';
import { beforeEach, describe, expect, it } from 'vitest';
import { FakeCustomerReleaseAnswers } from '../../../src/change-requests/core/ports/__fakes__/FakeCustomerReleaseAnswers.js';
import { FakeFinishedActivities } from '../../../src/change-requests/core/ports/__fakes__/FakeFinishedActivities.js';
import type { ProgressRequest } from '../../../src/dispatch/core/ports/RequestProgress.port.js';
import { ProductProgress } from '../../../src/dispatch/core/product-progress/ProductProgress.js';
import { EVERYONE } from '../../_helpers/tool-call.js';

const CUSTOMER = randomUUID();
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 10, minutes)).toISOString();

function intake(over: Partial<InFlightIntakeItem> = {}): InFlightIntakeItem {
  return {
    type: 'intake',
    id: randomUUID(),
    workItemId: randomUUID(),
    number: 1,
    station: 'intake',
    state: 'yours',
    status: 'submitted',
    since: at(2),
    enteredAt: at(1),
    questionsWaiting: 0,
    proposes: 1,
    href: '/intake',
    ...over,
  };
}

function request(over: Partial<ProgressRequest> = {}): ProgressRequest {
  return {
    id: randomUUID(),
    kind: 'request',
    state: 'todo',
    title: 'Export the list',
    changedAt: at(1),
    changeRequestIds: [],
    ...over,
  };
}

describe('the owner sentences of progress', () => {
  let items: InFlightItem[];
  let verdicts: Map<string, string | null>;
  let progress: ProductProgress;
  const asked: string[] = [];

  const one = async (wanted: ProgressRequest) => {
    const status = (await progress.statusOf(CUSTOMER, [wanted], EVERYONE)).get(wanted.id);
    if (!status) throw new Error('no status');
    return status;
  };

  beforeEach(() => {
    items = [];
    verdicts = new Map();
    asked.length = 0;
    progress = new ProductProgress({
      inFlight: () => Promise.resolve({ items, holding: false, unreadable: [] }),
      finished: () => new FakeFinishedActivities(),
      releases: () => new FakeCustomerReleaseAnswers(),
      changedAreas: () => Promise.resolve(new Map()),
      repositories: () => Promise.resolve([]),
      verdictOf: (_customerId, intakeId) => {
        asked.push(intakeId);
        return Promise.resolve(verdicts.get(intakeId) ?? null);
      },
    });
  });

  it('says a proceeding intake waits for the owner to start it under a manual start', async () => {
    const item = intake();
    items = [item];
    verdicts.set(item.id, 'proceed');
    expect(await one(request({ id: item.workItemId, start: 'manual' }))).toMatchObject({
      station: 'intake',
      waitingOn: null,
      sentence: 'Waiting for you to start it.',
      start: 'you',
    });
  });

  it('says a proceeding intake starts by itself under an automatic start', async () => {
    const item = intake();
    items = [item];
    verdicts.set(item.id, 'proceed');
    expect(await one(request({ id: item.workItemId, start: 'auto' }))).toMatchObject({
      sentence: 'Starts by itself.',
      waitingOn: null,
      start: 'itself',
    });
  });

  it('keeps the intake sentence for any other verdict, a running intake or no policy', async () => {
    const rejected = intake();
    items = [rejected];
    verdicts.set(rejected.id, 'reject');
    expect(await one(request({ id: rejected.workItemId, start: 'manual' }))).toMatchObject({
      sentence: 'This is with the delivery team. Nothing is needed from you.',
      waitingOn: 'delivery',
    });
    const reading = intake({ status: 'reading', state: 'moving' });
    items = [reading];
    verdicts.set(reading.id, 'proceed');
    expect(await one(request({ id: reading.workItemId, start: 'manual' }))).toMatchObject({
      sentence: 'The request is being read and made clear.',
    });
    const plain = intake();
    items = [plain];
    verdicts.set(plain.id, 'proceed');
    const unset = await one(request({ id: plain.workItemId }));
    expect(unset).toMatchObject({ waitingOn: 'delivery' });
    expect(unset).not.toHaveProperty('start');
    expect(asked).toEqual([rejected.id]);
  });

  it('says On hold with the person and the time it was held', async () => {
    const running = {
      type: 'change_request',
      id: randomUUID(),
      station: 'build',
      state: 'moving',
      step: { activityType: null, label: 'build' },
      since: at(0),
      lastProgressAt: at(5),
      done: null,
      workItemId: null,
    } as InFlightChangeRequestItem;
    items = [running];
    const held = { by: 'Ada Owner', at: at(9) };
    expect(
      await one(request({ state: 'in_progress', changeRequestIds: [running.id], held })),
    ).toMatchObject({
      label: 'On hold',
      sentence: 'On hold by Ada Owner.',
      changedAt: at(9),
      waitingOn: null,
      held: true,
    });
    expect(await one(request({ state: 'todo', held }))).toMatchObject({
      label: 'On hold',
      bucket: 'not_started',
    });
    const done = await one(request({ state: 'done', held }));
    expect(done).toMatchObject({ label: 'Done' });
    expect(done).not.toHaveProperty('held');
  });

  it('holds a request of several parts as a whole', async () => {
    const held = { by: 'Ada Owner', at: at(9) };
    const first = request({ held });
    const second = request({ held });
    const status = await one({ ...first, parts: [first, second] });
    expect(status).toMatchObject({ label: 'On hold', sentence: 'On hold by Ada Owner.' });
    expect(status.parts?.map((part) => part.status.label)).toEqual(['On hold', 'On hold']);
  });
});
