import { expect, it, vi } from 'vitest';

import { ticketDone } from '../../../src/product/core/tickets/ticket-done.js';
import { triageHarness } from './ticket-triage.fixture.js';

it('requires real work and every linked status, excluding the catch-all', async () => {
  const h = await triageHarness();
  const ticket = h.boards.addTicket({ id: '1', status: 'Triaged', devItemIds: ['999', '2', '3'] });
  const statuses = new Map([
    ['2', 'Done'],
    ['3', 'Done'],
  ]);
  expect(ticketDone(h.connection, ticket, statuses)).toBe(true);
  for (const over of [
    { childCount: 1 },
    { parentChecked: true },
    { devItemIds: [] },
    { devItemIds: ['999'] },
    { devItemIds: ['4'] },
    { status: 'Withdrawn' },
    { status: 'Deferred' },
  ])
    expect(ticketDone(h.connection, { ...ticket, ...over }, statuses)).toBe(false);
  for (const status of ['Building', 'Canceled', '']) {
    statuses.set('3', status);
    expect(ticketDone(h.connection, ticket, statuses)).toBe(false);
  }
});

async function placed(status = 'Triaged') {
  const h = await triageHarness();
  h.boards.addTicket({ id: '1' });
  h.boards.addDevItem({
    id: '2',
    status: 'Building',
    ticketIds: status === 'Duplicate' ? ['99'] : [],
  });
  h.judge.answer({ placements: [{ existingId: '2' }] });
  await h.pass();
  expect(h.boards.tickets.get('1')?.status).toBe(status);
  h.boards.addDevItem({ id: '2', status: 'Done' });
  h.boards.calls.length = 0;
  return h;
}

it.each([
  'Triaged',
  'Duplicate',
])('finishes only the ticket Rogo moved to %s with mirroring off', async (status) => {
  const h = await placed(status);
  h.boards.addTicket({ id: '3', status, devItemIds: ['2'] });
  await h.pass();
  await h.pass();
  expect(h.boards.tickets.get('1')?.status).toBe('Done');
  expect(h.boards.tickets.get('3')?.status).toBe(status);
  expect(h.callsOf('setColumns')).toHaveLength(1);
  expect(await h.store.doneCandidates(h.connection.id)).toEqual([]);
});

it('does not claim a human Status change during placement', async () => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '1' });
  h.boards.addDevItem({ id: '2', status: 'Building' });
  h.judge.answer({ placements: [{ existingId: '2' }] });
  const link = h.boards.setTicketLinks.bind(h.boards);
  vi.spyOn(h.boards, 'setTicketLinks').mockImplementationOnce(async (...args) => {
    await link(...args);
    h.boards.addTicket({ id: '1', status: 'Triaged', devItemIds: ['2'] });
  });
  await h.pass();
  const record = await h.store.get(h.connection.id, '1');
  expect(record?.operations.find((op) => op.kind === 'set_status')).toMatchObject({
    applied: false,
  });
  h.boards.addDevItem({ id: '2', status: 'Done' });
  await h.pass();
  expect(h.boards.tickets.get('1')?.status).toBe('Triaged');
});
it('retires eligibility when a person changes the label', async () => {
  const h = await placed();
  h.boards.addTicket({ id: '1', status: 'Duplicate', devItemIds: ['2'] });
  await h.pass();
  expect(h.callsOf('setColumns')).toHaveLength(0);
  expect(await h.store.doneCandidates(h.connection.id)).toEqual([]);
});

it.each([
  { status: 'Deferred' },
  { devItemIds: ['2', '3'] },
  { parentChecked: true },
])('checks the ticket after reading work %j', async (change) => {
  const h = await placed();
  const statuses = vi.spyOn(h.boards, 'itemStatuses').mockImplementationOnce(() => {
    h.boards.addTicket({ id: '1', status: 'Triaged', devItemIds: ['2'], ...change });
    return Promise.resolve(new Map([['2', 'Done']]));
  });
  await h.pass();
  expect(statuses).toHaveBeenCalledTimes(1);
  expect(h.callsOf('setColumns')).toHaveLength(0);
});

it('does not repeat a Done write when the response was lost', async () => {
  const h = await placed();
  h.boards.loseNextResponse();
  await h.pass();
  expect(h.boards.tickets.get('1')?.status).toBe('Done');
  await h.pass();
  expect(h.callsOf('setColumns')).toHaveLength(1);
  expect(await h.store.doneCandidates(h.connection.id)).toEqual([]);
});
