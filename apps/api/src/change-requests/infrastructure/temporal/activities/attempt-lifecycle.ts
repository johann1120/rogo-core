// One attempt's lifecycle for a long activity (_plans/early-lint-and-lint-limits.md 3.3, extracted
// from `execute-activity.ts`): a timer heartbeat for the whole attempt, and Temporal's cancellation
// turned into an abort signal the work honours — a subprocess killed with its group before the
// attempt settles. Every long activity uses this one; none keeps a copy.

import { Context } from '@temporalio/activity';

import { safeHeartbeat } from '../../../../shared/infrastructure/temporal/heartbeat.js';
import { ActivityCancelledError } from '../../../core/domain/cancellation.js';

// Heartbeat cadence for the WHOLE attempt (architecture-review Phase 5). A
// timer beat keeps the attempt alive through a silent stretch (context
// gathering, a long tool turn, the delivery commit) that the runner's
// per-message beat never covers. It is also the only way the attempt hears of
// a cancel: Temporal answers a cancel in the reply to a heartbeat — `CANCELLED`,
// or `NOT_FOUND` once the cancelled run has closed — so the beat sets how late a
// cancelled change request's running step stops. 2 s is the ceiling, matched by
// the worker's heartbeat throttle (`HEARTBEAT_THROTTLE_OPTIONS`); a quarter of
// the attempt's own heartbeat timeout when that is shorter (step-execution-limits
// 2.6; the setting's floor, 30 s, keeps it above that today).
const MAX_HEARTBEAT_INTERVAL_MS = 2000;

// The attempt's heartbeat timer interval. Read from the activity's own info,
// never from settings (depcruise `activities-not-to-port-getters`). 2 s
// outside an activity context (unit callers) or when the attempt carries no
// heartbeat timeout — the SDK declares it optional.
export function heartbeatIntervalMs(): number {
  try {
    const timeoutMs = Context.current().info.heartbeatTimeoutMs;
    if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return MAX_HEARTBEAT_INTERVAL_MS;
    }
    return Math.min(MAX_HEARTBEAT_INTERVAL_MS, timeoutMs / 4);
  } catch {
    // silent-catch-ok: probe — outside an activity the interval is the default
    return MAX_HEARTBEAT_INTERVAL_MS;
  }
}

// The activity's cancellation signal, or null outside an activity context
// (unit callers) — there is nothing to cancel from then.
export function cancellationSignal(): AbortSignal | null {
  try {
    return Context.current().cancellationSignal;
  } catch {
    // silent-catch-ok: probe — outside an activity there is no signal
    return null;
  }
}

export interface AttemptLifecycleOptions {
  // The abort's reason when Temporal cancels the attempt; `ActivityCancelledError` by default.
  cancelReason?: () => Error;
  // Told the heartbeat interval once, before the work starts (the attempt's timeouts line).
  onStart?: (heartbeatIntervalMs: number) => void;
}

/** Runs `work` with a timer heartbeat and Temporal's cancellation as its abort signal. */
export async function withAttemptLifecycle<T>(
  options: AttemptLifecycleOptions,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ac = new AbortController();
  const cancel = cancellationSignal();
  const reason = options.cancelReason ?? ((): Error => new ActivityCancelledError());
  const onCancel = (): void => {
    ac.abort(reason());
  };
  if (cancel?.aborted) onCancel();
  else cancel?.addEventListener('abort', onCancel, { once: true });
  const intervalMs = heartbeatIntervalMs();
  options.onStart?.(intervalMs);
  const hb = setInterval(() => {
    safeHeartbeat();
  }, intervalMs);
  try {
    return await work(ac.signal);
  } finally {
    clearInterval(hb);
    cancel?.removeEventListener('abort', onCancel);
  }
}
