import { expect, it } from 'vitest';
import { createOnce, postOnce } from '../../../src/product/core/tickets/board-writes.js';
import { reserveSubitem } from '../../../src/product/core/tickets/reserve-subitem.js';
import { triageHarness } from './ticket-triage.fixture.js';

it('never adopts a same-name child or creates again after the replay window', async () => {
  const { boards, connection, clock } = await triageHarness();
  const operation = {
    id: 'op',
    parentItemId: '100',
    draft: { name: 'Task', moduleItemId: '10', type: null, ownerId: '1' },
  };
  boards.addDevItem({ id: '100' });
  const at = clock.at;
  boards.loseNextResponse();
  await expect(createOnce(boards, connection, operation, at, at)).rejects.toThrow();
  boards.expireIdempotency();
  expect(
    await createOnce(boards, connection, operation, at, new Date(at.getTime() + 1_800_000)),
  ).toMatchObject({ kind: 'needs_operator', candidates: [{ creatorId: boards.meId }] });
  expect(boards.devItems.size).toBe(2);
});
it('resumes each update independently by operation marker', async () => {
  const { boards, connection, clock } = await triageHarness();
  boards.addTicket({ id: '10' });
  const at = clock.at;
  const post = (id: string) =>
    postOnce(boards, connection, '10', { id, body: 'Question', mentionUserIds: [] }, at);
  await post('reason');
  await post('question');
  boards.expireIdempotency();
  await post('question');
  expect(boards.updates.get('10')).toHaveLength(2);
});

it('shares the cap and replays the reserved group after a lost create response', async () => {
  const h = await triageHarness();
  h.settings.max = 1;
  const op = {
    id: 'op',
    parentItemId: null,
    groupId: 'new',
    draft: { name: 'Work', moduleItemId: '33', ownerId: '41', type: null },
  };
  const origin = { ticketId: '501', workItemId: null, open: true };
  const create = () => reserveSubitem(h.service.deps, h.connection, op, origin);
  h.boards.loseNextResponse();
  await expect(create()).rejects.toThrow();
  expect(await create()).toMatchObject({ kind: 'created' });
  expect(
    await reserveSubitem(
      h.service.deps,
      h.connection,
      { ...op, id: 'other', parentItemId: '11' },
      origin,
    ),
  ).toEqual({ kind: 'work_capped' });
  expect(h.boards.devItems.size).toBe(1);
  const now = h.clock.at;
  expect(
    await createOnce(h.boards, h.connection, op, new Date(now.getTime() - 1_800_000), now),
  ).toMatchObject({ kind: 'needs_operator', candidates: [{ creatorId: h.boards.meId }] });
});
