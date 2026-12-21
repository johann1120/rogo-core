import { expect, it, vi } from 'vitest';
import { TicketTriageService } from '../../../src/product/core/tickets/TicketTriageService.js';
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

it.each([
  'Triaged',
  'Duplicate',
])('sees manual completion with direct mirroring off from %s', async (status) => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '1', status, devItemIds: ['2'] });
  h.boards.addDevItem({ id: '2', status: 'Building' });
  const service = new TicketTriageService({
    ...h.service.deps,
    doneCandidates: () => Promise.resolve(['1']),
  });
  const pass = () => service.pass(h.connection.id, new AbortController().signal);
  await pass();
  expect(h.boards.tickets.get('1')?.status).toBe(status);
  h.boards.addDevItem({ id: '2', status: 'Done' });
  await pass();
  await pass();
  expect(h.boards.tickets.get('1')?.status).toBe('Done');
  expect(h.callsOf('setColumns')).toHaveLength(1);
});
it.each([
  { status: 'Deferred' },
  { devItemIds: ['2', '3'] },
  { parentChecked: true },
])('checks the ticket after reading work %j', async (change) => {
  const h = await triageHarness();
  const ticket = h.boards.addTicket({ id: '1', status: 'Triaged', devItemIds: ['2'] });
  vi.spyOn(h.boards, 'itemStatuses').mockImplementationOnce(() => {
    h.boards.addTicket({ ...ticket, ...change });
    return Promise.resolve(new Map([['2', 'Done']]));
  });
  const service = new TicketTriageService({
    ...h.service.deps,
    doneCandidates: () => Promise.resolve(['1']),
  });
  await service.pass(h.connection.id, new AbortController().signal);
  expect(h.callsOf('setColumns')).toHaveLength(0);
});
