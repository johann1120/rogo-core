import { describe, expect, it, vi } from 'vitest';
import { TicketTriageFailuresCheck } from '../../../src/infrastructure/ticket-triage-failures-check.js';
import { FakeTicketTriageFailures } from '../../../src/product/core/ports/__fakes__/FakeTicketTriageFailures.js';
import type { TicketTriageFailure } from '../../../src/product/core/ports/TicketTriageFailures.port.js';
import { isSetupFault } from '../../../src/product/core/ports/TicketTriageFailures.port.js';
import {
  codeUnreadableFailure,
  nextFailure,
} from '../../../src/product/core/tickets/triage-failures.js';
import { TRIAGE_FROM, triageHarness, validNew } from './ticket-triage.fixture.js';

const AFTER = new Date(TRIAGE_FROM.getTime() + 60_000);
const AT = new Date('2026-12-21T10:00:00Z');
const TICKET = { connectionId: 'c', ticketId: '501' };

const withFailedLabel = () => triageHarness({ failedLabel: 'Triage failed' });

const given = (ticketId: string): TicketTriageFailure => ({
  connectionId: 'c',
  ticketId,
  attempts: 3,
  lastFailure: 'judge_failed',
  firstFailedAt: AT,
  lastFailedAt: AT,
  givenUpAt: AT,
  labelWritten: true,
});

describe('nextFailure', () => {
  it('counts a failure of the ticket and gives up at the last attempt', () => {
    const first = nextFailure(null, TICKET, 'judge_failed', AT, 3);
    expect(first).toEqual({
      ...TICKET,
      attempts: 1,
      lastFailure: 'judge_failed',
      firstFailedAt: AT,
      lastFailedAt: AT,
      givenUpAt: null,
      labelWritten: false,
    });
    const later = new Date(AT.getTime() + 1000);
    const second = nextFailure(first, TICKET, 'board_not_found', later, 2);
    expect(second).toMatchObject({ attempts: 2, firstFailedAt: AT, givenUpAt: later });
  });

  it('does not count a stopped pass, the token, Monday being down, the model or the cap', () => {
    for (const failure of [
      'stopped',
      'board_no_token',
      'board_refused',
      'board_rate_limited',
      'board_unavailable',
      'board_timeout',
      'judge_no_model',
      'work_capped',
      'work_refused',
      'work_unknown_system',
    ])
      expect(nextFailure(null, TICKET, failure, AT, 1)).toBeNull();
  });

  it('keeps counting a repository whose code cannot be read and never gives up on it', () => {
    let failure = nextFailure(null, TICKET, codeUnreadableFailure(['repo-1']), AT, 1);
    failure = nextFailure(failure, TICKET, codeUnreadableFailure(['repo-1']), AT, 1);
    expect(failure).toMatchObject({
      attempts: 2,
      lastFailure: 'code_unreadable:repo-1',
      givenUpAt: null,
    });
    expect(isSetupFault('code_unreadable:repo-1')).toBe(true);
    expect(isSetupFault('judge_failed')).toBe(false);
  });

  it('gives up at once when a person has to look at an uncertain create', () => {
    expect(nextFailure(null, TICKET, 'needs_operator', AT, 3)?.givenUpAt).toEqual(AT);
  });
});

describe('the pass and a failing ticket', () => {
  it('continues to the next ticket if resetting a past failure throws', async () => {
    const h = await withFailedLabel();
    h.boards.addTicket({ id: '501', createdAt: AFTER, status: 'Not Started' });
    h.boards.addTicket({ id: '502', createdAt: new Date(AFTER.getTime() + 1000) });
    await h.failures.save({ ...given('501'), connectionId: h.connection.id });
    vi.spyOn(h.failures, 'clear').mockRejectedValueOnce(new Error('Reset failed'));
    h.judge.answerFor('502', validNew());
    const pass = await h.pass();
    expect(pass.tickets).toEqual([
      { ticketId: '501', outcome: 'failed', failure: 'unexpected' },
      { ticketId: '502', outcome: 'triaged' },
    ]);
    expect(await h.failures.list(h.connection.id)).toMatchObject([
      { ticketId: '501', attempts: 3 },
    ]);
  });

  it('gives up after the attempts, sets the mapped failed label once and stops judging it', async () => {
    const h = await withFailedLabel();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.fail('failed').fail('failed').fail('failed');

    await h.pass();
    await h.pass();
    expect(h.boards.tickets.get('501')?.status).toBeNull();
    expect((await h.failures.list(h.connection.id))[0]).toMatchObject({
      attempts: 2,
      givenUpAt: null,
    });

    await h.pass();
    expect(h.boards.tickets.get('501')?.status).toBe('Triage failed');
    expect((await h.failures.list(h.connection.id))[0]).toMatchObject({
      attempts: 3,
      lastFailure: 'judge_failed',
      labelWritten: true,
    });
    expect(h.logged).toContainEqual({
      connectionId: h.connection.id,
      ticketId: '501',
      outcome: 'gave_up',
      failure: 'judge_failed',
    });

    await h.pass();
    expect(h.judge.questions).toHaveLength(3);
  });

  it('gives up without a label when none is mapped and leaves the Status alone', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.settings.maxAttempts = 1;
    h.judge.fail('timeout');
    await h.pass();
    await h.pass();
    expect(h.boards.tickets.get('501')?.status).toBeNull();
    expect(await h.failures.list(h.connection.id)).toEqual([
      expect.objectContaining({ attempts: 1, labelWritten: false }),
    ]);
    expect(h.judge.questions).toHaveLength(1);
  });

  it('never writes the failed label over a Status a person or Rogo already set', async () => {
    const h = await withFailedLabel();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.settings.maxAttempts = 1;
    const ticket = h.boards.tickets.get('501');
    if (!ticket) throw new Error('no ticket');
    const read = h.boards.ticket.bind(h.boards);
    let reads = 0;
    h.boards.ticket = async (conn, id) => {
      reads += 1;
      const found = await read(conn, id);
      return found && reads > 1 ? { ...found, status: 'Working on it' } : found;
    };
    h.judge.fail('failed');
    await h.pass();
    expect(h.boards.tickets.get('501')?.status).toBeNull();
    expect((await h.failures.list(h.connection.id))[0]?.labelWritten).toBe(false);
  });

  it('forgets a failure once the ticket is triaged', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.fail('failed');
    await h.pass();
    expect(await h.failures.list(h.connection.id)).toHaveLength(1);
    h.judge.answerFor('501', { unsorted: 'A test entry.' });
    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'unsorted' }]);
    expect(await h.failures.list(h.connection.id)).toEqual([]);
  });

  it('starts over when a person sets a given-up ticket back to Not Started', async () => {
    const h = await withFailedLabel();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.settings.maxAttempts = 1;
    h.judge.fail('failed');
    await h.pass();
    expect(h.boards.tickets.get('501')?.status).toBe('Triage failed');

    const ticket = h.boards.tickets.get('501');
    if (!ticket) throw new Error('no ticket');
    h.boards.tickets.set('501', { ...ticket, status: 'Not Started' });
    h.judge.answerFor('501', { unsorted: 'A test entry.' });
    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'unsorted' }]);
    expect(h.logged).toContainEqual({
      connectionId: h.connection.id,
      ticketId: '501',
      outcome: 'restarted',
    });
    expect(await h.failures.list(h.connection.id)).toEqual([]);
  });

  it('writes nothing while a mapped repository cannot be read, and triages it on the next pass that reads', async () => {
    const h = await withFailedLabel();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.settings.maxAttempts = 1;
    h.judge.cannotReadCode('repo-pipeline').cannotReadCode('repo-pipeline');
    expect((await h.pass()).tickets).toEqual([
      { ticketId: '501', outcome: 'failed', failure: 'code_unreadable:repo-pipeline' },
    ]);
    await h.pass();
    expect(h.boards.tickets.get('501')?.status).toBeNull();
    expect(h.boards.tickets.get('501')?.devItemIds).toEqual([]);
    expect(await h.failures.list(h.connection.id)).toEqual([
      expect.objectContaining({
        attempts: 2,
        lastFailure: 'code_unreadable:repo-pipeline',
        givenUpAt: null,
        labelWritten: false,
      }),
    ]);
    h.judge.answerFor('501', { unsorted: 'A test entry.' });
    expect((await h.pass()).tickets).toEqual([{ ticketId: '501', outcome: 'unsorted' }]);
    expect(await h.failures.list(h.connection.id)).toEqual([]);
  });

  it('keeps no failure for a model that is not set up', async () => {
    const h = await triageHarness();
    h.boards.addTicket({ id: '501', createdAt: AFTER });
    h.judge.fail('no_model');
    await h.pass();
    expect(await h.failures.list(h.connection.id)).toEqual([]);
  });
});

describe('TicketTriageFailuresCheck', () => {
  it('passes while triage has given up on nothing, and names the tickets otherwise', async () => {
    const failures = new FakeTicketTriageFailures();
    const check = new TicketTriageFailuresCheck(failures);
    expect(await check.run()).toEqual({ passed: true });
    await failures.save({ ...given('400'), givenUpAt: null });
    expect(await check.run()).toEqual({ passed: true });
    await failures.save(given('501'));
    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain('Triage gave up on 1 ticket(s): ticket 501 (judge_failed)');
    expect(check.blocking).toBe(false);
  });

  it('names the tickets held by a repository whose code cannot be read', async () => {
    const failures = new FakeTicketTriageFailures();
    const check = new TicketTriageFailuresCheck(failures);
    await failures.save({
      ...given('612'),
      lastFailure: 'code_unreadable:repo-pipeline',
      givenUpAt: null,
      labelWritten: false,
    });
    const outcome = await check.run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toContain(
      "Triage holds 1 ticket(s) because a mapped repository's code cannot be read: ticket 612 (code_unreadable:repo-pipeline)",
    );
    expect(outcome.detail).not.toContain('gave up');
  });
});
