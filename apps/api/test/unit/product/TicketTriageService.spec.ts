import { randomUUID } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { TicketBoardError } from '../../../src/product/core/ports/TicketBoards.port.js';
import { TicketWorkError } from '../../../src/product/core/ports/TicketWork.port.js';
import {
  ENRICHMENT,
  ME,
  REPORTER,
  TRIAGE_FROM,
  triageHarness,
  validNew,
} from './ticket-triage.fixture.js';

const DAY_MS = 86_400_000;
const AFTER = new Date(TRIAGE_FROM.getTime() + 60_000);
const SECRET_TEXT = 'My card 4111 1111 1111 1111 was charged twice';
const REPORTER_EMAIL = 'ada.reporter@northwind.example';

describe('TicketTriageService.pass', () => {
  it('triages, asks, routes unsorted tickets and links a duplicate in one pass', async () => {
    const h = await triageHarness();
    h.boards.addDevItem({ id: '601', name: 'Export rewrite', ticketIds: ['490'] });
    h.boards.addTicket({ id: '501', name: 'Export fails', reporterId: REPORTER, createdAt: AFTER });
    h.boards.addTicket({ id: '502', name: 'It is broken', reporterId: REPORTER, createdAt: AFTER });
    h.boards.addTicket({ id: '503', name: 'asdf', createdAt: AFTER });
    h.boards.addTicket({ id: '504', name: 'Export again', createdAt: AFTER });
    h.judge.answerFor('501', validNew());
    h.judge.answerFor('502', {
      unsorted: 'Nothing says what is broken.',
      questions: ['What did you expect to happen?'],
    });
    h.judge.answerFor('503', { unsorted: 'A test entry.' });
    h.judge.answerFor('504', {
      placements: [{ existingId: '601' }],
    });

    const summary = await h.pass();

    expect(summary.status).toBe('done');
    expect(summary.tickets).toEqual([
      { ticketId: '501', outcome: 'triaged' },
      { ticketId: '502', outcome: 'unsorted' },
      { ticketId: '503', outcome: 'unsorted' },
      { ticketId: '504', outcome: 'duplicate' },
    ]);
    expect([...h.boards.tickets.values()].map((ticket) => ticket.status)).toEqual([
      'Triaged',
      'Triaged',
      'Triaged',
      'Duplicate',
    ]);
    const created = [...h.boards.devItems.values()].find((item) => item.id !== '601');
    expect(created).toMatchObject({
      name: 'Export fails past twelve months',
      parentId: null,
      groupId: 'new',
      status: 'Queued',
      productItemId: '31',
      description: 'Page the export.',
      moduleItemIds: ['33'],
      type: 'Bug',
      ownerId: '41',
      ticketIds: ['501'],
    });
    expect(h.boards.updates.get(created?.id ?? '')?.[0]).toMatchObject({ authorId: ME });
    expect(h.boards.updates.get(created?.id ?? '')?.[0]?.text).toContain('Page the export.');
    expect(h.boards.updates.get('502')?.[1]?.text).toContain(`@${REPORTER}`);
    expect(h.boards.updates.get('502')?.[1]?.text).toContain('What did you expect to happen?');
    expect(h.boards.updates.get('503')?.[0]?.text).toContain('A test entry.');
    expect(h.boards.updates.get('503')?.[0]?.text).not.toContain('@');
    expect(h.boards.devItems.get('601')?.ticketIds.toSorted((a, b) => a.localeCompare(b))).toEqual([
      '490',
      '504',
    ]);
    expect(await h.store.get(h.connection.id, '501')).toMatchObject({
      state: 'triaged',
      round: 1,
      devItems: [{ id: created?.id, created: true, projectLabel: 'Portal' }],
    });
    expect(await h.store.get(h.connection.id, '504')).toMatchObject({
      state: 'duplicate',
      devItems: [{ id: '601', created: false }],
    });
    expect((await h.store.get(h.connection.id, '502'))?.questionRounds).toHaveLength(1);
  });

  it('leaves a new ticket alone until it has gone unchanged for the wait after edit', async () => {
    const h = await triageHarness({ waitAfterEditMinutes: 10 });
    const at = h.clock.at.getTime();
    h.boards.addTicket({ id: '501', name: 'Export fails', createdAt: AFTER });
    h.boards.addTicket({ id: '502', name: 'Export again', createdAt: AFTER });
    h.boards.ticketUpdatedAt.set('501', new Date(at - 11 * 60_000));
    h.boards.ticketUpdatedAt.set('502', new Date(at - 3 * 60_000));
    h.judge.answerFor('501', validNew());
    h.judge.answerFor('502', validNew());

    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
    expect(await h.store.get(h.connection.id, '502')).toBeNull();

    h.advance(8 * 60_000);
    expect((await h.pass()).tickets).toEqual([{ ticketId: '502', outcome: 'triaged' }]);
  });

  it('persists the operations before the first write and sets the Triage column last', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.answerFor('501', validNew());
    const states: (string | undefined)[] = [];
    const createItem = h.boards.createItem.bind(h.boards);
    vi.spyOn(h.boards, 'createItem').mockImplementation(async (...args) => {
      const stored = await h.store.get(h.connection.id, '501');
      states.push(stored?.state, String(stored?.operations.length));
      return createItem(...args);
    });
    await h.pass();
    expect(states).toEqual(['planned', '6']);
    const writes = h.boards.calls
      .filter((call) => call.operationId !== undefined)
      .map((call) => call.method);
    expect(writes).toEqual(['createItem', 'comment', 'setTicketLinks', 'setColumns', 'setColumns']);
    const stored = await h.store.get(h.connection.id, '501');
    expect(
      h.boards.calls
        .filter((call) => call.operationId !== undefined)
        .map((call) => call.operationId?.split(':')[0]),
    ).toEqual(
      stored?.operations
        .filter((operation) => operation.kind !== 'propose')
        .map((operation) => operation.id),
    );
  });

  it('proposes the Rogo work of a new item once the ticket is triaged, and records the proposal', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', name: 'Statement export fails', createdAt: AFTER });
    h.judge.answerFor('501', validNew());
    let triageAtPropose: string | null | undefined;
    const propose = h.work.propose.bind(h.work);
    vi.spyOn(h.work, 'propose').mockImplementation(async (draft) => {
      triageAtPropose = (await h.boards.ticket(h.connection, '501'))?.status;
      return propose(draft);
    });

    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
    expect(triageAtPropose).toBe('Triaged');
    const stored = await h.store.get(h.connection.id, '501');
    const [item] = stored?.devItems ?? [];
    expect(h.work.drafts).toEqual([
      {
        systemId: h.ids.system,
        key: `monday:${h.connection.id}:${item?.id ?? ''}`,
        projectId: h.ids.project,
        kind: 'bug',
        title: 'Export fails past twelve months',
        description: expect.stringContaining('Exporting more than a year'),
        expected: 'Page the export.',
        steps: null,
        rationale:
          'Triaged from Monday ticket 501: Exporting more than a year of statements ends in an error page.',
      },
    ]);
    const proposal = h.work.proposalOfKey(
      h.ids.system,
      `monday:${h.connection.id}:${item?.id ?? ''}`,
    );
    expect(item?.created).toBe(true);
    expect(await h.links.byProposal(proposal?.id ?? '')).toMatchObject({
      proposalId: proposal?.id,
      decision: 'pending',
      workItemId: null,
    });
    expect(await h.links.open(h.connection.id)).toHaveLength(1);

    await h.pass();
    expect(h.work.drafts).toHaveLength(1);
  });

  it('retries a proposal that failed on the next pass, the ticket already triaged, and records a decline as final', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.answerFor('501', validNew());
    h.work.failNext(new TicketWorkError('refused', 'No proposals customer'));

    const first = await h.pass();
    expect(first.tickets).toEqual([
      { ticketId: '501', outcome: 'failed', failure: 'work_refused' },
    ]);
    expect((await h.boards.ticket(h.connection, '501'))?.status).toBe('Triaged');
    expect((await h.store.get(h.connection.id, '501'))?.state).toBe('planned');
    expect(h.callsOf('createItem')).toHaveLength(1);

    const second = await h.pass();
    expect(second.tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
    expect(h.callsOf('createItem')).toHaveLength(1);
    expect(h.judge.questions).toHaveLength(1);
    const [item] = await h.links.open(h.connection.id);
    expect(item?.decision).toBe('pending');

    const other = await triageHarness();
    other.boards.addTicket({ id: '502', createdAt: AFTER });
    other.judge.answerFor('502', validNew());
    const declined = other.work.propose.bind(other.work);
    vi.spyOn(other.work, 'propose').mockImplementation(async (draft) => {
      const proposal = await declined(draft);
      other.work.decide(proposal.id, 'declined');
      return { ...proposal, decision: 'declined' };
    });
    await other.pass();
    const record = await other.store.get(other.connection.id, '502');
    const refused = await other.links.get(other.connection.id, record?.operations[0]?.id ?? '');
    expect(refused).toMatchObject({ decision: 'declined', workItemId: null });
    expect(await other.links.open(other.connection.id)).toEqual([]);
  });

  it('resumes after a write whose response was lost, without a second Development item', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.answerFor('501', validNew());
    h.boards.loseNextResponse();

    const first = await h.pass();
    expect(first.tickets).toEqual([
      { ticketId: '501', outcome: 'failed', failure: 'board_unavailable' },
    ]);
    expect(h.boards.devItems.size).toBe(1);
    expect((await h.store.get(h.connection.id, '501'))?.state).toBe('planned');
    expect(h.boards.tickets.get('501')?.status).toBeNull();

    const second = await h.pass();
    expect(second.tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
    expect(h.boards.devItems.size).toBe(1);
    expect(h.judge.questions).toHaveLength(1);
    expect(h.boards.tickets.get('501')?.status).toBe('Triaged');
    const [item] = h.boards.devItems.values();
    expect(item?.ticketIds).toEqual(['501']);
    expect(h.boards.updates.get(item?.id ?? '')).toHaveLength(1);
  });

  it('reconciles by comment marker when the retry comes after the idempotency window', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.answerFor('501', validNew());
    const comment = h.boards.comment.bind(h.boards);
    vi.spyOn(h.boards, 'comment').mockImplementationOnce(async (...args) => {
      await comment(...args);
      throw new TicketBoardError('timeout', 'Monday did not answer in time.');
    });

    expect((await h.pass()).tickets).toEqual([
      { ticketId: '501', outcome: 'failed', failure: 'board_timeout' },
    ]);
    h.boards.expireIdempotency();
    h.advance(45 * 60_000);

    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
    expect(h.boards.devItems.size).toBe(1);
    const [item] = h.boards.devItems.values();
    expect(h.boards.updates.get(item?.id ?? '')).toHaveLength(1);
    expect(h.callsOf('createItem')).toHaveLength(1);
  });

  it('does not count Rogo’s own comment as a reply', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '502', reporterId: REPORTER, createdAt: AFTER });
    h.judge.answerFor('502', {
      unsorted: 'Unclear.',
      questions: ['Which browser?'],
    });
    await h.pass();
    h.boards.addUpdate('502', { authorId: ME, text: 'A note from Rogo itself.' });

    expect((await h.pass()).tickets).toEqual([]);
    expect(h.judge.questions).toHaveLength(1);
    expect((await h.store.get(h.connection.id, '502'))?.state).toBe('unsorted');
  });

  it('re-triages on a reply, and reminds once per question round', async () => {
    const h = await triageHarness({ reminderDays: 3 });
    h.boards.addTicket({ id: '502', reporterId: REPORTER, createdAt: AFTER });
    h.judge.answerFor(
      '502',
      { unsorted: 'Unclear.', questions: ['Which browser?'] },
      { unsorted: 'Still unclear.', questions: ['Which version?'] },
      validNew(),
    );
    await h.pass();
    expect(h.boards.updates.get('502')).toHaveLength(2);

    h.advance(2 * DAY_MS);
    expect((await h.pass()).tickets).toEqual([]);
    h.advance(2 * DAY_MS);
    expect((await h.pass()).tickets).toEqual([{ ticketId: '502', outcome: 'reminded' }]);
    expect(h.boards.updates.get('502')).toHaveLength(3);
    expect(h.boards.updates.get('502')?.[2]?.text).toContain(`@${REPORTER}`);
    h.advance(10 * DAY_MS);
    expect((await h.pass()).tickets).toEqual([]);
    expect(h.boards.updates.get('502')).toHaveLength(3);
    expect(h.boards.tickets.get('502')?.status).toBe('Triaged');

    h.boards.addUpdate('502', { authorId: REPORTER, text: 'Firefox.' });
    expect((await h.pass()).tickets).toEqual([{ ticketId: '502', outcome: 'unsorted' }]);
    const second = await h.store.get(h.connection.id, '502');
    expect(second).toMatchObject({ state: 'unsorted', round: 2 });
    expect(second?.lastReplyAt).toBeInstanceOf(Date);
    expect(second?.questionRounds).toHaveLength(2);
    expect(second?.questionRounds[0]?.remindedAt).toBeInstanceOf(Date);
    expect(second?.questionRounds[1]?.remindedAt).toBeNull();
    expect(h.judge.questions.at(-1)?.conversation.map((entry) => entry.fromRogo)).toEqual([
      true,
      true,
      true,
      false,
    ]);

    h.advance(4 * DAY_MS);
    expect((await h.pass()).tickets).toEqual([{ ticketId: '502', outcome: 'reminded' }]);
    h.advance(4 * DAY_MS);
    expect((await h.pass()).tickets).toEqual([]);
    expect(
      (await h.store.get(h.connection.id, '502'))?.questionRounds.map(
        (round) => round.remindedAt !== null,
      ),
    ).toEqual([true, true]);

    h.boards.addUpdate('502', { authorId: REPORTER, text: 'Version 128.' });
    expect((await h.pass()).tickets).toEqual([{ ticketId: '502', outcome: 'triaged' }]);
    expect(h.boards.tickets.get('502')?.status).toBe('Triaged');
    expect(h.boards.devItems.size).toBe(1);
  });

  it.each([1, 12])('reads %i waiting tickets with the same number of calls', async (count) => {
    const h = await triageHarness({ maxJudged: count });
    for (let i = 0; i < count; i += 1) {
      const id = String(501 + i);
      h.boards.addTicket({ id, createdAt: AFTER });
      h.judge.answerFor(id, { unsorted: 'Unclear.', questions: ['Which?'] });
    }
    await h.pass();
    h.boards.calls.length = 0;
    expect((await h.pass()).tickets).toEqual([]);
    expect(h.boards.calls.map((call) => call.method)).toEqual([
      'me',
      'ticketsRead',
      'updatesSinceEach',
      'candidates',
      'ticketsRead',
      'itemStatuses',
    ]);
  });

  it('reads one by one when the batch cannot be read, so one bad ticket fails alone', async () => {
    const h = await triageHarness();
    for (const id of ['501', '502']) {
      h.boards.addTicket({ id, createdAt: AFTER });
      h.judge.answerFor(id, { unsorted: 'Unclear.', questions: ['Which?'] }, validNew());
    }
    await h.pass();
    h.boards.addUpdate('502', { authorId: REPORTER, text: 'Firefox.' });
    vi.spyOn(h.boards, 'ticketsRead').mockRejectedValue(
      new TicketBoardError('invalid_reply', 'Unreadable.'),
    );
    const ticket = h.boards.ticket.bind(h.boards);
    vi.spyOn(h.boards, 'ticket').mockImplementation((conn, id) =>
      id === '501'
        ? Promise.reject(new TicketBoardError('invalid_reply', 'Unreadable.'))
        : ticket(conn, id),
    );
    expect((await h.pass()).tickets).toContainEqual({ ticketId: '502', outcome: 'triaged' });
  });

  it('sends no reminder when a reply arrives after the batch was read', async () => {
    const h = await triageHarness({ reminderDays: 3 });
    h.boards.addTicket({ id: '502', createdAt: AFTER });
    h.judge.answerFor('502', { unsorted: 'Unclear.', questions: ['Which?'] }, validNew());
    await h.pass();
    h.advance(4 * DAY_MS);
    const read = h.boards.updatesSinceEach.bind(h.boards);
    vi.spyOn(h.boards, 'updatesSinceEach').mockImplementationOnce(async (...args) => {
      const before = await read(...args);
      h.boards.addUpdate('502', { authorId: REPORTER, text: 'Firefox.' });
      return before;
    });
    expect((await h.pass()).tickets).toEqual([]);
    expect((await h.pass()).tickets).toEqual([{ ticketId: '502', outcome: 'triaged' }]);
  });

  it('sends no reminder when the reminder age is zero', async () => {
    const h = await triageHarness({ reminderDays: 0 });
    h.boards.addTicket({ id: '502', createdAt: AFTER });
    h.judge.answerFor('502', { unsorted: 'Unclear.', questions: ['Which?'] });
    await h.pass();
    h.advance(30 * DAY_MS);
    expect((await h.pass()).tickets).toEqual([]);
    expect(h.boards.updates.get('502')).toHaveLength(2);
  });

  it('skips tickets created before triageFrom and tickets already triaged by a person', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '400', createdAt: new Date(TRIAGE_FROM.getTime() - 60_000) });
    h.boards.addTicket({ id: '401', createdAt: TRIAGE_FROM });
    h.boards.addTicket({ id: '402', createdAt: AFTER, status: 'Triaged' });
    h.boards.addTicket({ id: '403', createdAt: AFTER, status: 'Not Started' });
    h.judge.answerFor('403', { unsorted: 'A test entry.' });

    expect((await h.pass()).tickets).toEqual([{ ticketId: '403', outcome: 'unsorted' }]);
    expect(h.judge.questions.map((question) => question.ticket.id)).toEqual(['403']);
    expect(await h.store.get(h.connection.id, '400')).toBeNull();
  });

  it('refuses the whole pass when the connection reaches outside its customer', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    const outside = await h.connections.connect({
      ...h.connection,
      tokenSealed: 'v1:sealed',
      modules: h.connection.modules.map((module) => ({ ...module, projectId: h.ids.otherProject })),
    });
    expect(outside.id).toBe(h.connection.id);

    expect(await h.pass()).toEqual({ status: 'refused', tickets: [] });
    expect(h.boards.calls).toEqual([]);
    expect(h.judge.questions).toEqual([]);
    expect(h.logged).toEqual([
      {
        connectionId: h.connection.id,
        outcome: 'refused',
        problems: ['project_outside_customer'],
      },
    ]);

    h.work.proposers.set(h.ids.system, {
      id: h.ids.system,
      active: true,
      proposalsCustomerId: h.ids.otherCustomer,
    });
    await h.connections.connect({ ...h.connection, tokenSealed: 'v1:sealed' });
    expect((await h.pass()).status).toBe('refused');
    expect(h.logged.at(-1)?.problems).toEqual(['system_other_customer']);
  });

  it('does nothing for a connection that is disabled or unknown', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    await h.connections.connect({ ...h.connection, tokenSealed: 'v1:sealed', enabled: false });
    expect(await h.pass()).toEqual({ status: 'disabled', tickets: [] });
    expect(await h.service.pass(randomUUID(), new AbortController().signal)).toEqual({
      status: 'disabled',
      tickets: [],
    });
    expect(h.boards.calls).toEqual([]);
  });

  it('logs opaque ids, the outcome and a failure category only', async () => {
    const h = await triageHarness();
    h.boards.addTicket({
      id: '501',
      name: SECRET_TEXT,
      description: `${SECRET_TEXT}. Write to ${REPORTER_EMAIL}.`,
      reporterId: REPORTER,
      reporter: [{ title: 'Email', text: REPORTER_EMAIL }],
      createdAt: AFTER,
    });
    h.boards.addTicket({ id: '502', name: SECRET_TEXT, createdAt: AFTER });
    h.boards.addTicket({ id: '503', name: SECRET_TEXT, createdAt: AFTER });
    h.judge.answerFor(
      '501',
      validNew({ enrichment: { ...ENRICHMENT, summary: `${SECRET_TEXT} (${REPORTER_EMAIL})` } }),
    );
    h.judge.answerFor('502', {
      unsorted: SECRET_TEXT,
      questions: [SECRET_TEXT],
    });
    h.judge.fail('failed');

    await h.pass();

    expect(h.logged).toEqual([
      { connectionId: h.connection.id, ticketId: '501', outcome: 'triaged' },
      { connectionId: h.connection.id, ticketId: '502', outcome: 'unsorted' },
      {
        connectionId: h.connection.id,
        ticketId: '503',
        outcome: 'failed',
        failure: 'judge_failed',
      },
    ]);
    const written = JSON.stringify(h.logged).replaceAll(h.connection.id, '');
    for (const secret of [SECRET_TEXT, REPORTER_EMAIL, REPORTER, 'v1:sealed', '4111'])
      expect(written).not.toContain(secret);
  });

  it('leaves a ticket untriaged when the judge fails and judges it again on the next pass', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.fail('no_model');
    expect((await h.pass()).tickets).toEqual([
      { ticketId: '501', outcome: 'failed', failure: 'judge_no_model' },
    ]);
    expect(await h.store.get(h.connection.id, '501')).toBeNull();
    expect(h.boards.calls.some((call) => call.operationId !== undefined)).toBe(false);

    h.judge.answerFor('501', { unsorted: 'A test entry.' });
    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'unsorted' }]);
  });

  it('asks once more with the refusal when the verdict cannot be planned', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.answerFor('501', { placements: [{ existingId: '999' }] }, validNew());
    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'triaged' }]);
    expect(h.judge.questions).toHaveLength(2);
    expect(h.judge.questions[0]?.refused).toBeUndefined();
    expect(h.judge.questions[1]?.refused).toContain('999 is not an open Development item');

    h.boards.addTicket({ id: '505', createdAt: AFTER });
    h.judge.answerFor(
      '505',
      { placements: [{ existingId: '998' }] },
      { placements: [{ existingId: '997' }] },
    );
    expect((await h.pass()).tickets).toEqual([
      { ticketId: '505', outcome: 'failed', failure: 'judge_invalid' },
    ]);
    expect(h.judge.questions).toHaveLength(4);
  });

  it('judges a bounded number of tickets per pass, oldest first', async () => {
    const h = await triageHarness({ maxJudged: 2 });
    for (const [index, id] of ['503', '501', '502'].entries())
      h.boards.addTicket({ id, createdAt: new Date(AFTER.getTime() + (3 - index) * 1000) });
    h.judge.answer(
      { unsorted: 'A test entry.' },
      { unsorted: 'A test entry.' },
      { unsorted: 'A test entry.' },
    );
    expect((await h.pass()).tickets.map((ticket) => ticket.ticketId)).toEqual(['502', '501']);
    expect((await h.pass()).tickets.map((ticket) => ticket.ticketId)).toEqual(['503']);
  });

  it('sees an item created earlier in the same pass as an open Development item', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.boards.addTicket({ id: '502', createdAt: new Date(AFTER.getTime() + 1000) });
    h.judge.answerFor('501', validNew());
    h.judge.answerFor('502', { unsorted: 'A test entry.' });
    await h.pass();
    expect(h.judge.questions[0]?.openDevItems).toEqual([]);
    expect(h.judge.questions[1]?.openDevItems).toHaveLength(1);
  });

  it.each([
    'no_token',
    'rate_limited',
    'unavailable',
    'timeout',
  ] as const)('stops on %s during a write without charging a ticket', async (category) => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.boards.addTicket({ id: '502', createdAt: AFTER });
    h.judge.answer(validNew(), validNew());
    vi.spyOn(h.boards, 'createItem').mockRejectedValueOnce(
      new TicketBoardError(category, 'Connection interrupted'),
    );
    expect(await h.pass()).toEqual({
      status: 'stopped',
      tickets: [{ ticketId: '501', outcome: 'failed', failure: `board_${category}` }],
    });
    expect(await h.failures.list(h.connection.id)).toEqual([]);
    expect(h.judge.questions).toHaveLength(1);
    expect(h.boards.devItems.size).toBe(0);
  });

  it('stops the pass when Monday refuses the token, and when the pass is aborted', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.boards.addTicket({ id: '502', createdAt: AFTER });
    h.judge.answer(validNew(), validNew());
    h.boards.failNext('refused');
    expect(await h.pass()).toEqual({ status: 'stopped', tickets: [] });
    expect(h.logged).toEqual([
      { connectionId: h.connection.id, outcome: 'failed', failure: 'board_refused' },
    ]);
    expect(h.judge.questions).toEqual([]);

    const controller = new AbortController();
    const createItem = h.boards.createItem.bind(h.boards);
    vi.spyOn(h.boards, 'createItem').mockImplementation(async (...args) => {
      const created = await createItem(...args);
      controller.abort();
      return created;
    });
    const stopped = await h.pass(controller.signal);
    expect(stopped).toEqual({
      status: 'stopped',
      tickets: [{ ticketId: '501', outcome: 'failed', failure: 'stopped' }],
    });
    expect((await h.store.get(h.connection.id, '501'))?.state).toBe('planned');
    expect(h.judge.questions).toHaveLength(1);
  });
});

it('places despite questions and forwards one escaped answer without judging twice', async () => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '501', createdAt: AFTER, moduleItemIds: ['44'], type: 'Feature' });
  h.judge.answer(validNew({ questions: ['Which edition?'] }));
  await h.pass();
  expect(h.boards.tickets.get('501')).toMatchObject({
    status: 'Triaged',
    moduleItemIds: ['44'],
    type: 'Feature',
  });
  const [child] = h.boards.devItems.values();
  h.boards.addUpdate('501', { authorId: REPORTER, text: '<enterprise>' });
  await h.pass();
  await h.pass();
  expect(h.judge.questions).toHaveLength(1);
  const updates = h.boards.updates.get(child?.id ?? '');
  expect(updates).toHaveLength(2);
  expect(updates?.[1]?.text).toContain('&lt;enterprise&gt;');
  expect(await h.store.awaitingReply(h.connection.id)).toEqual([]);
});

it('retains a withdrawal and human links while resuming after a lost response', async () => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '501', createdAt: AFTER });
  h.judge.answer(validNew());
  h.boards.loseNextResponse();
  await h.pass();
  h.boards.addTicket({ id: '501', createdAt: AFTER, status: 'Withdrawn', devItemIds: ['9999'] });
  await h.pass();
  expect(h.boards.tickets.get('501')).toMatchObject({
    status: 'Withdrawn',
    devItemIds: ['9999', [...h.boards.devItems.keys()][0]],
  });
});

it('fails just the rejected ticket and never duplicates a reason or question after timeout', async () => {
  const h = await triageHarness();
  for (const id of ['501', '502']) h.boards.addTicket({ id, createdAt: AFTER });
  h.judge.answer({ unsorted: 'No context', questions: ['What happened?'] }, validNew());
  const comment = h.boards.comment.bind(h.boards);
  vi.spyOn(h.boards, 'comment').mockImplementationOnce(async (...args) => {
    await comment(...args);
    throw new TicketBoardError('rejected_value', 'Refused');
  });
  expect((await h.pass()).tickets).toEqual([
    { ticketId: '501', outcome: 'failed', failure: 'board_rejected_value' },
    { ticketId: '502', outcome: 'triaged' },
  ]);
  h.boards.expireIdempotency();
  await h.pass();
  expect(h.boards.updates.get('501')).toHaveLength(2);
  expect(h.boards.tickets.get('501')?.devItemIds).toEqual(['999']);
});
it('counts non-code reservations, then resumes the remaining placement when a slot opens', async () => {
  const h = await triageHarness();
  h.settings.max = 1;
  h.boards.addTicket({ id: '501', createdAt: AFTER });
  const placement = validNew().placements[0];
  h.judge.answer(
    validNew({
      placements: [
        { ...placement, codeChange: false },
        { ...placement, title: 'Second' },
      ],
    }),
  );
  expect((await h.pass()).tickets[0]?.failure).toBe('work_capped');
  expect(h.boards.devItems.size).toBe(1);
  expect(await h.links.createdSince(h.connection.id, TRIAGE_FROM)).toBe(1);
  expect((await h.pass()).tickets[0]?.failure).toBe('work_capped');
  h.advance(DAY_MS);
  expect((await h.pass()).tickets[0]?.outcome).toBe('triaged');
  expect(h.boards.devItems.size).toBe(2);
  expect(h.work.drafts).toHaveLength(1);
});
it('holds an expired uncertain reservation for operator review', async () => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '501', createdAt: AFTER });
  h.judge.answer(validNew());
  h.boards.loseNextResponse();
  await h.pass();
  h.advance(DAY_MS);
  h.boards.expireIdempotency();
  expect((await h.pass()).tickets[0]?.failure).toBe('needs_operator');
  const record = await h.store.get(h.connection.id, '501');
  expect((await h.links.get(h.connection.id, record?.operations[0]?.id ?? ''))?.needsOperator).toBe(
    true,
  );
  expect(h.callsOf('createItem')).toHaveLength(1);
});

it('rechecks Detail, preserves all original text, and resumes a lost Summary response exactly once', async () => {
  const h = await triageHarness();
  const original = 'x'.repeat(81);
  const ticket = h.boards.addTicket({ id: '501', name: original, createdAt: AFTER });
  h.judge.answer(validNew({ ticketSummary: 'Short', severity: 'Major' }));
  const read = h.boards.ticket.bind(h.boards);
  vi.spyOn(h.boards, 'ticket').mockImplementationOnce(async (...args) => {
    const snapshot = await read(...args);
    h.boards.addTicket({ ...ticket, description: 'Edited detail' });
    return snapshot;
  });
  h.boards.loseNextResponse();
  await h.pass();
  expect(h.boards.devItems.size).toBe(0);
  h.boards.expireIdempotency();
  await h.pass();
  expect(h.callsOf('setTicketText')).toHaveLength(1);
  expect(h.boards.tickets.get('501')).toMatchObject({
    name: 'Short',
    description: `${original}\n\nEdited detail`,
    productItemIds: ['31'],
    severity: 'Major',
    status: 'Triaged',
  });
  expect(h.boards.devItems.size).toBe(1);
});
it('replans before creation when someone changes the Summary', async () => {
  const h = await triageHarness();
  const ticket = h.boards.addTicket({ id: '501', name: 'x'.repeat(81), createdAt: AFTER });
  h.judge.answer(validNew({ ticketSummary: 'Short' }), { unsorted: 'Needs details' });
  const read = h.boards.ticket.bind(h.boards);
  vi.spyOn(h.boards, 'ticket').mockImplementationOnce(async (...args) => {
    const snapshot = await read(...args);
    h.boards.addTicket({ ...ticket, name: 'Edited summary' });
    return snapshot;
  });
  await h.pass();
  expect(h.judge.questions).toHaveLength(2);
  expect(h.boards.tickets.get('501')).toMatchObject({
    name: 'Edited summary',
    description: '',
    devItemIds: ['999'],
  });
  expect(h.boards.devItems.size).toBe(0);
});
it('preserves a human Product and Severity and writes only blank Modules', async () => {
  const h = await triageHarness();
  h.boards.addTicket({ id: '501', createdAt: AFTER, productItemIds: ['44'], severity: 'Minor' });
  h.judge.answer(validNew({ severity: 'Major' }), validNew());
  await h.pass();
  expect(h.boards.tickets.get('501')).toMatchObject({
    productItemIds: ['44'],
    severity: 'Minor',
    moduleItemIds: ['33'],
  });
});
it('skips a ticket that gained children during planning', async () => {
  const h = await triageHarness();
  const ticket = h.boards.addTicket({ id: '501', createdAt: AFTER });
  h.judge.answer(validNew());
  const read = h.boards.ticket.bind(h.boards);
  vi.spyOn(h.boards, 'ticket').mockImplementationOnce(async (...args) => {
    const snapshot = await read(...args);
    h.boards.addTicket({ ...ticket, childCount: 1 });
    return snapshot;
  });
  await h.pass();
  await h.pass();
  expect(h.boards.calls.filter((call) => call.operationId)).toEqual([]);
});
