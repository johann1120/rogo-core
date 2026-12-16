// When a parked run may be resumed. `park` (change-requests/infrastructure/temporal/workflows/
// pause-cancel.ts) moves the status to `blocked`, publishes `cr.blocked` — an activity — and only
// then enters `waitForResume`, whose first act is `resumeRequested = false`. A Resume that reaches
// the run before that line — while the publish is in flight, or in the same workflow task as its
// completion, where a signal's handler runs before the activity resolves — is wiped by the reset,
// and the run waits for a Resume that already came: the case hangs to its timeout.
//
// A sim sees the park one activity round trip too early: the status query reads `blocked` as soon
// as `setCrStatusFn` returns, and a scripted `publishEventFn` records `cr.blocked` when its body
// runs, before the workflow has the result. On a quiet box the Resume nearly always arrives after
// the reset; on a busy one, now and then, it does not.
//
// `untilWaiting` reads the run's history instead: it waits once every activity it scheduled has
// closed and its last workflow task has completed — it has taken in everything that happened and
// asks for nothing more, so it sits in its wait.

import type { TestWorkflowEnvironment } from '@temporalio/testing';

// The test environment's own client's handle (`@temporalio/client` resolves to another version
// here).
type Handle = Pick<
  Awaited<ReturnType<TestWorkflowEnvironment['client']['workflow']['start']>>,
  'workflowId' | 'fetchHistory'
>;
type HistoryEvent = NonNullable<Awaited<ReturnType<Handle['fetchHistory']>>['events']>[number];

function isWaiting(events: readonly HistoryEvent[]): boolean {
  const open = new Set<string>();
  let taskOpen = false;
  for (const event of events) {
    if (event.activityTaskScheduledEventAttributes != null) open.add(String(event.eventId));
    const closed =
      event.activityTaskCompletedEventAttributes ??
      event.activityTaskFailedEventAttributes ??
      event.activityTaskTimedOutEventAttributes ??
      event.activityTaskCanceledEventAttributes;
    if (closed?.scheduledEventId != null) open.delete(String(closed.scheduledEventId));
    if (event.workflowTaskScheduledEventAttributes != null) taskOpen = true;
    if (
      event.workflowTaskCompletedEventAttributes != null ||
      event.workflowTaskFailedEventAttributes != null ||
      event.workflowTaskTimedOutEventAttributes != null
    ) {
      taskOpen = event.workflowTaskCompletedEventAttributes == null;
    }
  }
  return !taskOpen && open.size === 0;
}

// Resolves once the run waits (above); throws after `withinMs` of real time.
export async function untilWaiting(handle: Handle, withinMs = 20_000): Promise<void> {
  const deadline = Date.now() + withinMs;
  for (;;) {
    if (isWaiting((await handle.fetchHistory()).events ?? [])) return;
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting until ${handle.workflowId} waits`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}
