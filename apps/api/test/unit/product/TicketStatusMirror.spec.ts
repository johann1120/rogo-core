import { randomUUID } from 'node:crypto';
import type { CrStatus, WorkItemStatus } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { TicketStatusConsumer } from '../../../src/infrastructure/ticket-status-consumer.js';
import { TicketBoardError } from '../../../src/product/core/ports/TicketBoards.port.js';
import type { TicketChangeRequest } from '../../../src/product/core/ports/TicketWork.port.js';
import { TicketStatusMirror } from '../../../src/product/core/tickets/TicketStatusMirror.js';
import { MondayTicketBoards } from '../../../src/product/infrastructure/monday/MondayTicketBoards.js';
import { SecretBox } from '../../../src/shared/core/domain/secrets.js';
import { MondaySimulator, SIM } from '../../port-contracts/monday-simulator.js';
import { TRIAGE_FROM, triageHarness, validNew } from './ticket-triage.fixture.js';

const AFTER = new Date(TRIAGE_FROM.getTime() + 60_000);
const LINK = 'http://web.test/work-items?item=BUG-7';

type Harness = Awaited<ReturnType<typeof triageHarness>>;

function cr(status: CrStatus, over: Partial<TicketChangeRequest> = {}): TicketChangeRequest {
  return { status, stage: null, waitingForYou: false, prUrl: null, ...over };
}

async function triaged(h: Harness) {
  h.boards.addTicket({ id: '501', createdAt: AFTER });
  h.judge.answerFor('501', validNew());
  await h.pass();
  const [item] = await h.links.open(h.connection.id);
  if (!item?.proposalId || !item.devItemId) throw new Error('expected a proposed subitem');
  return { devItemId: item.devItemId, proposalId: item.proposalId };
}

function linkUpdates(h: Harness, devItemId: string) {
  return (h.boards.updates.get(devItemId) ?? []).filter((update) => update.text.includes(LINK));
}

function accept(
  h: Harness,
  proposalId: string,
  status: WorkItemStatus = 'todo',
  changeRequests: readonly TicketChangeRequest[] = [],
): string {
  const workItemId = randomUUID();
  h.work.decide(proposalId, 'accepted', workItemId);
  move(h, workItemId, status, changeRequests);
  return workItemId;
}

function move(
  h: Harness,
  workItemId: string,
  status: WorkItemStatus,
  changeRequests: readonly TicketChangeRequest[] = [],
): void {
  h.work.statuses.set(workItemId, {
    workItem: { id: workItemId, displayNumber: 'BUG-7', status, link: LINK },
    changeRequests,
  });
}

function mirrorWrites(h: Harness, devItemId: string) {
  return h.boards.calls
    .filter((call) => call.method === 'setColumns' && call.itemId === devItemId)
    .map((call) => call.values);
}

async function devItemOf(h: Harness) {
  return (await h.links.open(h.connection.id))[0];
}

describe('TicketStatusMirror', () => {
  it('an accepted proposal records the work item and writes the Rogo link and Queued', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    const workItemId = accept(h, proposalId);

    expect(await h.mirror.proposalDecided(proposalId)).toBe(1);
    expect(mirrorWrites(h, devItemId)).toEqual([
      {
        on: 'devItem',
        status: 'Queued',
      },
    ]);
    expect(linkUpdates(h, devItemId)).toHaveLength(1);
    expect(h.boards.devItems.get(devItemId)).toMatchObject({
      status: 'Queued',
    });
    expect(await devItemOf(h)).toMatchObject({
      decision: 'accepted',
      workItemId,
      mirroredStatus: 'Queued',
      linkPosted: true,
    });
    expect((await h.links.byWorkItem(workItemId)).map((record) => record.ticketId)).toEqual([
      '501',
    ]);
  });

  it('a status move writes the label once, and only the label', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    const workItemId = accept(h, proposalId);
    await h.mirror.proposalDecided(proposalId);

    move(h, workItemId, 'in_progress', [cr('implementation', { stage: 'code' })]);
    expect(await h.mirror.workItemChanged(workItemId)).toBe(1);
    expect(await h.mirror.workItemChanged(workItemId)).toBe(0);
    expect(await h.mirror.proposalDecided(proposalId)).toBe(0);
    expect(mirrorWrites(h, devItemId).slice(1)).toEqual([{ on: 'devItem', status: 'Building' }]);
    expect((await devItemOf(h))?.mirroredStatus).toBe('Building');
  });

  it('an unlinked work item, an unknown proposal and a pending one write nothing', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);

    expect(await h.mirror.workItemChanged(randomUUID())).toBe(0);
    expect(await h.mirror.proposalDecided(randomUUID())).toBe(0);
    expect(await h.mirror.proposalDecided(proposalId)).toBe(0);
    expect(mirrorWrites(h, devItemId)).toEqual([]);
    expect(await devItemOf(h)).toMatchObject({ decision: 'pending', workItemId: null });
  });

  it('a declined proposal is recorded as final and nothing is written on the board', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    h.work.decide(proposalId, 'declined');

    expect(await h.mirror.proposalDecided(proposalId)).toBe(0);
    expect(await h.links.byProposal(proposalId)).toMatchObject({
      decision: 'declined',
      workItemId: null,
    });
    expect(mirrorWrites(h, devItemId)).toEqual([]);
    expect(await h.links.open(h.connection.id)).toEqual([]);
    expect(await h.mirror.reconcile(h.connection.id)).toBe(0);
  });

  it('a missed event is repaired by the next pass', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    const workItemId = accept(h, proposalId, 'in_progress', [cr('design', { stage: 'architect' })]);

    const pass = await h.pass();
    expect(pass).toEqual({ status: 'done', tickets: [] });
    expect(linkUpdates(h, devItemId)).toHaveLength(1);
    expect(h.boards.devItems.get(devItemId)).toMatchObject({
      status: 'Designing',
    });

    move(h, workItemId, 'done');
    await h.pass();
    expect(h.boards.devItems.get(devItemId)?.status).toBe('Done');
    const writes = mirrorWrites(h, devItemId).length;
    await h.pass();
    expect(mirrorWrites(h, devItemId)).toHaveLength(writes);
    expect(await h.links.open(h.connection.id)).toEqual([]);
  });

  it('events in reverse order converge on the current status', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    const workItemId = accept(h, proposalId, 'in_progress', [
      cr('implementation', { stage: 'code' }),
    ]);

    expect(await h.mirror.workItemChanged(workItemId)).toBe(0);
    expect(await h.mirror.proposalDecided(proposalId)).toBe(1);
    expect(mirrorWrites(h, devItemId)).toEqual([
      {
        on: 'devItem',
        status: 'Building',
      },
    ]);
  });

  it('two events at once for one Development item write once, one after the other', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    const workItemId = accept(h, proposalId);
    await h.mirror.proposalDecided(proposalId);
    move(h, workItemId, 'in_progress', [cr('final_review', { stage: 'code' })]);

    const written = await Promise.all([
      h.mirror.workItemChanged(workItemId),
      h.mirror.proposalDecided(proposalId),
      h.mirror.reconcile(h.connection.id),
    ]);
    expect(written.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(mirrorWrites(h, devItemId).slice(1)).toEqual([{ on: 'devItem', status: 'In review' }]);
  });

  it('a write that failed is written again by the next event', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    accept(h, proposalId);
    h.boards.failNext('rate_limited');

    await expect(h.mirror.proposalDecided(proposalId)).rejects.toMatchObject({
      category: 'rate_limited',
    });
    expect(await devItemOf(h)).toMatchObject({ decision: 'accepted', mirroredStatus: null });
    expect(await h.mirror.proposalDecided(proposalId)).toBe(1);
    expect(h.boards.devItems.get(devItemId)?.status).toBe('Queued');
  });

  it('matches the link update by its marker after a lost response and an expired key', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    accept(h, proposalId);
    h.boards.loseNextResponse();
    await expect(h.mirror.proposalDecided(proposalId)).rejects.toMatchObject({
      category: 'unavailable',
    });
    h.advance(31 * 60_000);
    h.boards.expireIdempotency();
    expect(await h.mirror.reconcile(h.connection.id)).toBe(1);
    expect(linkUpdates(h, devItemId)).toHaveLength(1);
    expect((await devItemOf(h))?.linkPosted).toBe(true);
    expect(h.boards.devItems.get(devItemId)?.status).toBe('Queued');
  });

  it('writes neither a second update nor a status for an unmapped transition', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    const workItemId = accept(h, proposalId);
    await h.mirror.proposalDecided(proposalId);
    move(h, workItemId, 'canceled');
    expect(await h.mirror.workItemChanged(workItemId)).toBe(0);
    expect(linkUpdates(h, devItemId)).toHaveLength(1);
    expect(mirrorWrites(h, devItemId)).toEqual([{ on: 'devItem', status: 'Queued' }]);
    expect(await h.links.open(h.connection.id)).toEqual([]);
  });

  it('uses mapped labels and skips a transition between states sharing a label', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    await h.connections.connect({
      ...h.connection,
      tokenSealed: 'v1:sealed',
      statusLabels: { Queued: 'Requirements', Designing: 'Requirements' },
    });
    const workItemId = accept(h, proposalId);
    expect(await h.mirror.proposalDecided(proposalId)).toBe(1);
    move(h, workItemId, 'in_progress');
    expect(await h.mirror.workItemChanged(workItemId)).toBe(0);
    expect(mirrorWrites(h, devItemId)).toEqual([{ on: 'devItem', status: 'Requirements' }]);
  });

  it('leaves Monday alone when the connection is outside its customer', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    accept(h, proposalId);
    h.work.proposers.clear();
    expect(await h.mirror.proposalDecided(proposalId)).toBe(0);
    expect(linkUpdates(h, devItemId)).toEqual([]);
    expect(mirrorWrites(h, devItemId)).toEqual([]);
  });

  it('writes nothing for a connection that is switched off', async () => {
    const h = await triageHarness();
    const { devItemId, proposalId } = await triaged(h);
    accept(h, proposalId);
    await h.connections.connect({ ...h.connection, tokenSealed: 'v1:sealed', enabled: false });

    expect(await h.mirror.proposalDecided(proposalId)).toBe(0);
    expect(mirrorWrites(h, devItemId)).toEqual([]);
  });
});

function direct(
  h: Harness,
  id: string = randomUUID(),
  createdAt = AFTER,
  opId: string | null = null,
) {
  h.work.items.set(id, {
    id,
    displayNumber: 'BUG-7',
    title: 'Direct work',
    description: 'Fix the report.',
    projectIds: [h.ids.project],
    createdAt,
    proposalId: null,
    proposalKey: null,
    opId,
  });
  h.work.owners.set(id, h.ids.customer);
  move(h, id, 'todo');
  return id;
}

async function directHarness() {
  const h = await triageHarness();
  h.connections.put({ ...h.connection, mirrorWorkFrom: TRIAGE_FROM });
  return h;
}

it('creates one owned subitem on a direct signal and shares the cap with tickets', async () => {
  const h = await directHarness();
  h.settings.max = 1;
  const id = direct(h);
  expect(await h.mirror.workItemChanged(id, h.ids.customer)).toBe(1);
  expect(await h.mirror.workItemChanged(id, h.ids.customer)).toBe(0);
  const [item] = h.boards.devItems.values();
  expect(item).toMatchObject({
    name: 'Direct work',
    productItemId: '31',
    description: 'Fix the report.',
    parentId: '11',
    ownerId: '41',
    moduleItemIds: ['33'],
    status: 'Queued',
  });
  expect(linkUpdates(h, item?.id ?? '')).toHaveLength(1);
  h.boards.addTicket({ id: '501', createdAt: AFTER });
  h.judge.answer(validNew());
  expect((await h.pass()).tickets[0]?.failure).toBe('work_capped');
  expect(h.callsOf('createSubitem')).toHaveLength(1);
});
it('skips old, unrelated, disabled and externally built work', async () => {
  const h = await directHarness();
  const id = direct(h);
  await h.mirror.workItemChanged(direct(h, randomUUID(), new Date(0)), h.ids.customer);
  await h.mirror.workItemChanged(id, h.ids.otherCustomer);
  h.connections.put(h.connection);
  await h.mirror.workItemChanged(id, h.ids.customer);
  h.connections.put({
    ...h.connection,
    mirrorWorkFrom: TRIAGE_FROM,
    modules: h.connection.modules.map((m) => ({ ...m, builtByRogo: false })),
  });
  await h.mirror.workItemChanged(id, h.ids.customer);
  expect(h.boards.devItems.size).toBe(0);
});
it.each([
  true,
  false,
])('leaves a proposal filing gap alone across reconciliation and reversed signals (%s)', async (first) => {
  const h = await directHarness();
  const { proposalId, devItemId } = await triaged(h);
  const id = direct(h, randomUUID(), AFTER, `proposal:${proposalId}`);
  await h.mirror.workItemChanged(id, h.ids.customer);
  await h.mirror.reconcile(h.connection.id);
  expect(h.callsOf('createItem')).toHaveLength(1);
  expect(h.callsOf('createSubitem')).toHaveLength(0);
  h.work.decide(proposalId, 'accepted', id);
  const detail = h.work.items.get(id);
  if (!detail) throw new Error('Missing work');
  h.work.items.set(id, {
    ...detail,
    proposalId,
    proposalKey: `monday:${h.connection.id}:${devItemId}`,
  });
  if (first) await h.mirror.proposalDecided(proposalId);
  await h.mirror.workItemChanged(id, h.ids.customer);
  if (!first) await h.mirror.proposalDecided(proposalId);
  expect(h.callsOf('createItem')).toHaveLength(1);
  expect(h.callsOf('createSubitem')).toHaveLength(0);
  expect(linkUpdates(h, devItemId)).toHaveLength(1);
});
it('repairs missed direct signals after the first stored page', async () => {
  const h = await directHarness();
  h.settings.max = 50;
  for (let n = 0; n < 26; n += 1) direct(h);
  await h.pass();
  expect(h.boards.devItems.size).toBe(25);
  await h.pass();
  expect(h.boards.devItems.size).toBe(26);
  await h.pass();
  expect(h.callsOf('createSubitem')).toHaveLength(26);
});

it('reserves one top-level item for direct work without a mapped parent', async () => {
  const h = await directHarness();
  h.connections.put({
    ...h.connection,
    mirrorWorkFrom: TRIAGE_FROM,
    modules: h.connection.modules.map((m) => ({ ...m, parentItemId: null })),
  });
  const id = direct(h);
  await h.mirror.workItemChanged(id, h.ids.customer);
  await h.mirror.reconcile(h.connection.id);
  expect(h.callsOf('createItem')).toHaveLength(1);
  expect([...h.boards.devItems.values()]).toMatchObject([
    {
      parentId: null,
      groupId: 'new',
      ownerId: '41',
      productItemId: '31',
      status: 'Queued',
      description: 'Fix the report.',
    },
  ]);
  expect(await h.links.byWorkItem(id)).toMatchObject([{ parentItemId: null, groupId: 'new' }]);
});

function restart(h: Harness) {
  return new TicketStatusMirror({
    ...h,
    report: vi.fn(),
    maxNewItemsPerDay: () => Promise.resolve(h.settings.max),
  });
}

it('checks the actual Monday item before posting or updating and recovers only after restoration', async () => {
  const h = await triageHarness();
  const { proposalId, devItemId } = await triaged(h);
  const workItemId = accept(h, proposalId, 'done');
  const sim = new MondaySimulator();
  const secrets = new SecretBox('fixture for the Monday status mirror');
  const boards = new MondayTicketBoards({ secrets, fetch: sim.fetch });
  const connection = {
    ...h.connection,
    tokenSealed: secrets.seal(SIM.token),
    developmentBoardId: SIM.developmentBoard,
    columns: SIM.columns,
  };
  h.connections.put(connection);
  const mirror = new TicketStatusMirror({
    ...h,
    boards,
    report: vi.fn(),
    maxNewItemsPerDay: () => Promise.resolve(10),
  });
  const item = sim.addItem({
    id: devItemId,
    boardId: SIM.developmentBoard,
    state: 'deleted',
    values: { [SIM.columns.devStatus]: { label: 'Requirements' } },
  });
  expect(await mirror.proposalDecided(proposalId)).toBe(0);
  item.state = 'archived';
  expect(await mirror.workItemChanged(workItemId)).toBe(0);
  expect(sim.requests.map((r) => r.operation)).toEqual(['RogoItemDetails', 'RogoItemDetails']);
  expect(await h.links.byProposal(proposalId)).toMatchObject({
    open: true,
    linkPosted: false,
    mirroredStatus: null,
  });
  item.state = 'active';
  expect(await mirror.reconcile(connection.id)).toBe(1);
  expect((await boards.itemStatuses(connection, [devItemId])).get(devItemId)).toBe('Done');
  expect(await mirror.reconcile(connection.id)).toBe(0);
  expect(
    sim.requests.filter((r) => r.query.startsWith('mutation')).map((r) => r.operation),
  ).toEqual(['RogoComment', 'RogoSetValues']);
});

it('skips a deleted target across events and restart, then mirrors once after restoration', async () => {
  const h = await triageHarness();
  const { proposalId, devItemId } = await triaged(h);
  const workItemId = accept(h, proposalId);
  await h.mirror.proposalDecided(proposalId);
  const item = h.boards.devItems.get(devItemId);
  if (!item) throw new Error('Missing fixture');
  h.boards.devItems.set(devItemId, { ...item, state: 'deleted' });
  move(h, workItemId, 'done');
  expect(await h.mirror.workItemChanged(workItemId)).toBe(0);
  const mirror = restart(h);
  expect(await mirror.reconcile(h.connection.id)).toBe(0);
  expect(mirrorWrites(h, devItemId)).toHaveLength(1);
  expect(await h.links.byProposal(proposalId)).toMatchObject({
    open: true,
    linkPosted: true,
    mirroredStatus: 'Queued',
  });
  h.boards.devItems.set(devItemId, item);
  expect(await mirror.reconcile(h.connection.id)).toBe(1);
  expect(await mirror.reconcile(h.connection.id)).toBe(0);
  expect(mirrorWrites(h, devItemId).slice(1)).toEqual([{ on: 'devItem', status: 'Done' }]);
  expect(linkUpdates(h, devItemId)).toHaveLength(1);
  expect(h.work.drafts).toHaveLength(1);
});

it('a rejected event leaves only the status pending across restart and retries with the same key', async () => {
  const h = await triageHarness();
  const { proposalId, devItemId } = await triaged(h);
  const workItemId = accept(h, proposalId);
  const status = vi
    .spyOn(h.boards, 'setColumns')
    .mockRejectedValueOnce(new TicketBoardError('rejected_value', 'Rejected'));
  const consumer = new TicketStatusConsumer({
    mirror: h.mirror,
    ordering: { proposalDecided: vi.fn() },
    enabled: () => Promise.resolve(true),
    workItemOfChangeRequest: () => Promise.resolve(null),
    logger: { warn: vi.fn() },
  });
  await consumer.consume({
    type: 'work.signal.proposal_decided',
    eventId: 'signal',
    correlationId: 'correlation',
    occurredAt: AFTER.toISOString(),
    changeRequestId: '',
    data: { proposalId },
  });
  expect(await h.links.byProposal(proposalId)).toMatchObject({
    linkPosted: true,
    mirroredStatus: null,
    workItemId,
    open: true,
  });
  const reads = h.callsOf('updatesSince').length;
  const mirror = restart(h);
  expect(await mirror.reconcile(h.connection.id)).toBe(1);
  expect(await mirror.reconcile(h.connection.id)).toBe(0);
  expect(h.callsOf('updatesSince')).toHaveLength(reads);
  expect(linkUpdates(h, devItemId)).toHaveLength(1);
  expect(status).toHaveBeenCalledTimes(2);
  expect(status.mock.calls[1]?.[3]).toBe(status.mock.calls[0]?.[3]);
  expect(h.boards.devItems.get(devItemId)?.status).toBe('Queued');
  move(h, workItemId, 'in_progress');
  await mirror.workItemChanged(workItemId);
  move(h, workItemId, 'todo');
  await mirror.workItemChanged(workItemId);
  expect(h.boards.devItems.get(devItemId)?.status).toBe('Queued');
  expect(status.mock.calls[3]?.[3]).not.toBe(status.mock.calls[0]?.[3]);
});

it.each([
  new TicketBoardError('rejected_value', 'Rejected'),
  new Error('Unexpected item failure'),
])('a failed update leaves the next link and completion eligible in this same sweep (%s)', async (failure) => {
  const h = await triageHarness();
  const bad = await triaged(h);
  h.boards.addTicket({ id: '502', createdAt: AFTER });
  h.judge.answerFor('502', validNew());
  await h.pass();
  const rows = await h.links.open(h.connection.id);
  const healthy = rows.find((row) => row.ticketId === '502');
  if (!healthy?.proposalId || !healthy.devItemId) throw new Error('Missing proposal');
  accept(h, bad.proposalId, 'done');
  accept(h, healthy.proposalId, 'done');
  vi.spyOn(h.boards, 'setColumns').mockRejectedValueOnce(failure);
  expect(await h.pass()).toEqual({
    status: 'done',
    tickets: [{ ticketId: '502', outcome: 'done' }],
  });
  expect(h.boards.devItems.get(healthy.devItemId)?.status).toBe('Done');
  expect(h.boards.tickets.get('501')?.status).toBe('Triaged');
  expect(await h.links.open(h.connection.id)).toMatchObject([
    { devItemId: bad.devItemId, open: true, linkPosted: true },
  ]);
  expect(await h.failures.all()).toEqual([]);
  expect(await h.pass()).toEqual({
    status: 'done',
    tickets: [{ ticketId: '501', outcome: 'done' }],
  });
  expect(await h.pass()).toEqual({ status: 'done', tickets: [] });
  expect(linkUpdates(h, bad.devItemId)).toHaveLength(1);
  expect(h.work.drafts).toHaveLength(2);
});

it('the next sweep finds a failed direct status even after paging past its work item', async () => {
  const h = await directHarness();
  h.settings.max = 50;
  for (let i = 0; i < 25; i++) direct(h);
  const id = direct(h);
  vi.spyOn(h.boards, 'setColumns').mockRejectedValueOnce(
    new TicketBoardError('rejected_value', 'Rejected'),
  );
  await h.pass();
  const [link] = await h.links.byWorkItem(id);
  expect(link).toMatchObject({ open: true, linkPosted: true, mirroredStatus: null });
  expect(await h.cursors.get(`product.ticket-work:${h.connection.id}`)).toBeTruthy();
  await restart(h).reconcile(h.connection.id);
  expect(await h.links.byWorkItem(id)).toMatchObject([{ mirroredStatus: 'Queued' }]);
  expect(h.callsOf('createSubitem')).toHaveLength(26);
  expect(h.callsOf('comment')).toHaveLength(26);
});

it.each([
  'refused',
  'rate_limited',
  'timeout',
  'unavailable',
] as const)('propagates %s from the mirror and keeps the link open', async (category) => {
  const h = await triageHarness();
  const { proposalId } = await triaged(h);
  accept(h, proposalId);
  vi.spyOn(h.boards, 'setColumns').mockRejectedValueOnce(new TicketBoardError(category, 'Failed'));
  await expect(h.mirror.reconcile(h.connection.id)).rejects.toMatchObject({ category });
  expect(await h.links.byProposal(proposalId)).toMatchObject({
    open: true,
    linkPosted: true,
    mirroredStatus: null,
  });
});

it('manual recovery reports rejected work and repairs only the missing status', async () => {
  const h = await triageHarness();
  const { devItemId, proposalId } = await triaged(h);
  const id = accept(h, proposalId);
  await h.mirror.proposalDecided(proposalId);
  move(h, id, 'done');
  vi.spyOn(h.boards, 'setColumns').mockRejectedValueOnce(
    new TicketBoardError('rejected_value', 'Rejected'),
  );
  await expect(h.mirror.runOne(h.connection.id, id)).rejects.toMatchObject({
    category: 'rejected_value',
  });
  expect(await h.links.byProposal(proposalId)).toMatchObject({
    linkPosted: true,
    mirroredStatus: 'Queued',
    open: true,
  });
  expect(await h.mirror.runOne(h.connection.id, id)).toBe(1);
  expect(await h.mirror.runOne(h.connection.id, id)).toBe(0);
  expect(linkUpdates(h, devItemId)).toHaveLength(1);
  expect(h.boards.devItems.get(devItemId)?.status).toBe('Done');
  expect(h.work.drafts).toHaveLength(1);
});
