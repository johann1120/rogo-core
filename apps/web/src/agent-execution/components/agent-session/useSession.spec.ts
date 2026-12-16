// @vitest-environment jsdom
// The hook's one job: keep the event list correct across the three ways it
// grows — the REST tail, the live socket, and the composer's optimistic echo.
// Everything else the UI shows is `projectSession`, tested next door.
//
// The append rule is extracted here rather than exercised through React,
// because it is the part that goes wrong: a catch-up that overlaps the live
// stream, or an echo that lands after its own optimistic row.

import type { SessionEvent } from '@rogo/api-schemas';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { composerDraftKey } from './composerDraft';
import { projectSession } from './projection';
import { resetSessionSubscriptions } from './sessionSubscriptions';
import { appendEvents, type SessionApi, useSession } from './useSession';

let seq = 0;
function ev(body: Record<string, unknown>): SessionEvent {
  seq += 1;
  return {
    id: `evt-${String(seq)}`,
    seq,
    ticketId: 'ticket-1',
    turnId: 't1',
    ts: '2026-08-26T10:00:00.000Z',
    ...body,
  } as SessionEvent;
}

// The optimistic row the composer pushes: seq 0, id === clientId.
function optimistic(clientId: string, text: string): SessionEvent {
  return {
    kind: 'owner.text',
    actor: 'owner',
    id: clientId,
    seq: 0,
    ticketId: 'ticket-1',
    turnId: 'pending',
    ts: '2026-08-26T10:00:00.000Z',
    text,
    clientId,
  };
}

describe('appendEvents', () => {
  it('appends new events in order', () => {
    seq = 0;
    const a = ev({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'one', state: 'done' });
    const b = ev({ kind: 'agent.text', actor: 'agent', refId: 'a2', text: 'two', state: 'done' });
    expect(appendEvents([a], [b]).map((event) => event.id)).toEqual([a.id, b.id]);
  });

  it('dedupes by id — a catch-up that overlaps the live stream is normal', () => {
    seq = 0;
    const a = ev({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'one', state: 'done' });
    const b = ev({ kind: 'agent.text', actor: 'agent', refId: 'a2', text: 'two', state: 'done' });
    // The socket delivered b live; the REST tail then returns a AND b.
    const merged = appendEvents([a, b], [a, b]);
    expect(merged.map((event) => event.id)).toEqual([a.id, b.id]);
  });

  it('keeps one of an event a single batch carries twice — a missed read holding the live event', () => {
    seq = 0;
    const a = ev({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'one', state: 'done' });
    const b = ev({ kind: 'agent.text', actor: 'agent', refId: 'a2', text: 'two', state: 'done' });
    const c = ev({ kind: 'agent.text', actor: 'agent', refId: 'a3', text: 'three', state: 'done' });
    // c skipped past the next seq; the read after `a` returns b and c, then c is appended again.
    const merged = appendEvents([a], [b, c, c]);
    expect(merged.map((event) => event.id)).toEqual([a.id, b.id, c.id]);
  });

  it("replaces the composer's optimistic row with the server's echo", () => {
    seq = 0;
    const pending = optimistic('c-1', 'add a license file');
    const echo = ev({
      kind: 'owner.text',
      actor: 'owner',
      text: 'add a license file',
      clientId: 'c-1',
    });

    const merged = appendEvents([pending], [echo]);
    // ONE row, and it is the confirmed one — not the message twice.
    expect(merged).toHaveLength(1);
    expect(merged[0]?.id).toBe(echo.id);
    expect(merged[0]?.seq).toBe(1);
  });

  it('leaves an optimistic row alone until ITS echo arrives', () => {
    seq = 0;
    const mine = optimistic('c-1', 'mine');
    const somebodyElse = ev({
      kind: 'owner.text',
      actor: 'owner',
      text: 'theirs',
      clientId: 'c-9',
    });
    const merged = appendEvents([mine], [somebodyElse]);
    expect(merged.map((event) => event.id)).toEqual(['c-1', somebodyElse.id]);
  });

  it('returns the SAME array when nothing changed, so React does not re-render', () => {
    seq = 0;
    const a = ev({ kind: 'agent.text', actor: 'agent', refId: 'a1', text: 'one', state: 'done' });
    const current = [a];
    expect(appendEvents(current, [a])).toBe(current);
  });

  it('an unconfirmed row still renders as the owner speaking', () => {
    const projection = projectSession([optimistic('c-1', 'add a license file')]);
    const row = projection.items[0];
    if (row?.kind !== 'owner.text') throw new Error('expected an owner row');
    expect(row.text).toBe('add a license file');
    // Marked, not hidden — the message is on its way, and pretending
    // otherwise is what made this feel broken.
    expect(row.unconfirmed).toBe(true);
  });
});

// ── The hook against a socket (02 S3; the B3 baseline, flipped) ──────────────────────────────────
//
// A shared socket per tab, mocked here with the server's rules that matter: an event reaches a tab
// only while the tab is in the key's room, which an acknowledged join adds it to and a leave takes
// it out of. Since 02 S2 the server no longer empties the room on a park; since S3 the hook
// follows through the tab's counted subscriptions, steers only after the join's ack, reads what it
// missed when the room is ready, and lets its silence timer rest on `idle`.

type Handler = (...args: unknown[]) => void;
type Ack = (ack: { ok: true } | { ok: false; reason: string }) => void;
const socket = vi.hoisted(() => ({
  connected: true,
  handlers: new Map<string, Set<(...args: unknown[]) => void>>(),
  // The rooms this tab is in, as the server keeps them.
  rooms: new Set<string>(),
  // Joins the server has not acknowledged yet (`autoAck` off).
  pending: [] as { key: string; ack: (answer: unknown) => void }[],
  autoAck: true,
  connect: vi.fn(),
  emit: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
}));
vi.mock('../../../shared/lib/socketClient', () => ({ getSocket: () => socket }));

const client = vi.hoisted(() => ({
  getSessionEvents: vi.fn(),
  getConversationState: vi.fn(),
  startSession: vi.fn(),
  submitSession: vi.fn(),
  cancelSession: vi.fn(),
}));
vi.mock('../../lib/agentSessionClient', () => client);

const JOIN = 'agent-session:join';
const LEAVE = 'agent-session:leave';
const STEER = 'agent-session:client';
const SERVER_EVENT = 'agent-session:event';

function installSocket(): void {
  resetSessionSubscriptions();
  socket.connected = true;
  socket.autoAck = true;
  socket.pending = [];
  socket.handlers.clear();
  socket.rooms.clear();
  socket.connect.mockReset();
  socket.emit.mockReset();
  socket.emit.mockImplementation((event: string, payload: { ticketId: string }, ack?: Ack) => {
    if (event === JOIN) {
      const admit = (answer: unknown): void => {
        const typed = answer as { ok: boolean };
        if (typed.ok) socket.rooms.add(payload.ticketId);
        ack?.(answer as Parameters<Ack>[0]);
      };
      if (socket.autoAck) admit({ ok: true });
      else socket.pending.push({ key: payload.ticketId, ack: admit });
    }
    if (event === LEAVE) socket.rooms.delete(payload.ticketId);
  });
  socket.on.mockReset();
  socket.on.mockImplementation((event: string, fn: Handler) => {
    const set = socket.handlers.get(event) ?? new Set();
    set.add(fn);
    socket.handlers.set(event, set);
  });
  socket.off.mockReset();
  socket.off.mockImplementation((event: string, fn: Handler) => {
    socket.handlers.get(event)?.delete(fn);
  });
  client.getSessionEvents.mockReset();
  client.getSessionEvents.mockResolvedValue({ events: [], cursor: 0, hasMore: false });
  // A ticket whose conversation is not known to be open: followed from this view's start.
  client.getConversationState.mockReset();
  client.getConversationState.mockResolvedValue('closed');
  client.startSession.mockReset();
  client.startSession.mockResolvedValue({ sessionId: 's-1', correlationId: 'corr-1' });
}

// The server answers the oldest pending join.
function serverAcks(answer?: { ok: false; reason: string }): void {
  const next = socket.pending.shift();
  if (next === undefined) throw new Error('no join pending');
  act(() => {
    next.ack(answer ?? { ok: true });
  });
}

// The server relays an event to the key's room: it reaches this tab only while the tab is in it.
function serverPush(event: SessionEvent): void {
  if (!socket.rooms.has(event.ticketId)) return;
  act(() => {
    for (const handler of socket.handlers.get(SERVER_EVENT) ?? new Set<Handler>()) handler(event);
  });
}

function fire(name: string): void {
  act(() => {
    for (const handler of socket.handlers.get(name) ?? new Set<Handler>()) handler();
  });
}

function emitted(name: string, key: string): Record<string, unknown>[] {
  const calls = socket.emit.mock.calls as unknown as [string, Record<string, unknown>][];
  return calls
    .filter(([n, payload]) => n === name && payload['ticketId'] === key)
    .map(([, p]) => p);
}

const joins = (key: string): Record<string, unknown>[] => emitted(JOIN, key);

const TICKET = 'ticket-1';

function mountTicket() {
  return renderHook(() =>
    useSession({ apiUrl: 'http://api.test', accessToken: 't', crId: 'cr-1', ticketId: TICKET }),
  );
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

let liveSeq = 100;
function live(body: Record<string, unknown>, key = TICKET): SessionEvent {
  liveSeq += 1;
  return {
    id: `live-${String(liveSeq)}`,
    seq: liveSeq,
    ticketId: key,
    turnId: 't1',
    ts: '2026-08-26T10:00:00.000Z',
    ...body,
  } as SessionEvent;
}

const agentText = (text: string, key = TICKET): SessionEvent =>
  live({ kind: 'agent.text', actor: 'agent', refId: `r-${text}`, text, state: 'done' }, key);

const status = (value: string): SessionEvent =>
  live({ kind: 'session.status', actor: 'system', status: value });

const texts = (api: SessionApi): string[] =>
  api.projection.items.flatMap((item) => (item.kind === 'agent.text' ? [item.text] : []));

const ownerTexts = (api: SessionApi): string[] =>
  api.projection.items.flatMap((item) => (item.kind === 'owner.text' ? [item.text] : []));

// A ticket whose conversation is open (`cr_step`: a pending `auto_session`): followed from mount.
async function started() {
  client.getConversationState.mockResolvedValue('open');
  const view = mountTicket();
  await flush();
  return view;
}

describe('useSession against the socket (02 S3)', () => {
  beforeEach(() => {
    installSocket();
    localStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  // 03 3.1 (intended change): the follower starts nothing — a ticket's start is
  // `useTicketActions`' — and follows a ticket's room exactly while its conversation is open.
  it('a ticket key joins its room only while its conversation is open, acknowledged; it starts nothing', async () => {
    mountTicket();
    await flush();
    expect(client.getConversationState).toHaveBeenCalledWith('http://api.test', 't', TICKET);
    expect(joins(TICKET)).toHaveLength(0);
    cleanup();

    const { result } = await started();
    expect(client.startSession).not.toHaveBeenCalled();
    expect(joins(TICKET)).toEqual([{ ticketId: TICKET }]);
    serverPush(agentText('hello'));
    expect(texts(result.current)).toEqual(['hello']);
  });

  it("one hook's unmount does not leave the room: the other hook on the key keeps hearing", async () => {
    // The CR page mounts two hooks on one ticket (StepActions, CrLiveView).
    const first = await started();
    const second = await started();
    expect(joins(TICKET)).toHaveLength(1);
    serverPush(agentText('both hear this'));
    expect(texts(second.result.current)).toEqual(['both hear this']);

    first.unmount();
    expect(emitted(LEAVE, TICKET)).toEqual([]);
    serverPush(agentText('still heard'));
    expect(texts(second.result.current)).toEqual(['both hear this', 'still heard']);

    second.unmount();
    expect(emitted(LEAVE, TICKET)).toEqual([{ ticketId: TICKET }]);
  });

  it('an event for another key never reaches the hook', async () => {
    const { result } = await started();
    socket.rooms.add('ticket-2');
    serverPush(agentText('not mine', 'ticket-2'));
    expect(texts(result.current)).toEqual([]);
  });

  it('after an idle park the hook stays in the room, so the re-opened session is heard', async () => {
    const { result } = await started();
    expect(joins(TICKET)).toHaveLength(1);
    serverPush(live({ kind: 'session.status', actor: 'system', status: 'paused', reason: 'idle' }));
    await flush();
    expect(result.current.projection.paused).toBe(true);
    expect(result.current.stopped).toBe(false);
    // The server keeps the room now (S2), and the hook never left it.
    expect(emitted(LEAVE, TICKET)).toEqual([]);
    serverPush(status('reopening'));
    serverPush(agentText('the re-opened session replies'));
    expect(texts(result.current)).toEqual(['the re-opened session replies']);
  });

  it("pace rests on the harness's idle: a reply is never 'not responding'", async () => {
    vi.useFakeTimers();
    const { result } = await started();
    serverPush(status('thinking'));
    expect(result.current.pace).toBe('working');
    serverPush(agentText('Here is my answer.'));
    serverPush(status('idle'));
    expect(result.current.pace).toBe('idle');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(result.current.pace).toBe('idle');
  });

  it('pace runs while the turn is the agent’s: received, a running tool; and still reaches stalled there', async () => {
    vi.useFakeTimers();
    const { result } = await started();
    // No status yet: nothing to time.
    expect(result.current.pace).toBe('idle');
    serverPush(status('received'));
    expect(result.current.pace).toBe('working');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(result.current.pace).toBe('slow');
    serverPush(status('idle'));
    serverPush(
      live({
        kind: 'tool.started',
        actor: 'agent',
        refId: 'tu-1',
        toolName: 'Read',
        label: 'read',
      }),
    );
    expect(result.current.pace).toBe('working');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(result.current.pace).toBe('stalled');
  });

  it('a peek on an open ticket follows the live session without starting it', async () => {
    client.getConversationState.mockResolvedValue('open');
    client.getSessionEvents.mockResolvedValue({
      events: [agentText('from the log')],
      cursor: 0,
      hasMore: false,
    });
    const { result } = mountTicket();
    await flush();
    expect(texts(result.current)).toEqual(['from the log']);
    // `started` says it follows the room; nothing was started.
    expect(result.current.started).toBe(true);
    expect(client.startSession).not.toHaveBeenCalled();
    expect(joins(TICKET)).toHaveLength(1);
    serverPush(agentText('a live reply'));
    expect(texts(result.current)).toEqual(['from the log', 'a live reply']);
  });

  it('a peek on a closed ticket only reads the log', async () => {
    const { result } = mountTicket();
    await flush();
    expect(joins(TICKET)).toHaveLength(0);
    socket.rooms.add(TICKET);
    serverPush(agentText('not followed'));
    expect(texts(result.current)).toEqual([]);
  });

  it('steers only after the join is acknowledged: message, answers and permission', async () => {
    socket.autoAck = false;
    const { result } = await started();
    act(() => {
      result.current.send('add a license file');
      result.current.answerQuestions('b1', [{ questionId: 'q1', optionId: 'o1' }]);
      result.current.answerPermission('t1', 'allow');
    });
    await flush();
    // Shown at once, sent once the room is joined.
    expect(ownerTexts(result.current)).toEqual(['add a license file']);
    expect(emitted(STEER, TICKET)).toEqual([]);

    serverAcks();
    await flush();
    expect(emitted(STEER, TICKET).map((m) => m['kind'])).toEqual([
      'user_message',
      'owner_answer',
      'permission',
    ]);
  });

  it('a denied join fails the send: the row goes, the words go back to the composer, the reason shows', async () => {
    socket.autoAck = false;
    const { result } = await started();
    act(() => {
      result.current.send('my careful words');
    });
    await flush();
    serverAcks({ ok: false, reason: 'not your session' });
    await flush();
    expect(emitted(STEER, TICKET)).toEqual([]);
    expect(ownerTexts(result.current)).toEqual([]);
    expect(result.current.error).toBe('Not sent: not your session');
    expect(localStorage.getItem(composerDraftKey(TICKET))).toBe('my careful words');
  });

  it('reads what it missed when the room is ready, and again after a reconnect', async () => {
    const { result } = await started();
    await flush();
    serverPush(agentText('seen live'));
    const readsBefore = client.getSessionEvents.mock.calls.length;

    socket.connected = false;
    fire('disconnect');
    expect(result.current.reconnecting).toBe(true);
    client.getSessionEvents.mockResolvedValue({
      events: [agentText('said while away')],
      cursor: 0,
      hasMore: false,
    });
    socket.connected = true;
    fire('connect');
    await flush();

    const rejoin = joins(TICKET).at(-1);
    expect(rejoin?.['lastSeq']).toBe(result.current.projection.lastSeq - 1);
    expect(client.getSessionEvents.mock.calls.length).toBe(readsBefore + 1);
    expect(client.getSessionEvents.mock.calls.at(-1)?.[4]).toMatchObject({ limit: 200 });
    expect(texts(result.current)).toEqual(['seen live', 'said while away']);
    expect(result.current.reconnecting).toBe(false);
  });
});

// 04-join-any-session: a headless run's events reach the room over a relay that may lose a
// message (the row is stored). A live event past the next seq makes the hook read what came after
// the last one it has, so the thread stays whole and in order.
describe('useSession — a gap in the live stream', () => {
  beforeEach(() => {
    installSocket();
  });
  afterEach(() => {
    cleanup();
  });

  it('reads the missed events since the last seq, then shows them in order', async () => {
    const KEY = 'step:run-1';
    const at = (n: number, text: string): SessionEvent => ({
      id: `gap-${String(n)}`,
      seq: n,
      ticketId: KEY,
      turnId: 'run-rec-1',
      ts: '2026-10-19T00:00:00.000Z',
      kind: 'agent.text',
      actor: 'agent',
      refId: `r-${String(n)}`,
      text,
      state: 'done',
    });
    const loadEvents = vi.fn((opts: { limit: number; since?: number }) =>
      Promise.resolve({
        events: opts.since === undefined ? [at(1, 'one')] : [at(2, 'two'), at(3, 'three')],
      }),
    );
    const { result } = renderHook(() =>
      useSession({
        apiUrl: 'http://api.test',
        accessToken: 't',
        crId: '',
        ticketId: null,
        feature: { key: KEY, loadEvents },
      }),
    );
    await flush();
    expect(texts(result.current)).toEqual(['one']);
    // seq 2 was lost on the relay; seq 3 arrives live.
    serverPush(at(3, 'three'));
    await flush();
    expect(loadEvents).toHaveBeenLastCalledWith({ since: 1, limit: 200 });
    expect(texts(result.current)).toEqual(['one', 'two', 'three']);
    // The next event in sequence is appended as it comes, no read.
    loadEvents.mockClear();
    serverPush(at(4, 'four'));
    await flush();
    expect(loadEvents).not.toHaveBeenCalled();
    expect(texts(result.current)).toEqual(['one', 'two', 'three', 'four']);
  });
});
