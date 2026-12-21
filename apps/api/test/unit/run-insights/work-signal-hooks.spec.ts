// Work item signals through bot hooks, on fakes (_plans/work-tracking-agent-interface.md, 4.1 and
// 4.5): every `work.signal.*` type is hooked, and `BotHooks.fold` folds it unchanged — a customer
// System's hook receives its own customer's, the operations System's every customer's, and a
// signal with no change request finds its customer in `data.customerId`. The body carries the
// signal's ids, numbers, counts and state, never record text, and links the work item, the subject
// change request and a pending approval.

import { randomUUID } from 'node:crypto';

import {
  hookedEventTypeSchema,
  WORK_SIGNAL_DATA_SCHEMAS,
  type WorkSignalType,
  workSignalDataSchema,
  workSignalTypeSchema,
} from '@rogo/api-schemas';
import pino from 'pino';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  WorkflowEvent,
  WorkSignalData,
  WorkSignalPlanMovedData,
  WorkSignalProposalCreatedData,
  WorkSignalProposalDecidedData,
  WorkSignalReadyToCloseData,
  WorkSignalStaleData,
} from '../../../src/change-requests/core/domain/workflow.js';
import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { BotHooks, type HookedSystem } from '../../../src/run-insights/core/bot-hooks/BotHooks.js';
import {
  HOOKED_EVENT_TYPES,
  type HookedEventType,
  isSignal,
  isWorkSignal,
  linksOf,
} from '../../../src/run-insights/core/bot-hooks/domain.js';
import { InMemoryBotHookStore } from '../../../src/run-insights/core/bot-hooks/ports/__fakes__/InMemoryBotHookStore.js';
import { BotHookConsumer } from '../../../src/run-insights/infrastructure/events/bot-hooks/BotHookConsumer.js';
import { SecretBox } from '../../../src/shared/core/domain/secrets.js';

const logger = pino({ level: 'silent' });
const CUSTOMER = '6f1d1c1e-0000-4000-8000-000000000001';
const OTHER = '6f1d1c1e-0000-4000-8000-000000000002';
const REPO = 'repo-1';
const OTHER_REPO = 'repo-2';
const CUSTOMER_OF = new Map([
  [REPO, CUSTOMER],
  [OTHER_REPO, OTHER],
]);
const SYSTEM_ID = '6f1d1c1e-0000-4000-8000-0000000000aa';
const WORK_SIGNALS = workSignalTypeSchema.options;
// Record text a signal never carries.
const RECORD_TEXT_KEYS = ['title', 'description', 'body', 'doneWhen', 'text', 'summary'];

const now = (): Date => new Date('2026-10-15T12:00:00.000Z');

// The event the outbox publishes: `''` for no change request (the wire's convention), and
// `work-signal:<causeKey>` as its id.
function eventOf(type: WorkSignalType, data: WorkSignalData): WorkflowEvent {
  const subject =
    type === 'work.signal.ready_to_close' || type === 'work.signal.plan_moved'
      ? ((data as { changeRequestId: string | null }).changeRequestId ?? '')
      : '';
  return {
    type,
    correlationId: 'c',
    changeRequestId: subject,
    occurredAt: now().toISOString(),
    eventId: `work-signal:${data.causeKey}`,
    data: { ...data },
  };
}

const byName = (a: string, b: string): number => a.localeCompare(b, 'en');

describe('work signals through bot hooks', () => {
  let store: InMemoryBotHookStore;
  let systems: Map<string, HookedSystem>;
  let crs: Map<
    string,
    Pick<ChangeRequestSummary, 'id' | 'displayNumber' | 'status' | 'repositoryId'>
  >;
  let hooks: BotHooks;
  let consumer: BotHookConsumer;

  beforeEach(() => {
    store = new InMemoryBotHookStore(now);
    systems = new Map([
      [
        'bot',
        { systemId: 'bot', name: 'Analyst', customerId: CUSTOMER, builtIn: false, active: true },
      ],
      [
        'other-bot',
        { systemId: 'other-bot', name: 'Theirs', customerId: OTHER, builtIn: false, active: true },
      ],
      [
        'rogo',
        { systemId: 'rogo', name: 'Rogo ops bots', customerId: null, builtIn: false, active: true },
      ],
    ]);
    crs = new Map();
    hooks = new BotHooks({
      store,
      crs: {
        summaries: (ids) =>
          Promise.resolve(
            ids.flatMap((id) => {
              const cr = crs.get(id);
              return cr === undefined ? [] : [cr as ChangeRequestSummary];
            }),
          ),
      },
      customerOfRepository: (id) => Promise.resolve(CUSTOMER_OF.get(id) ?? null),
      systemOf: (id) => Promise.resolve(systems.get(id) ?? null),
      pastEvents: { since: () => Promise.resolve([]) },
      secrets: new SecretBox('a key of the right length'),
      logger,
      now,
    });
    consumer = new BotHookConsumer(hooks);
  });

  function aCr(repositoryId = REPO): string {
    const id = randomUUID();
    crs.set(id, {
      id,
      displayNumber: `CR-${String(crs.size + 4)}`,
      status: 'completed',
      repositoryId,
    });
    return id;
  }

  async function aHook(systemId: string, events: readonly HookedEventType[]) {
    return hooks.create(
      systemId,
      { url: 'https://bot.example/hooks/rogo', events: [...events] },
      'auth0|op',
    );
  }

  // A signal's data, as its publisher writes it, for `customerId`; `changeRequestId` is the
  // subject CR where the type has one.
  function dataOf(
    type: WorkSignalType,
    customerId: string,
    changeRequestId: string | null = null,
    approvalRequestId: string | null = null,
  ): WorkSignalData {
    const workItem = {
      signalId: randomUUID(),
      customerId,
      workItemId: randomUUID(),
      workItemNumber: 'E-3',
      state: 'in_progress' as const,
      approvalRequestId,
      approveUrl: approvalRequestId === null ? null : `/approvals/${approvalRequestId}`,
    };
    switch (type) {
      case 'work.signal.ready_to_close': {
        return {
          ...workItem,
          causeKey: `ready_to_close:${workItem.workItemId}:${changeRequestId ?? 'link'}`,
          changeRequestId,
          suggestedTool: 'mark_done',
          changeRequestCount: 2,
          uncoveredCount: 0,
        } satisfies WorkSignalReadyToCloseData;
      }
      case 'work.signal.plan_moved': {
        const moved = changeRequestId ?? randomUUID();
        return {
          ...workItem,
          causeKey: `plan_moved:${moved}:3`,
          changeRequestId: moved,
          changeRequestNumber: 'CR-9',
          planVersion: 3,
          suggestedTool: 'explain_work_item',
        } satisfies WorkSignalPlanMovedData;
      }
      case 'work.signal.stale': {
        return {
          ...workItem,
          causeKey: `stale:${workItem.workItemId}:2026-10-01T00:00:00.000Z`,
          quietSince: '2026-10-01T00:00:00.000Z',
          days: 14,
          changeRequestCount: 1,
          suggestedTool: 'explain_work_item',
        } satisfies WorkSignalStaleData;
      }
      case 'work.signal.proposal_decided': {
        const proposalId = randomUUID();
        return {
          signalId: randomUUID(),
          customerId,
          causeKey: `proposal_decided:${proposalId}:accepted:${workItem.workItemId}`,
          proposalId,
          proposalKey: 'retro-finding-7',
          decision: 'accepted',
          workItemId: workItem.workItemId,
          workItemNumber: 'B-12',
          systemId: SYSTEM_ID,
        } satisfies WorkSignalProposalDecidedData;
      }
      case 'work.signal.proposal_created': {
        const proposalId = randomUUID();
        return {
          signalId: randomUUID(),
          customerId,
          causeKey: `proposal_created:${proposalId}`,
          proposalId,
          proposalKey: 'retro-finding-8',
          fileInProjectId: null,
          systemId: SYSTEM_ID,
        } satisfies WorkSignalProposalCreatedData;
      }
    }
  }

  it('every work.signal.* type is hooked, in both lists, and is a work signal', () => {
    expect([...HOOKED_EVENT_TYPES]).toEqual(hookedEventTypeSchema.options);
    for (const type of WORK_SIGNALS) {
      expect(HOOKED_EVENT_TYPES).toContain(type);
      expect(isWorkSignal(type)).toBe(true);
      // Not a CR signal: the seeded operations hook does not take it yet.
      expect(isSignal(type)).toBe(false);
    }
    expect(Object.keys(WORK_SIGNAL_DATA_SCHEMAS).toSorted(byName)).toEqual(
      [...WORK_SIGNALS].toSorted(byName),
    );
  });

  it.each(
    WORK_SIGNALS,
  )("%s with no change request reaches its customer's hook and the operations System's, by data.customerId", async (type) => {
    const ops = await aHook('rogo', [type]);
    const mine = await aHook('bot', [type]);
    const theirs = await aHook('other-bot', [type]);
    const proposal =
      type === 'work.signal.proposal_decided' || type === 'work.signal.proposal_created';
    const approvalRequestId = proposal ? null : randomUUID();
    // A plan move always names its CR; here it is one Rogo no longer has, so the customer comes
    // from the data all the same.
    const data = dataOf(type, CUSTOMER, null, approvalRequestId);
    const event = eventOf(type, data);

    await consumer.consume(event);

    const [opsDelivery, ...opsMore] = await store.deliveriesOf(ops.subscription.id, 10);
    const [myDelivery, ...myMore] = await store.deliveriesOf(mine.subscription.id, 10);
    expect(opsMore).toEqual([]);
    expect(myMore).toEqual([]);
    expect(await store.deliveriesOf(theirs.subscription.id, 10)).toEqual([]);
    expect(myDelivery?.body).toEqual(opsDelivery?.body);

    const body = opsDelivery?.body;
    expect(body).toMatchObject({
      id: `work-signal:${data.causeKey}`,
      type,
      customerId: CUSTOMER,
      changeRequest: null,
    });
    // Every scalar of the data, and nothing else: the schema still parses it, strictly.
    expect(body?.data).toEqual(data);
    // eslint-disable-next-line security/detect-object-injection -- keyed by the schema's own enum
    expect(WORK_SIGNAL_DATA_SCHEMAS[type].safeParse(body?.data).success).toBe(true);
    expect(workSignalDataSchema.safeParse(body?.data).success).toBe(true);
    for (const key of RECORD_TEXT_KEYS) expect(body?.data).not.toHaveProperty(key);
    expect(body?.links['runAudit']).toBeUndefined();

    if ('workItemId' in data && data.workItemId !== null) {
      expect(body?.links['workItem']).toBe(
        `/api/work-items/${data.workItemId}?customerId=${CUSTOMER}`,
      );
    }
    if (approvalRequestId !== null) {
      expect(body?.links['approvals']).toBe(`/api/agent-approvals/${approvalRequestId}`);
    }
  });

  it.each(
    WORK_SIGNALS,
  )("%s of another customer reaches theirs and the operations System's only", async (type) => {
    const ops = await aHook('rogo', [type]);
    const mine = await aHook('bot', [type]);
    const theirs = await aHook('other-bot', [type]);

    await consumer.consume(eventOf(type, dataOf(type, OTHER)));

    expect(
      (await store.deliveriesOf(ops.subscription.id, 10)).map((d) => d.body.customerId),
    ).toEqual([OTHER]);
    expect(
      (await store.deliveriesOf(theirs.subscription.id, 10)).map((d) => d.body.customerId),
    ).toEqual([OTHER]);
    expect(await store.deliveriesOf(mine.subscription.id, 10)).toEqual([]);
  });

  it.each([
    'work.signal.ready_to_close',
    'work.signal.plan_moved',
  ] as const)('%s with a subject change request is scoped by it and links it as the change request', async (type) => {
    const ops = await aHook('rogo', [type]);
    const mine = await aHook('bot', [type]);
    const theirs = await aHook('other-bot', [type]);
    const changeRequestId = aCr();
    const data = dataOf(type, CUSTOMER, changeRequestId);

    await consumer.consume(eventOf(type, data));

    const [delivery] = await store.deliveriesOf(ops.subscription.id, 10);
    expect(delivery?.body).toMatchObject({
      type,
      changeRequestId,
      customerId: CUSTOMER,
      changeRequest: {
        displayNumber: crs.get(changeRequestId)?.displayNumber,
        status: 'completed',
      },
      links: {
        changeRequest: `/api/change-requests/${changeRequestId}`,
        workItem: `/api/work-items/${'workItemId' in data ? String(data.workItemId) : ''}?customerId=${CUSTOMER}`,
      },
    });
    expect(delivery?.body.links['runAudit']).toBeUndefined();
    expect(await store.deliveriesOf(mine.subscription.id, 10)).toHaveLength(1);
    expect(await store.deliveriesOf(theirs.subscription.id, 10)).toEqual([]);
  });

  it('a hook gets one delivery of a signal, however often it is folded', async () => {
    const ops = await aHook('rogo', ['work.signal.ready_to_close']);
    const event = eventOf(
      'work.signal.ready_to_close',
      dataOf('work.signal.ready_to_close', CUSTOMER),
    );

    await consumer.consume(event);
    await consumer.consume(event);

    expect(await store.deliveriesOf(ops.subscription.id, 10)).toHaveLength(1);
  });

  it('a hook of other types receives no work signal; a CR-less signal naming no customer reaches nobody', async () => {
    const crOnly = await aHook('rogo', ['cr.signal.needs_you']);
    const ops = await aHook('rogo', ['work.signal.stale']);
    await consumer.consume(eventOf('work.signal.stale', dataOf('work.signal.stale', CUSTOMER)));
    expect(await store.deliveriesOf(crOnly.subscription.id, 10)).toEqual([]);
    expect(await store.deliveriesOf(ops.subscription.id, 10)).toHaveLength(1);

    const event = eventOf('work.signal.stale', dataOf('work.signal.stale', CUSTOMER));
    const data = Object.fromEntries(
      Object.entries(event.data).filter(([key]) => key !== 'customerId'),
    );
    expect(await hooks.fold({ ...event, eventId: 'work-signal:none', data })).toBe(0);
  });

  it('links a work signal without a customer to the bare work item path', () => {
    const workItemId = randomUUID();
    expect(linksOf('work.signal.stale', null, null, { workItemId })).toEqual({
      workItem: `/api/work-items/${workItemId}`,
    });
  });
});
