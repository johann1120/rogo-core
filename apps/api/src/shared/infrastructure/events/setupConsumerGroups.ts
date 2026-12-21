// Creates the Phase 6 consumer groups, BUSYGROUP-safe so reboots are
// no-ops. `'$'` start position means we only read events published after
// the group was first created (P6-D2).

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Redis } from 'ioredis';
import { WORK_SIGNALS_STREAM } from '../../../dispatch/infrastructure/events/RedisWorkSignal.js';
import { getLogger } from '../../../logger.js';

export const EVENTS_STREAM = 'rogo:events';
export const SOCKETIO_GROUP = 'rogo-socketio';
// Phase 10 — third group: projects lifecycle events into notifications.
export const NOTIFICATION_GROUP = 'rogo-notifications';
// Stage 3 (6b) — the Dashboard's group, on its own stream: an intake's or a
// work item's change, forwarded to the customer's room (6c).
export const IN_FLIGHT_GROUP = 'in-flight';
// Stage 3 (6c) — the Dashboard's group on the CR stream: every `cr.changed`,
// forwarded to the room of the CR's customer.
export const IN_FLIGHT_EVENTS_GROUP = 'rogo-in-flight';
// Stage 4 (7c) — the Dispatcher's groups: a change request that changed or finished a step, and
// every work signal but its own, wake an evaluation of the customer.
export const DISPATCH_EVENTS_GROUP = 'rogo-dispatch';
export const DISPATCH_GROUP = 'dispatch';
// The Run Recorder (_plans/cr-retro/run-analysis-service.md, 4.5): created from the start of the
// stream, so the backlog still in it is recorded; the recording cutoff decides what counts.
export const RUN_RECORDER_GROUP = 'rogo-run-recorder';
// The run retrospectives (_plans/cr-retro/run-retrospective-service.md, 4.5): created at `$`, so
// the first boot does not run retrospectives on every CR sealed since the recording cutoff.
export const RUN_RETROSPECTIVES_GROUP = 'rogo-run-retrospectives';
// The run audit (_plans/cr-retro/run-audit-service.md, 3.4): created at `$`; the sweeper audits
// the records sealed before it existed.
export const RUN_AUDIT_GROUP = 'rogo-run-audit';
// Bot hooks (_plans/cr-retro/improvement-bot.md, 2.3): created at `$`, so a hook is not sent the
// stream's backlog; a person's redelivery re-sends past events from the event log.
export const BOT_HOOKS_GROUP = 'rogo-bot-hooks';
// Decisions (_plans/jev/jev-pilots-implementation.md 4.2): a park triaged, and a resumed park's
// outcome labelled. Created at `$`: a park from before it existed is the boot backstop's.
export const DECISIONS_GROUP = 'rogo-decisions';
// Agent signals (_plans/change-request-agent-interface.md, 5.1): a change request's cause or ending
// becomes a `cr.signal.*`. Created at `$`: a cause from before it existed is the sweep's.
export const AGENT_SIGNALS_GROUP = 'rogo-agent-signals';
// The work signal watch (_plans/work-tracking-agent-interface.md, 4.2): every work-item write, a
// third group on the work signals' stream beside the Dashboard's and the Dispatcher's; and a work
// item's change request ending or moving, on the CR stream. Created at `$`: a cause from before
// they existed is the sweep's.
export const WORK_SIGNAL_WATCH_GROUP = 'rogo-work-signal-watch';
export const WORK_SIGNAL_EVENTS_GROUP = 'rogo-work-signal-events';
// The base conversation (_plans/mvp-rework/02-base-conversation.md, A5): an intake's work signal told
// to its conversation's room as `conversation.changed`. Created at `$`: a room hears what happens
// while it is open; a page catches up on its own reads.
export const CONVERSATIONS_GROUP = 'rogo-conversations';
// A person's step-ins (_plans/mvp-rework/04-join-any-session.md): a change request's move ends a
// stopped step-in it left behind. Created at `$`.
export const STEP_IN_ENDS_GROUP = 'rogo-step-in-ends';
// The ticket boards' status mirror (_plans/monday-ticket-triage.md, 4.3): a decided proposal and a
// change request's move on the CR stream, every work-item write on the work signals' stream.
// Created at `$`: what happened before they existed is the triage pass's reconciliation.
export const CR_INTAKE_WORK_ITEMS_GROUP = 'rogo-cr-intake-work-items';
export const TICKET_STATUS_EVENTS_GROUP = 'rogo-ticket-status-events';
export const TICKET_STATUS_GROUP = 'rogo-ticket-status';
export const PRODUCT_WORK_POLICY_EVENTS_GROUP = 'rogo-product-work-policy-events';
export const PRODUCT_WORK_POLICY_GROUP = 'rogo-product-work-policy';

// `$`: a group sees what is published after it exists; `0`: the stream from its start.
const GROUPS: readonly (readonly [stream: string, group: string, startId?: '$' | '0'])[] = [
  [EVENTS_STREAM, SOCKETIO_GROUP],
  [EVENTS_STREAM, NOTIFICATION_GROUP],
  [EVENTS_STREAM, IN_FLIGHT_EVENTS_GROUP],
  [WORK_SIGNALS_STREAM, IN_FLIGHT_GROUP],
  [EVENTS_STREAM, DISPATCH_EVENTS_GROUP],
  [WORK_SIGNALS_STREAM, DISPATCH_GROUP],
  [EVENTS_STREAM, RUN_RECORDER_GROUP, '0'],
  [EVENTS_STREAM, RUN_RETROSPECTIVES_GROUP],
  [EVENTS_STREAM, RUN_AUDIT_GROUP],
  [EVENTS_STREAM, BOT_HOOKS_GROUP],
  [EVENTS_STREAM, DECISIONS_GROUP],
  [EVENTS_STREAM, AGENT_SIGNALS_GROUP],
  [WORK_SIGNALS_STREAM, WORK_SIGNAL_WATCH_GROUP],
  [EVENTS_STREAM, WORK_SIGNAL_EVENTS_GROUP],
  [WORK_SIGNALS_STREAM, CONVERSATIONS_GROUP],
  [EVENTS_STREAM, STEP_IN_ENDS_GROUP],
  [EVENTS_STREAM, TICKET_STATUS_EVENTS_GROUP],
  [WORK_SIGNALS_STREAM, TICKET_STATUS_GROUP],
  [EVENTS_STREAM, PRODUCT_WORK_POLICY_EVENTS_GROUP],
  [WORK_SIGNALS_STREAM, PRODUCT_WORK_POLICY_GROUP],
  [WORK_SIGNALS_STREAM, CR_INTAKE_WORK_ITEMS_GROUP],
];

export async function setupConsumerGroups(redis: Redis): Promise<void> {
  for (const [stream, group, startId] of GROUPS) {
    await setupConsumerGroup(redis, stream, group, startId);
  }
}

// One group on one stream, the stream made with it.
export async function setupConsumerGroup(
  redis: Redis,
  stream: string,
  group: string,
  startId: '$' | '0' = '$',
): Promise<void> {
  const log = getLogger();
  try {
    await redis.xgroup('CREATE', stream, group, startId, 'MKSTREAM');
    log.info({ group, stream }, 'consumer-group.created');
  } catch (error) {
    const msg = errorMessage(error);
    if (msg.includes('BUSYGROUP')) {
      log.debug({ group }, 'consumer-group.exists');
      return;
    }
    throw error;
  }
}
