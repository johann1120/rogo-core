import { expect, it, vi } from 'vitest';
import { TRIAGE_FROM, triageHarness, validNew } from './ticket-triage.fixture.js';

it('defers a fresh ticket without spending an attempt when less than thirty minutes remain', async () => {
  const h = await triageHarness();
  for (const id of ['501', '502'])
    h.boards.addTicket({ id, createdAt: new Date(TRIAGE_FROM.getTime() + 60_000) });
  h.judge.answer(validNew(), validNew());
  const judge = h.judge.judge.bind(h.judge);
  vi.spyOn(h.judge, 'judge').mockImplementationOnce((question, accept) => {
    h.advance(30 * 60_000);
    return judge(question, accept);
  });
  await h.pass();
  expect(h.judge.questions).toHaveLength(1);
  expect(await h.failures.list(h.connection.id)).toEqual([]);
  await h.pass();
  expect(h.judge.questions.map((q) => q.ticket.id)).toEqual(['501', '502']);
});

it('does not apply an answer arriving beyond the pass deadline or charge the ticket', async () => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '501', createdAt: new Date(TRIAGE_FROM.getTime() + 60_000) });
  h.judge.answer(validNew(), validNew());
  const judge = h.judge.judge.bind(h.judge);
  vi.spyOn(h.judge, 'judge').mockImplementationOnce((question, accept) => {
    h.advance(59 * 60_000);
    return judge(question, accept);
  });
  expect((await h.pass()).status).toBe('stopped');
  expect(await h.failures.list(h.connection.id)).toEqual([]);
  expect(h.boards.devItems.size).toBe(0);
  expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
});
