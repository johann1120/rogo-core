// @vitest-environment jsdom
// The live wiring, extracted from `CrLiveView` so the standalone plan page
// shares it. What is worth pinning is each invariant in the hook's header:
// one coalesced refetch per burst (with a max wait), the revision guard
// against a read that raced the write, the cheap "did anything move?" check
// on join and on the poll, a server re-render only when the surface changes,
// and one throttled refresh for an expired token — plus the adopt race: a new
// server snapshot must not throw away what the socket delivered while the
// refetch was in flight.

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportClientEvent } from '../../platform/lib/clientTelemetry';
import {
  changeRequest,
  definition,
  record,
  snapshot,
  ticket,
} from '../../shared/lib/__fixtures__/snapshot';
import { REJOIN_DELAYS_MS } from '../../shared/lib/roomRefusal';
import type { CrSnapshot, WorkflowEventOnWire } from '../lib/snapshotTypes';

import { useLiveCrSnapshot } from './useLiveCrSnapshot';

const router = vi.hoisted(() => ({ refresh: vi.fn(), push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

// A socket whose handlers this spec can fire: `connect` drives the join, and
// the join's own ack callback is what the revision check hangs off.
const handlers: {
  connect: (() => void) | null;
  disconnect: (() => void) | null;
  connectError: ((error: Error) => void) | null;
  any: ((name: string, payload: unknown) => void) | null;
  joinAck: ((ack?: { ok: true } | { ok: false; reason: string }) => void) | null;
  roomRefused: ((refusal: { room: string; kind: string; reason: string }) => void) | null;
  joins: number;
} = {
  connect: null,
  disconnect: null,
  connectError: null,
  any: null,
  joinAck: null,
  roomRefused: null,
  joins: 0,
};

vi.mock('../../shared/lib/socketClient', () => {
  const socket = {
    connected: false,
    connect: vi.fn(),
    emit: vi.fn((event: string, _payload: unknown, ack?: () => void) => {
      if (event !== 'join:cr') return;
      handlers.joins += 1;
      if (ack !== undefined) handlers.joinAck = ack;
    }),
    on: vi.fn((event: string, fn: (...args: never[]) => void) => {
      if (event === 'connect') handlers.connect = fn;
      if (event === 'disconnect') handlers.disconnect = fn;
      if (event === 'connect_error') handlers.connectError = fn as (error: Error) => void;
      if (event === 'room.refused') handlers.roomRefused = fn as typeof handlers.roomRefused;
    }),
    off: vi.fn(),
    onAny: vi.fn((fn: (name: string, payload: unknown) => void) => {
      handlers.any = fn;
    }),
    offAny: vi.fn(),
  };
  return { getSocket: () => socket };
});

vi.mock('../../platform/lib/clientTelemetry', () => ({ reportClientEvent: vi.fn() }));

// The debounce's trailing edge plus a margin; every "one fetch" assertion
// waits this long so it is the coalescing, not the timing, that is pinned.
const DEBOUNCE_MAX = 400;

// The API the hook talks to: the cheap revision read and the full snapshot.
// Snapshot responses come off a queue (the last one repeats) so a test can
// script "stale, then current".
const api = {
  revision: 0,
  revisionStatus: 200,
  snapshotStatus: 200,
  snapshots: [] as CrSnapshot[],
  revisionCalls: 0,
  snapshotCalls: 0,
};

function response(status: number, data: unknown): Response {
  return {
    ok: status === 200,
    status,
    json: () => (status === 200 ? Promise.resolve({ data }) : Promise.reject(new Error('no body'))),
  } as Response;
}

function installFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      if (url.endsWith('/snapshot')) {
        api.snapshotCalls += 1;
        const next = api.snapshots.length > 1 ? api.snapshots.shift() : api.snapshots[0];
        // Default to the pipeline surface, so an unscripted refetch never
        // reads as a surface change.
        return Promise.resolve(response(api.snapshotStatus, next ?? pipeline()));
      }
      api.revisionCalls += 1;
      return Promise.resolve(response(api.revisionStatus, { id: 'cr-1', revision: api.revision }));
    }),
  );
}

function event(over: Partial<WorkflowEventOnWire>): WorkflowEventOnWire {
  return {
    type: 'cr.state.changed',
    correlationId: 'corr-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    occurredAt: '2026-01-01T00:00:05Z',
    data: { toStatus: 'implementation' },
    ...over,
  };
}

// A CR on the pipeline surface: no intake step, no review ticket.
function pipeline(over?: Partial<CrSnapshot>): CrSnapshot {
  return snapshot({
    changeRequest: changeRequest({ status: 'design', revision: 0 }),
    workflowDefinition: definition([]),
    ...over,
  });
}

const reviewTicket = ticket({
  id: 't-review',
  activityType: 'design_review_l1',
  kind: 'human',
  status: 'pending',
});

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function connectAndJoin(): void {
  act(() => {
    handlers.connect?.();
  });
  act(() => {
    handlers.joinAck?.();
  });
}

function fire(name: string, payload: WorkflowEventOnWire): void {
  act(() => {
    handlers.any?.(name, payload);
  });
}

function mount(s: CrSnapshot) {
  return renderHook(
    ({ snap }: { snap: CrSnapshot }) => useLiveCrSnapshot(snap, 'https://api', 't'),
    {
      initialProps: { snap: s },
    },
  );
}

describe('useLiveCrSnapshot', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    handlers.connect = null;
    handlers.disconnect = null;
    handlers.connectError = null;
    handlers.any = null;
    handlers.joinAck = null;
    handlers.roomRefused = null;
    handlers.joins = 0;
    api.revision = 0;
    api.revisionStatus = 200;
    api.snapshotStatus = 200;
    api.snapshots = [];
    api.revisionCalls = 0;
    api.snapshotCalls = 0;
    router.refresh.mockReset();
    vi.mocked(reportClientEvent).mockReset();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    installFetch();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('join', () => {
    it('asks only whether anything moved, and fetches nothing when it did not', async () => {
      const { result } = mount(pipeline());
      connectAndJoin();
      await tick(0);
      expect(api.revisionCalls).toBe(1);
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(0);
      expect(result.current.connected).toBe(true);
    });

    it('fetches the snapshot once when the revision moved, and adopts it', async () => {
      api.revision = 2;
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 2 }) }),
      ];
      const { result } = mount(pipeline());
      connectAndJoin();
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(1);
      expect(result.current.state.changeRequest.status).toBe('planning');
      expect(result.current.state.changeRequest.revision).toBe(2);
    });

    it('falls back to a full fetch when the cheap read fails for any other reason', async () => {
      api.revisionStatus = 500;
      mount(pipeline());
      connectAndJoin();
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(1);
      expect(router.refresh).not.toHaveBeenCalled();
    });
  });

  describe('coalescing', () => {
    it('keeps the checkpoint while a burst coalesces into one fetch', async () => {
      const { result } = mount(pipeline());
      for (let i = 0; i < 5; i += 1) {
        fire('cr.state.changed', event({ data: { toStatus: 'implementation' } }));
        await tick(50);
      }
      // Progress waits for the authoritative refetch.
      expect(result.current.state.changeRequest.status).toBe('design');
      expect(api.snapshotCalls).toBe(0);
      await tick(300);
      expect(api.snapshotCalls).toBe(1);
    });

    it('never defers past the max wait — a long burst still fetches mid-burst', async () => {
      mount(pipeline());
      // Events every 100 ms for 1.4 s: closer than the trailing edge, so a
      // plain debounce would wait until the burst ended.
      for (let i = 0; i < 14; i += 1) {
        fire('cr.changed', event({ type: 'cr.changed', data: { revision: i + 1 } }));
        await tick(100);
        if (i === 9) expect(api.snapshotCalls).toBe(1);
      }
      await tick(300);
      expect(api.snapshotCalls).toBe(2);
    });

    it('bumps the watermark off cr.changed without folding it', async () => {
      const { result } = mount(pipeline());
      fire(
        'cr.changed',
        event({ type: 'cr.changed', data: { revision: 4, reason: 'phase.status' } }),
      );
      expect(result.current.state.changeRequest.revision).toBe(0);
      api.snapshots = [pipeline({ changeRequest: changeRequest({ revision: 4 }) })];
      await tick(DEBOUNCE_MAX);
      expect(result.current.state.changeRequest.revision).toBe(4);
    });

    it('refetchNow skips the debounce', async () => {
      api.snapshots = [pipeline({ changeRequest: changeRequest({ status: 'planning' }) })];
      const { result } = mount(pipeline());
      act(() => {
        result.current.refetchNow();
      });
      await tick(0);
      expect(api.snapshotCalls).toBe(1);
      expect(result.current.state.changeRequest.status).toBe('planning');
    });
  });

  describe('revision guard', () => {
    it('drops a refetch stamped below the highest revision seen and asks again', async () => {
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 3 } }));
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 1 }) }),
        pipeline({ changeRequest: changeRequest({ status: 'implementation', revision: 3 }) }),
      ];
      const { result } = mount(pipeline());
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 3 } }));
      await tick(DEBOUNCE_MAX);
      // The stale read was dropped, not shown.
      expect(result.current.state.changeRequest.status).not.toBe('planning');
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(2);
      expect(result.current.state.changeRequest.status).toBe('implementation');
      expect(result.current.state.changeRequest.revision).toBe(3);
    });

    it('accepts what the server has after three drops', async () => {
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 1 }) }),
      ];
      const { result } = mount(pipeline());
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 9 } }));
      for (let i = 0; i < 4; i += 1) await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(4);
      expect(result.current.state.changeRequest.status).toBe('planning');
    });
  });

  describe('surface', () => {
    it('asks the server to re-render only when the surface changes', async () => {
      const { result } = mount(pipeline());
      // Same surface, different status: client-side only.
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 1 }) }),
      ];
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 1 } }));
      await tick(DEBOUNCE_MAX);
      expect(result.current.state.changeRequest.status).toBe('planning');
      expect(router.refresh).not.toHaveBeenCalled();

      // A review ticket opened: the page must become the review surface.
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ revision: 2 }), openTickets: [reviewTicket] }),
      ];
      fire('cr.human.requested', event({ type: 'cr.human.requested', data: {} }));
      await tick(DEBOUNCE_MAX);
      expect(router.refresh).toHaveBeenCalledTimes(1);
    });

    it('answers cr.human.resolved with a refetch, not a server re-render', async () => {
      api.snapshots = [pipeline({ changeRequest: changeRequest({ revision: 1 }) })];
      mount(pipeline());
      fire('cr.human.resolved', event({ type: 'cr.human.resolved', data: {} }));
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(1);
      expect(router.refresh).not.toHaveBeenCalled();
    });
  });

  describe('nets under the socket', () => {
    it('refetches when the tab becomes visible', async () => {
      mount(pipeline());
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(1);
    });

    it('polls the revision when the socket never connects, and fetches on a higher one', async () => {
      api.revision = 2;
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 2 }) }),
      ];
      const { result } = mount(pipeline());
      expect(result.current.connected).toBe(false);
      await tick(19_000);
      expect(api.revisionCalls).toBe(0);
      await tick(1000 + DEBOUNCE_MAX);
      expect(api.revisionCalls).toBe(1);
      expect(api.snapshotCalls).toBe(1);
      expect(result.current.state.changeRequest.status).toBe('planning');
    });

    it('stops polling once the CR is terminal', async () => {
      mount(pipeline({ changeRequest: changeRequest({ status: 'completed' }) }));
      await tick(60_000);
      expect(api.revisionCalls).toBe(0);
    });

    it('marks the socket degraded on connect_error and tightens the poll to 5 s', async () => {
      const { result } = mount(pipeline());
      act(() => {
        handlers.connectError?.(new Error('xhr poll error'));
      });
      expect(result.current.degraded).toBe(true);
      expect(reportClientEvent).toHaveBeenCalledWith(
        'https://api',
        't',
        'client.socket.connect_error',
        { crId: 'cr-1', message: 'xhr poll error' },
        { level: 'warn' },
      );
      await tick(5000);
      expect(api.revisionCalls).toBe(1);
      // Back up: the poll relaxes again.
      act(() => {
        handlers.connect?.();
      });
      expect(result.current.degraded).toBe(false);
      await tick(5000);
      expect(api.revisionCalls).toBe(1);
    });
  });

  describe('a refused room', () => {
    it('a refused join tightens the poll and joins again, a bounded number of times', async () => {
      const { result } = mount(pipeline());
      act(() => {
        handlers.connect?.();
      });
      expect(handlers.joins).toBe(1);
      for (const delay of REJOIN_DELAYS_MS) {
        const before = handlers.joins;
        act(() => {
          handlers.joinAck?.({ ok: false, reason: 'denied' });
        });
        expect(result.current.degraded).toBe(true);
        await tick(delay);
        expect(handlers.joins).toBe(before + 1);
      }
      const last = handlers.joins;
      act(() => {
        handlers.joinAck?.({ ok: false, reason: 'denied' });
      });
      await tick(60_000);
      expect(handlers.joins).toBe(last);
      expect(api.snapshotCalls).toBe(0);
    });

    it('a refused delivery joins again at once; the ok ack reads what was missed', async () => {
      api.revision = 3;
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 3 }) }),
      ];
      const { result } = mount(pipeline());
      act(() => {
        handlers.connect?.();
      });
      act(() => {
        handlers.roomRefused?.({ room: 'cr:other', kind: 'cr', reason: 'denied' });
      });
      expect(handlers.joins).toBe(1);
      act(() => {
        handlers.roomRefused?.({ room: 'cr:cr-1', kind: 'cr', reason: 'unavailable' });
      });
      expect(handlers.joins).toBe(2);
      expect(result.current.degraded).toBe(true);
      act(() => {
        handlers.joinAck?.({ ok: true });
      });
      expect(result.current.degraded).toBe(false);
      await tick(DEBOUNCE_MAX);
      expect(result.current.state.changeRequest.revision).toBe(3);
    });
  });

  describe('expired token', () => {
    it("answers the socket's unauthorized with one throttled refresh", () => {
      mount(pipeline());
      act(() => {
        handlers.connectError?.(new Error('unauthorized'));
      });
      act(() => {
        handlers.connectError?.(new Error('unauthorized'));
      });
      expect(router.refresh).toHaveBeenCalledTimes(1);
    });

    it('answers a 401 on the snapshot with the same refresh, not a failure beacon', async () => {
      api.snapshotStatus = 401;
      mount(pipeline());
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 1 } }));
      await tick(DEBOUNCE_MAX);
      expect(router.refresh).toHaveBeenCalledTimes(1);
      const events = vi.mocked(reportClientEvent).mock.calls.map((c) => c[2]);
      expect(events).not.toContain('client.snapshot_refetch_failed');
      expect(events).toContain('client.token.refresh_requested');
    });

    it('answers a 401 on the poll the same way, still throttled', async () => {
      api.revisionStatus = 401;
      mount(pipeline());
      await tick(20_000);
      await tick(20_000);
      expect(api.revisionCalls).toBe(2);
      expect(router.refresh).toHaveBeenCalledTimes(1);
    });

    it('beacons any other refetch failure', async () => {
      api.snapshotStatus = 500;
      mount(pipeline());
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 1 } }));
      await tick(DEBOUNCE_MAX);
      expect(router.refresh).not.toHaveBeenCalled();
      expect(reportClientEvent).toHaveBeenCalledWith(
        'https://api',
        't',
        'client.snapshot_refetch_failed',
        { crId: 'cr-1', message: 'load snapshot failed (500)' },
        { level: 'error' },
      );
    });
  });

  describe('adopting a server snapshot', () => {
    it('rejects a late refetch from an older generation/sequence', () => {
      const initial = withIdentity(pipeline(), 0, 10);
      const { result, rerender } = mount(initial);
      fire('cr.state.changed', event({ data: { toStatus: 'completed' } }));
      rerender({
        snap: withIdentity(
          pipeline({ changeRequest: changeRequest({ status: 'planning' }) }),
          0,
          9,
        ),
      });
      expect(result.current.state.projection.seq).toBe(10);
      expect(result.current.state.changeRequest.status).toBe(initial.changeRequest.status);
      rerender({
        snap: withIdentity(
          pipeline({ changeRequest: changeRequest({ status: 'implementation' }) }),
          0,
          11,
        ),
      });
      expect(result.current.state.projection.seq).toBe(11);
      expect(result.current.state.changeRequest.status).toBe('implementation');
      rerender({ snap: withIdentity(pipeline(), 1, 0) });
      rerender({ snap: withIdentity(pipeline(), 0, 999) });
      expect(result.current.state.projection.generation).toBe(1);
    });

    it('after a redo the refetched snapshot drops the replaced attempt; a late event of it does not bring it back and the replacement’s stays', async () => {
      const kept = record({ id: 'design', activityType: 'solution_architect', status: 'success' });
      const replaced = record({ id: 'old-review', activityType: 'plan_review', status: 'success' });
      const { result } = mount(
        withIdentity(pipeline({ crActivityRecords: [kept, replaced] }), 0, 10),
      );
      connectAndJoin();
      api.snapshots = [
        withIdentity(
          pipeline({
            changeRequest: changeRequest({
              status: 'design',
              revision: 4,
              updatedAt: '2026-01-01T00:00:10Z',
            }),
            crActivityRecords: [kept],
          }),
          1,
          0,
        ),
      ];
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 4 } }));
      await tick(DEBOUNCE_MAX);
      const ids = () => result.current.state.crActivityRecords.map((row) => row.id);
      expect(ids()).toEqual(['design']);

      fire(
        'cr.activity.completed',
        event({
          type: 'cr.activity.completed',
          occurredAt: '2026-01-01T00:00:09Z',
          data: { activityRecordId: 'old-review', activityType: 'plan_review', status: 'success' },
        }),
      );
      expect(ids()).toEqual(['design']);
      fire(
        'cr.activity.started',
        event({
          type: 'cr.activity.started',
          occurredAt: '2026-01-01T00:00:12Z',
          data: { activityRecordId: 'new-review', activityType: 'plan_review' },
        }),
      );
      expect(ids()).toEqual(['design', 'new-review']);
      await tick(DEBOUNCE_MAX);
      expect(ids()).toEqual(['design', 'new-review']);
    });

    it('raises the watermark off a server snapshot too', async () => {
      const { rerender } = mount(pipeline());
      rerender({ snap: pipeline({ changeRequest: changeRequest({ revision: 5 }) }) });
      // A refetch stamped below 5 is now stale.
      api.snapshots = [
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 2 }) }),
        pipeline({ changeRequest: changeRequest({ status: 'planning', revision: 5 }) }),
      ];
      fire('cr.changed', event({ type: 'cr.changed', data: { revision: 5 } }));
      await tick(DEBOUNCE_MAX);
      await tick(DEBOUNCE_MAX);
      expect(api.snapshotCalls).toBe(2);
    });
  });

  // failures-always-visible 2.3 — the park folds into the snapshot's problem
  // (the refetch then replaces it with the stored one); no reason lives only
  // in the hook any more.
  it('waits for the authoritative park checkpoint after cr.blocked', () => {
    const { result } = mount(snapshot());
    fire('cr.blocked', event({ type: 'cr.blocked', data: { reason: 'waiting on the owner' } }));
    expect(result.current.state.problem).toBeUndefined();
    expect(result.current.state.projection.state.park).toBeNull();
  });

  it('ignores anything that is not a cr.* event', async () => {
    const { result } = mount(snapshot({ changeRequest: changeRequest({ status: 'draft' }) }));
    fire('session.output', event({ type: 'session.output' }));
    expect(result.current.state.changeRequest.status).toBe('draft');
    expect(result.current.lastFoldedAt).toBeNull();
    await tick(DEBOUNCE_MAX);
    expect(api.snapshotCalls).toBe(0);
  });

  // plan-checklist-component Phase 4 — the latency gate reads this off
  // `__ROGO_DEBUG`: the event's own stamp beside the moment the fold ran.
  it('stamps the last folded cr.* event with its record id and the fold time', () => {
    vi.setSystemTime(new Date('2026-01-01T00:00:06.250Z'));
    const { result } = mount(snapshot());
    fire(
      'cr.activity.completed',
      event({
        type: 'cr.activity.completed',
        occurredAt: '2026-01-01T00:00:05Z',
        data: { activityRecordId: 'dev-rec', activityType: 'developer', status: 'success' },
      }),
    );
    expect(result.current.lastFoldedAt).toEqual({
      eventType: 'cr.activity.completed',
      activityRecordId: 'dev-rec',
      occurredAt: '2026-01-01T00:00:05Z',
      foldedAt: '2026-01-01T00:00:06.250Z',
    });
  });

  it('tears the subscription down: no fetch lands after unmount', async () => {
    api.snapshots = [pipeline({ changeRequest: changeRequest({ status: 'planning' }) })];
    const { unmount } = mount(pipeline());
    fire('cr.changed', event({ type: 'cr.changed', data: { revision: 1 } }));
    unmount();
    await tick(DEBOUNCE_MAX);
    expect(api.snapshotCalls).toBe(0);
  });
});

function withIdentity(snapshot: CrSnapshot, generation: number, seq: number): CrSnapshot {
  return {
    ...snapshot,
    projection: {
      ...snapshot.projection,
      generation,
      seq,
      state: { ...snapshot.projection.state, generation, seq },
    },
  };
}
