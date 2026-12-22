import type { Socket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  joinRefused,
  onRoomRefused,
  ROOM_REFUSED,
  type RoomJoinAck,
  roomRejoin,
} from './roomRefusal';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('roomRejoin', () => {
  it('joins again after each refusal, a bounded number of times', () => {
    const join = vi.fn();
    const rejoin = roomRejoin(join, [10, 20]);
    expect(rejoin.refused()).toBe(true);
    vi.advanceTimersByTime(9);
    expect(join).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(join).toHaveBeenCalledTimes(1);
    expect(rejoin.refused()).toBe(true);
    vi.advanceTimersByTime(20);
    expect(join).toHaveBeenCalledTimes(2);
    expect(rejoin.refused()).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(join).toHaveBeenCalledTimes(2);
  });

  it('starts over once a join succeeded, and stops when told', () => {
    const join = vi.fn();
    const rejoin = roomRejoin(join, [10]);
    rejoin.refused();
    vi.advanceTimersByTime(10);
    rejoin.joined();
    expect(rejoin.refused()).toBe(true);
    rejoin.stop();
    vi.advanceTimersByTime(100);
    expect(join).toHaveBeenCalledTimes(1);
  });
});

describe('the join ack and the refusal event', () => {
  it('reads an old api’s empty ack as joined', () => {
    const none: RoomJoinAck = undefined;
    expect(joinRefused(none)).toBe(false);
    expect(joinRefused({ ok: true })).toBe(false);
    expect(joinRefused({ ok: false, reason: 'denied' })).toBe(true);
  });

  it('hears only its own room', () => {
    const listeners = new Map<string, (payload: unknown) => void>();
    const socket = {
      on: (name: string, listener: (payload: unknown) => void) => listeners.set(name, listener),
      off: (name: string) => listeners.delete(name),
    } as unknown as Socket;
    const heard = vi.fn();
    const stop = onRoomRefused(socket, 'cr:1', heard);
    listeners.get(ROOM_REFUSED)?.({ room: 'cr:2', kind: 'cr', reason: 'denied' });
    expect(heard).not.toHaveBeenCalled();
    listeners.get(ROOM_REFUSED)?.({ room: 'cr:1', kind: 'cr', reason: 'denied' });
    expect(heard).toHaveBeenCalledWith({ room: 'cr:1', kind: 'cr', reason: 'denied' });
    stop();
    expect(listeners.has(ROOM_REFUSED)).toBe(false);
  });
});
