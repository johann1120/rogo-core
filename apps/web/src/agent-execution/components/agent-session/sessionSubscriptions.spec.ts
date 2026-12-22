// A tab's counted subscriptions to session rooms (02 S3), over a socket fake that keeps the
// server's rules: a join adds the tab to the key's room once it is acknowledged, a leave takes it
// out, and an event reaches the tab only while it is in the room. Asserted: two subscribers on one
// key join once and the last one out leaves; events reach only their key's subscribers; a steer
// waits for the join's ack (messages, answers and permissions alike) and a denied ack fails it;
// `onReady` runs on the first ack, on each reconnect's, and at once for a late subscriber.

import type { SessionEvent } from '@rogo/api-schemas';
import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REJOIN_DELAYS_MS, ROOM_REFUSED } from '@/shared/lib/roomRefusal';
import {
  JOIN_ACK_TIMEOUT_MS,
  JoinRefusedError,
  resetSessionSubscriptions,
  SESSION_EVENT,
  SESSION_JOIN,
  SESSION_LEAVE,
  SESSION_STEER,
  subscribeSession,
} from './sessionSubscriptions';

type Ack = (ack: { ok: true } | { ok: false; reason: string }) => void;
type Handler = (...args: unknown[]) => void;

class FakeSocket {
  connected = true;
  readonly handlers = new Map<string, Set<Handler>>();
  readonly emitted: { name: string; payload: Record<string, unknown> }[] = [];
  // Acks the server has not answered yet, by key, in order.
  readonly pendingAcks = new Map<string, Ack[]>();
  readonly connect = vi.fn();

  on(name: string, fn: Handler): this {
    const set = this.handlers.get(name) ?? new Set();
    set.add(fn);
    this.handlers.set(name, set);
    return this;
  }

  emit(name: string, payload: Record<string, unknown>, ack?: Ack): this {
    this.emitted.push({ name, payload });
    if (name === SESSION_JOIN && ack !== undefined) {
      const key = String(payload['ticketId']);
      this.pendingAcks.set(key, [...(this.pendingAcks.get(key) ?? []), ack]);
    }
    return this;
  }

  // The server answers the oldest join for the key.
  ack(key: string, answer?: { ok: false; reason: string }): void {
    const [first, ...rest] = this.pendingAcks.get(key) ?? [];
    if (first === undefined) throw new Error(`no join pending for ${key}`);
    this.pendingAcks.set(key, rest);
    first(answer ?? { ok: true });
  }

  fire(name: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(name) ?? []) fn(...args);
  }

  named(name: string, key?: string): Record<string, unknown>[] {
    return this.emitted
      .filter((e) => e.name === name && (key === undefined || e.payload['ticketId'] === key))
      .map((e) => e.payload);
  }

  asSocket(): Socket {
    return this as unknown as Socket;
  }
}

let seq = 0;
function event(key: string, text: string): SessionEvent {
  seq += 1;
  return {
    id: `e-${String(seq)}`,
    seq,
    ticketId: key,
    turnId: 't1',
    ts: '2026-10-19T10:00:00.000Z',
    kind: 'agent.text',
    actor: 'agent',
    refId: `r-${String(seq)}`,
    text,
    state: 'done',
  };
}

function subscriber() {
  return {
    events: [] as SessionEvent[],
    ready: 0,
    connection: [] as boolean[],
    seq: 0,
  };
}

function follow(socket: FakeSocket, key: string, s: ReturnType<typeof subscriber>) {
  return subscribeSession(socket.asSocket(), key, {
    onEvent: (e) => {
      s.events.push(e);
    },
    onReady: () => {
      s.ready += 1;
    },
    onConnection: (connected) => {
      s.connection.push(connected);
    },
    lastSeq: () => s.seq,
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

let socket: FakeSocket;

beforeEach(() => {
  resetSessionSubscriptions();
  socket = new FakeSocket();
  seq = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('subscribeSession — counted', () => {
  it('two subscribers on one key join once; the first out does not leave, the last one does', () => {
    const a = follow(socket, 'k1', subscriber());
    const b = follow(socket, 'k1', subscriber());
    expect(socket.named(SESSION_JOIN, 'k1')).toEqual([{ ticketId: 'k1' }]);

    a.release();
    expect(socket.named(SESSION_LEAVE)).toEqual([]);
    a.release();
    expect(socket.named(SESSION_LEAVE)).toEqual([]);
    b.release();
    expect(socket.named(SESSION_LEAVE)).toEqual([{ ticketId: 'k1' }]);
  });

  it('asks the join for what the furthest-behind subscriber missed', () => {
    const behind = subscriber();
    behind.seq = 7;
    follow(socket, 'k1', behind);
    expect(socket.named(SESSION_JOIN, 'k1')).toEqual([{ ticketId: 'k1', lastSeq: 7 }]);
  });

  it('does not join while disconnected; the connect joins every room held', () => {
    socket.connected = false;
    follow(socket, 'k1', subscriber());
    follow(socket, 'k2', subscriber());
    expect(socket.named(SESSION_JOIN)).toEqual([]);
    expect(socket.connect).toHaveBeenCalled();
    socket.connected = true;
    socket.fire('connect');
    expect(socket.named(SESSION_JOIN).map((p) => p['ticketId'])).toEqual(['k1', 'k2']);
  });
});

describe('subscribeSession — events by key', () => {
  it("an event reaches only its key's subscribers, every one of them", () => {
    const one = subscriber();
    const two = subscriber();
    const other = subscriber();
    follow(socket, 'k1', one);
    follow(socket, 'k1', two);
    follow(socket, 'k2', other);

    socket.fire(SESSION_EVENT, event('k1', 'for k1'));
    socket.fire(SESSION_EVENT, event('k3', 'for nobody'));

    expect(one.events.map((e) => e.id)).toEqual(['e-1']);
    expect(two.events.map((e) => e.id)).toEqual(['e-1']);
    expect(other.events).toEqual([]);
  });

  it('a released subscriber hears nothing more; the one left keeps hearing', () => {
    const gone = subscriber();
    const stays = subscriber();
    const first = follow(socket, 'k1', gone);
    follow(socket, 'k1', stays);
    first.release();
    socket.fire(SESSION_EVENT, event('k1', 'after'));
    expect(gone.events).toEqual([]);
    expect(stays.events.map((e) => e.id)).toEqual(['e-1']);
  });
});

describe('subscribeSession — steering waits for the ack', () => {
  it.each([
    ['a message', { kind: 'user_message', text: 'hi', clientId: 'c-1' }],
    ['answers', { kind: 'owner_answer', toolUseId: 'b1', answers: [{ questionId: 'q1' }] }],
    ['a permission', { kind: 'permission', toolUseId: 't1', decision: 'allow' }],
  ])('holds %s until the join is acknowledged, then sends it', async (_name, message) => {
    const sub = follow(socket, 'k1', subscriber());
    const sent = sub.steer(message);
    await settle();
    expect(socket.named(SESSION_STEER)).toEqual([]);

    socket.ack('k1');
    await sent;
    expect(socket.named(SESSION_STEER)).toEqual([{ ticketId: 'k1', ...message }]);
  });

  it('sends at once on a room already acknowledged', async () => {
    const sub = follow(socket, 'k1', subscriber());
    socket.ack('k1');
    await sub.steer({ kind: 'interrupt' });
    expect(socket.named(SESSION_STEER)).toEqual([{ ticketId: 'k1', kind: 'interrupt' }]);
  });

  it('a denied ack fails the steer with its reason, and sends nothing', async () => {
    const sub = follow(socket, 'k1', subscriber());
    const sent = sub.steer({ kind: 'user_message', text: 'hi' });
    socket.ack('k1', { ok: false, reason: 'not your session' });
    await expect(sent).rejects.toEqual(new JoinRefusedError('not your session'));
    expect(socket.named(SESSION_STEER)).toEqual([]);
  });

  it('a steer on a refused room asks to join again, and goes once it is let in', async () => {
    const sub = follow(socket, 'k1', subscriber());
    socket.ack('k1', { ok: false, reason: 'not yet' });
    const sent = sub.steer({ kind: 'user_message', text: 'now?' });
    expect(socket.named(SESSION_JOIN, 'k1')).toHaveLength(2);
    socket.ack('k1');
    await sent;
    expect(socket.named(SESSION_STEER)).toHaveLength(1);
  });

  it('a join that never comes back fails the steer after the timeout', async () => {
    vi.useFakeTimers();
    const sub = follow(socket, 'k1', subscriber());
    const sent = sub.steer({ kind: 'user_message', text: 'hi' });
    const outcome = expect(sent).rejects.toBeInstanceOf(JoinRefusedError);
    await vi.advanceTimersByTimeAsync(JOIN_ACK_TIMEOUT_MS);
    await outcome;
    expect(socket.named(SESSION_STEER)).toEqual([]);
  });

  it('a steer during a reconnect waits for the rejoin, not the old join', async () => {
    const sub = follow(socket, 'k1', subscriber());
    socket.ack('k1');
    socket.connected = false;
    socket.fire('disconnect');
    const sent = sub.steer({ kind: 'user_message', text: 'while down' });
    await settle();
    expect(socket.named(SESSION_STEER)).toEqual([]);
    socket.connected = true;
    socket.fire('connect');
    socket.ack('k1');
    await sent;
    expect(socket.named(SESSION_STEER)).toHaveLength(1);
  });
});

describe('subscribeSession — ready', () => {
  it('runs onReady on the first ack and on each reconnect, with the connection state', () => {
    const s = subscriber();
    follow(socket, 'k1', s);
    expect(s.ready).toBe(0);
    socket.ack('k1');
    expect(s.ready).toBe(1);

    socket.connected = false;
    socket.fire('disconnect');
    expect(s.connection.at(-1)).toBe(false);
    s.seq = 12;
    socket.connected = true;
    socket.fire('connect');
    // The rejoin asks for what it missed since its last seq.
    expect(socket.named(SESSION_JOIN, 'k1').at(-1)).toEqual({ ticketId: 'k1', lastSeq: 12 });
    expect(s.connection.at(-1)).toBe(true);
    socket.ack('k1');
    expect(s.ready).toBe(2);
  });

  it('an ack for a join the reconnect superseded is ignored', () => {
    const s = subscriber();
    follow(socket, 'k1', s);
    socket.fire('disconnect');
    socket.fire('connect');
    // The first join's late answer: not this room's state any more.
    socket.ack('k1', { ok: false, reason: 'stale' });
    expect(s.ready).toBe(0);
    socket.ack('k1');
    expect(s.ready).toBe(1);
  });

  it('a subscriber arriving on a room already in is told ready at once, without a second join', async () => {
    follow(socket, 'k1', subscriber());
    socket.ack('k1');
    const late = subscriber();
    follow(socket, 'k1', late);
    await settle();
    expect(late.ready).toBe(1);
    expect(late.connection).toEqual([true]);
    expect(socket.named(SESSION_JOIN, 'k1')).toHaveLength(1);
  });
});

function refuse(key: string, reason = 'denied'): void {
  socket.fire(ROOM_REFUSED, { room: `agent-session:${key}`, kind: 'agent-session', reason });
}

describe('subscribeSession — a room the server refused', () => {
  it('leaves ready, joins again from where it was, and catches up on the ok ack', async () => {
    const s = subscriber();
    const sub = follow(socket, 'k1', s);
    socket.ack('k1');
    s.seq = 7;
    refuse('k1', 'unavailable');
    expect(socket.named(SESSION_JOIN, 'k1').at(-1)).toEqual({ ticketId: 'k1', lastSeq: 7 });
    let sent = false;
    void sub.steer({ kind: 'interrupt' }).then(() => {
      sent = true;
    });
    await settle();
    expect(sent).toBe(false);
    socket.ack('k1');
    await settle();
    expect(sent).toBe(true);
    expect(s.ready).toBe(2);
  });

  it('a denied re-join is tried again a bounded number of times, then left', () => {
    vi.useFakeTimers();
    const s = subscriber();
    follow(socket, 'k1', s);
    socket.ack('k1');
    refuse('k1');
    const joins = (): number => socket.named(SESSION_JOIN, 'k1').length;
    expect(joins()).toBe(2);
    for (const delay of REJOIN_DELAYS_MS) {
      const before = joins();
      socket.ack('k1', { ok: false, reason: 'unknown session' });
      vi.advanceTimersByTime(delay - 1);
      expect(joins()).toBe(before);
      vi.advanceTimersByTime(1);
      expect(joins()).toBe(before + 1);
    }
    const last = joins();
    socket.ack('k1', { ok: false, reason: 'unknown session' });
    vi.advanceTimersByTime(60_000);
    expect(joins()).toBe(last);
  });

  it('a re-join that gets in starts the count over', () => {
    vi.useFakeTimers();
    follow(socket, 'k1', subscriber());
    socket.ack('k1');
    refuse('k1');
    socket.ack('k1', { ok: false, reason: 'unknown session' });
    vi.advanceTimersByTime(REJOIN_DELAYS_MS[0] ?? 0);
    socket.ack('k1');
    refuse('k1');
    socket.ack('k1', { ok: false, reason: 'unknown session' });
    const before = socket.named(SESSION_JOIN, 'k1').length;
    vi.advanceTimersByTime(REJOIN_DELAYS_MS[0] ?? 0);
    expect(socket.named(SESSION_JOIN, 'k1').length).toBe(before + 1);
  });

  it('ignores a refusal of a room it does not hold, and a refused first join is not retried', () => {
    vi.useFakeTimers();
    const s = subscriber();
    follow(socket, 'k1', s);
    socket.ack('k1', { ok: false, reason: 'unknown session' });
    refuse('k2');
    socket.fire(ROOM_REFUSED, { room: 'cr:k1', kind: 'cr', reason: 'denied' });
    vi.advanceTimersByTime(60_000);
    expect(socket.named(SESSION_JOIN)).toEqual([{ ticketId: 'k1' }]);
  });
});
