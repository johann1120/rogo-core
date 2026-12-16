// Taking and holding a slot on a subscription (_plans/subscription-fallback/design.md,
// D8). A caller asks for a lease; when none is free it asks again every
// `SLOT_POLL_MS` for up to its wait, beating while it waits, and gives up on
// cancel. A lease it holds is renewed every `LEASE_RENEW_MS` until released.
// A renewal that fails is logged (`subscription.lease_lost`) and the run goes
// on: a running step is never stopped for it (Q8), so the count can briefly go
// over the limit.

import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from 'pino';
import type { HarnessId } from '../../../../agent-execution/core/domain/execution-profile.js';
import { ActivityCancelledError } from '../../../../change-requests/core/domain/cancellation.js';
import { currentRunIds, withRunContext } from '../../../../run-context.js';
import {
  LEASE_RENEW_MS,
  LEASE_TTL_MS,
  type LeaseKind,
  SLOT_POLL_MS,
  type SubscriptionLease,
} from '../../../core/domain/subscriptions/subscription.js';
import type { ISubscriptionStore } from '../../../core/ports/SubscriptionStore.port.js';

// The clock a wait runs on — real by default, moved by hand in a test.
export interface SlotClock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

export const realClock: SlotClock = {
  now: () => Date.now(),
  sleep: async (ms, signal) => {
    await sleep(ms, undefined, signal === undefined ? undefined : { signal });
  },
};

export interface SlotRequest {
  readonly store: ISubscriptionStore;
  readonly harness: HarnessId;
  readonly kind: LeaseKind;
  readonly holder: string;
  // How long to wait for a free slot; 0 asks once.
  readonly waitMs: number;
  readonly signal?: AbortSignal;
  // Called on every ask while waiting — the activity's heartbeat.
  readonly onWait?: () => void;
  readonly clock?: SlotClock;
}

// A lease, or null when none came free within the wait. Throws
// `ActivityCancelledError` when the signal fires.
export async function acquireSlot(request: SlotRequest): Promise<SubscriptionLease | null> {
  const clock = request.clock ?? realClock;
  const until = clock.now() + request.waitMs;
  for (;;) {
    if (request.signal?.aborted === true) throw new ActivityCancelledError();
    const lease = await request.store.acquireLease(request.harness, {
      kind: request.kind,
      holder: request.holder,
      ttlMs: LEASE_TTL_MS,
    });
    if (lease !== null) return lease;
    if (clock.now() >= until) return null;
    request.onWait?.();
    try {
      await clock.sleep(Math.min(SLOT_POLL_MS, Math.max(until - clock.now(), 0)), request.signal);
    } catch {
      throw new ActivityCancelledError();
    }
  }
}

// Keeps `lease` alive until the returned release is called. Release is
// idempotent and never throws.
export function holdSlot(
  store: ISubscriptionStore,
  lease: SubscriptionLease,
  logger: Pick<Logger, 'warn'> & Partial<Pick<Logger, 'debug'>>,
): () => Promise<void> {
  let released = false;
  let lost = false;
  const heldFrom = Date.now();
  // Each renewal in the holder's frame (run-logging 0.3).
  const holderIds = currentRunIds();
  const timer = setInterval(() => {
    withRunContext(holderIds, () => {
      void store.renewLease(lease.id, LEASE_TTL_MS).then(
        (renewed) => {
          if (!renewed) markLost('expired');
        },
        (error: unknown) => {
          markLost('renew_failed', error);
        },
      );
    });
  }, LEASE_RENEW_MS);
  timer.unref();
  function markLost(reason: string, error?: unknown): void {
    if (released || lost) return;
    lost = true;
    logger.warn(
      {
        harness: lease.harness,
        kind: lease.kind,
        holder: lease.holder,
        leaseId: lease.id,
        reason,
        ...(error !== undefined && { err: error }),
      },
      'subscription.lease_lost',
    );
  }
  return async () => {
    if (released) return;
    released = true;
    clearInterval(timer);
    // The release in the holder's frame too: it can be called from a `finally` far from it.
    await withRunContext(holderIds, async () => {
      const ok = await store.releaseLease(lease.id).then(
        () => true,
        (error: unknown) => {
          logger.warn(
            { harness: lease.harness, leaseId: lease.id, err: error },
            'subscription.lease_release_failed',
          );
          return false;
        },
      );
      if (ok) {
        logger.debug?.(
          {
            harness: lease.harness,
            kind: lease.kind,
            holder: lease.holder,
            leaseId: lease.id,
            heldMs: Date.now() - heldFrom,
          },
          'subscription.lease.released',
        );
      }
    });
  };
}

// The first of `harnesses` (in order) with a free slot: each is asked once,
// and when none is free all are asked again every `SLOT_POLL_MS` for up to the
// wait (D5 rule 6, Q1 — a busy link is passed over for the next, and the wait
// is only for when every usable link is busy). Null when none came free.
export async function acquireFirstSlot<T extends { readonly harness: HarnessId }>(
  request: Omit<SlotRequest, 'harness'> & { readonly candidates: readonly T[] },
): Promise<{ candidate: T; lease: SubscriptionLease } | null> {
  const clock = request.clock ?? realClock;
  const until = clock.now() + request.waitMs;
  for (;;) {
    if (request.signal?.aborted === true) throw new ActivityCancelledError();
    for (const candidate of request.candidates) {
      const lease = await request.store.acquireLease(candidate.harness, {
        kind: request.kind,
        holder: request.holder,
        ttlMs: LEASE_TTL_MS,
      });
      if (lease !== null) return { candidate, lease };
    }
    if (clock.now() >= until) return null;
    request.onWait?.();
    try {
      await clock.sleep(Math.min(SLOT_POLL_MS, Math.max(until - clock.now(), 0)), request.signal);
    } catch {
      throw new ActivityCancelledError();
    }
  }
}
