import { expect, it, vi } from 'vitest';
import { FakeTicketPreviews } from '../../../src/product/core/ports/__fakes__/FakeTicketPreviews.js';
import { TicketTriagePreview } from '../../../src/product/core/tickets/TicketTriagePreview.js';
import { FakeSweepLeases } from '../../../src/shared/core/ports/__fakes__/FakeSweepLeases.js';
import { REPORTER, triageHarness, validNew } from './ticket-triage.fixture.js';

async function harness() {
  const h = await triageHarness();
  const connectionId = h.connection.id;
  const previews = new FakeTicketPreviews();
  const control = new TicketTriagePreview(
    h.service.deps,
    h.mirror,
    previews,
    new FakeSweepLeases(),
  );
  h.boards.addTicket({ id: '501', createdAt: new Date(0) });
  h.boards.addDevItem({ id: '11', moduleItemIds: ['33'] });
  const preview = () => control.of(connectionId, '501');
  const run = (previewId: string) => control.run({ connectionId, previewId });
  return { ...h, control, connectionId, preview, run, previews };
}
it('runs exactly one stored plan for an old ticket, leaving another pending retry untouched', async () => {
  const h = await harness();
  h.boards.addTicket({ id: '502' });
  h.judge.answer(validNew(), validNew());
  h.boards.loseNextResponse();
  await h.pass();
  const pending = await h.store.get(h.connectionId, '502');
  expect(pending?.state).toBe('planned');
  h.boards.calls.length = 0;
  const { previewId, lines } = await h.preview();
  expect(lines[0]).toContain('owner 41');
  expect(h.boards.calls.some((c) => c.operationId)).toBe(false);
  expect(await h.store.get(h.connectionId, '501')).toBeNull();
  const saved = await h.previews.get(h.connectionId, previewId);
  await h.run(previewId);
  expect(h.judge.questions).toHaveLength(2);
  expect(h.boards.calls.flatMap((c) => (c.operationId ? [c.operationId] : []))).toEqual(
    saved?.document.operations.filter((o) => o.kind !== 'propose').map((o) => o.id),
  );
  expect(h.callsOf('candidates')).toHaveLength(0);
  expect(await h.store.get(h.connectionId, '502')).toEqual(pending);
  await expect(h.run(previewId)).rejects.toMatchObject({ code: 'PREVIEW_STALE' });
});
it.each([
  'reply',
  'parent',
  'map',
  'ticket',
  'limit',
  'expiry',
])('refuses changes to %s without writing', async (change) => {
  const h = await harness();
  h.judge.answer(validNew());
  const { previewId } = await h.preview();
  if (change === 'limit') h.settings.summaryMaxLength = 79;
  if (change === 'reply') h.boards.addUpdate('501', { authorId: REPORTER, text: 'Changed' });
  if (change === 'parent') h.boards.addDevItem({ id: '11', status: 'Done' });
  if (change === 'map')
    h.connections.put({
      ...h.connection,
      modules: h.connection.modules.map((m) => ({ ...m, ownerId: '43' })),
    });
  if (change === 'ticket') h.boards.addTicket({ id: '501', status: 'Withdrawn' });
  if (change === 'expiry') h.advance(16 * 60_000);
  await expect(h.run(previewId)).rejects.toMatchObject({ code: 'PREVIEW_STALE' });
  expect(h.boards.calls.some((c) => c.operationId)).toBe(false);
  expect(await h.store.get(h.connectionId, '501')).toBeNull();
});
it('checks board membership before evidence and scope before either action', async () => {
  const h = await harness();
  await expect(h.control.of(h.connectionId, '11')).rejects.toMatchObject({
    code: 'TICKET_NOT_ON_BOARD',
  });
  expect(h.boards.calls.map((c) => c.method)).toEqual(['ticket']);
  h.judge.answer(validNew());
  const { previewId } = await h.preview();
  h.work.proposers.clear();
  await expect(h.preview()).rejects.toMatchObject({ code: 'OUTSIDE_CUSTOMER' });
  await expect(h.run(previewId)).rejects.toMatchObject({ code: 'OUTSIDE_CUSTOMER' });
});
it('previews a retry and a later answer without another judgment', async () => {
  const h = await harness();
  h.judge.answer(validNew({ questions: ['Where?'] }));
  const first = await h.preview();
  h.boards.loseNextResponse();
  await expect(h.run(first.previewId)).rejects.toMatchObject({ code: 'BOARD_UNAVAILABLE' });
  const retry = await h.preview();
  await h.run(retry.previewId);
  h.boards.addUpdate('501', { authorId: REPORTER, text: 'At home' });
  const answer = await h.preview();
  expect(answer.lines).toHaveLength(1);
  expect(answer.lines[0]).toContain('At home');
  await h.run(answer.previewId);
  expect(h.judge.questions).toHaveLength(1);
  expect(await h.store.awaitingReply(h.connectionId)).toHaveLength(0);
});

it('describes text and placement and refuses a ticket that became a parent', async () => {
  const h = await harness();
  const ticket = h.boards.addTicket({ id: '501', name: 'x'.repeat(81), createdAt: new Date(0) });
  h.judge.answer(validNew({ ticketSummary: 'Short' }));
  const result = await h.preview();
  expect(result.lines.join(' ')).toContain('Summary shortened');
  expect(result.lines.join(' ')).toContain('new top-level item in new');
  h.boards.addTicket({ ...ticket, parentChecked: true });
  await expect(h.run(result.previewId)).rejects.toThrow();
  await expect(h.preview()).rejects.toThrow();
  expect(h.boards.calls.filter((call) => call.operationId)).toEqual([]);
});

it.each([
  true,
  false,
])('checks cited files at the current head before applying a preview (unchanged %s)', async (unchanged) => {
  const h = await harness();
  const judge = h.judge.judge.bind(h.judge);
  vi.spyOn(h.judge, 'judge').mockImplementation((question, accept) => {
    if (!question.evaluation) throw new Error('Missing evaluation');
    question.evaluation.findings = [
      {
        repositoryId: h.ids.repository,
        revision: 'a'.repeat(40),
        aliases: ['Portal'],
        sessionId: 'session',
        responsibilities: 'Export',
        finding: 'Export',
        status: 'supported',
        uncertainty: '',
        evidence: [{ path: 'export.ts', fromLine: 1, toLine: 2 }],
      },
    ];
    return judge(question, accept);
  });
  h.judge.answer(validNew());
  const currentEvidence = vi.fn(() => Promise.resolve(unchanged));
  const control = new TicketTriagePreview(
    { ...h.service.deps, currentEvidence },
    h.mirror,
    h.previews,
    new FakeSweepLeases(),
  );
  const { previewId } = await control.of(h.connectionId, '501');
  const run = control.run({ connectionId: h.connectionId, previewId });
  if (unchanged) await expect(run).resolves.toMatchObject({ outcome: 'triaged' });
  else {
    await expect(run).rejects.toMatchObject({ code: 'PREVIEW_STALE' });
    expect(h.boards.calls.some((c) => c.operationId)).toBe(false);
    expect(await h.store.get(h.connectionId, '501')).toBeNull();
  }
  expect(currentEvidence).toHaveBeenCalledWith(h.ids.repository, 'a'.repeat(40), ['export.ts']);
});
