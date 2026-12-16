// Heartbeats the current Temporal activity if there is one, and no-ops
// otherwise (the api process, unit tests, any non-activity caller). A
// multi-minute Claude run must heartbeat under the heartbeatTimeout on
// executeActivityFn (P7-D8). Context.current() throws when called outside an
// activity — swallowed so the same agent code runs everywhere. Only that case
// is swallowed (failure-logging-and-diagnosis 2.6): a heartbeat that fails
// inside an activity is logged at warn and does not throw, because its callers
// are timers and per-message agent callbacks, where a throw would either crash
// the process or fail a run over a beat Temporal can miss without harm.
//
// Agents reach this through IActivityHeartbeat (registered in wiring.ts);
// the activity handler in this folder calls `safeHeartbeat` directly.

import { Context } from '@temporalio/activity';

import type { IActivityHeartbeat } from '../../../change-requests/core/ports/ActivityHeartbeat.port.js';
import { getLogger } from '../../../logger.js';

export function safeHeartbeat(details?: unknown): void {
  let context: Context;
  try {
    context = Context.current();
  } catch {
    // silent-catch-ok: probe — outside a Temporal activity there is nothing to heartbeat
    return;
  }
  try {
    context.heartbeat(details);
  } catch (error) {
    getLogger().warn(
      { err: error, activityType: context.info.activityType, attempt: context.info.attempt },
      'activity.heartbeat.failed',
    );
  }
}

export class TemporalActivityHeartbeat implements IActivityHeartbeat {
  beat(details?: unknown): void {
    safeHeartbeat(details);
  }
}
