// Composes the loop + the Phase 6 consumers and the Dashboard's two (stage 3,
// 6c), exposes a single lifecycle handle so index.ts can drive start/stop in
// the shutdown chain.
//
// Each consumer gets its OWN ioredis instance so the long-poll XREADGROUP
// can't block the publisher's XADD on the shared connection. ioredis
// serialises commands over one TCP connection — a 5s blocking read on the
// shared client would queue every publish behind it, slowing the workflow
// loop to a crawl.

import type { InFlightSubject } from '@rogo/api-schemas';
import { Redis } from 'ioredis';

import { getChangeRequestService } from '../../../change-requests/core/ports/ChangeRequestService.port.js';
import { DispatchWakeConsumer } from '../../../dispatch/infrastructure/events/DispatchWakeConsumer.js';
import {
  parseWorkSignal,
  WORK_SIGNALS_STREAM,
  type WorkSignalMessage,
} from '../../../dispatch/infrastructure/events/RedisWorkSignal.js';
import { env } from '../../../env.js';
import { getLogger } from '../../../logger.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { NotificationProjectorConsumer } from '../../../platform/infrastructure/events/frozen/NotificationProjectorConsumer.js';
import { getRealtimeBroadcaster } from '../../core/ports/RealtimeBroadcaster.port.js';
import type { IEventConsumer } from './IEventConsumer.js';
import { identifyWorkflowEvent, parseWorkflowEvent } from './parseWorkflowEvent.js';
import { InFlightFanoutConsumer } from './realtime/InFlightFanoutConsumer.js';
import { SocketIOFanoutConsumer } from './realtime/SocketIOFanoutConsumer.js';
import { attachRedisLogging } from './redis/attachRedisLogging.js';
import { StreamConsumerLoop } from './StreamConsumerLoop.js';
import {
  AGENT_SIGNALS_GROUP,
  BOT_HOOKS_GROUP,
  CONVERSATIONS_GROUP,
  CR_INTAKE_WORK_ITEMS_GROUP,
  DECISIONS_GROUP,
  DISPATCH_EVENTS_GROUP,
  DISPATCH_GROUP,
  EVENTS_STREAM,
  IN_FLIGHT_EVENTS_GROUP,
  IN_FLIGHT_GROUP,
  NOTIFICATION_GROUP,
  PRODUCT_WORK_POLICY_EVENTS_GROUP,
  PRODUCT_WORK_POLICY_GROUP,
  RUN_AUDIT_GROUP,
  RUN_RECORDER_GROUP,
  RUN_RETROSPECTIVES_GROUP,
  SOCKETIO_GROUP,
  STEP_IN_ENDS_GROUP,
  setupConsumerGroups,
  TICKET_STATUS_EVENTS_GROUP,
  TICKET_STATUS_GROUP,
  WORK_SIGNAL_EVENTS_GROUP,
  WORK_SIGNAL_WATCH_GROUP,
} from './setupConsumerGroups.js';

export interface ConsumerLifecycle {
  stopAll(): Promise<void>;
}

export interface StartConsumersArgs {
  /** Shared Redis client used by the publisher; also used here to set up
   *  consumer groups (one-time CREATE), but the loops get dedicated clients. */
  redis: Redis;
  consumerHostname: string;
  blockMs?: number;
  count?: number;
  // Something a customer's Dashboard shows changed (stage 3, 6c): the api
  // drops that customer's cached view before the room is told.
  onInFlightChanged?: (customerId: string) => void;
  onInFlightSubject?: (customerId: string, subject: InFlightSubject, created: boolean) => void;
  // A customer's work changed (stage 4, 7c): the Dispatcher evaluates it. Without it, no
  // Dispatcher consumer runs.
  onDispatchWork?: (customerId: string) => void;
  // The Run Recorder's consumer (_plans/cr-retro/run-analysis-service.md, 4.5). Without it, no
  // recorder consumer runs; the sweeper still records everything, later.
  runRecorder?: IEventConsumer;
  // The run retrospectives' consumer (_plans/cr-retro/run-retrospective-service.md, 4.5). Without
  // it, none runs; the reconciler's backstop still queues them, later.
  runRetrospectives?: IEventConsumer;
  // The run audit's consumer (_plans/cr-retro/run-audit-service.md, 3.4). Without it, no audit
  // consumer runs; the sweeper still audits every sealed record, later.
  runAudit?: IEventConsumer;
  // The bot hooks' consumer (_plans/cr-retro/improvement-bot.md, 2.3). Without it, no event becomes
  // a delivery; a person's redelivery still sends them, later.
  botHooks?: IEventConsumer;
  // Decisions' consumer (_plans/jev/jev-pilots-implementation.md 4.2): a park triaged, a resumed
  // park's outcome labelled. Without it, no park is triaged as it happens; the boot backstop still
  // triages the parks it finds.
  decisions?: IEventConsumer;
  // A person's step-ins' ends (_plans/mvp-rework/04-join-any-session.md): a change request's move
  // supersedes a stopped step-in. Without it, none ends that way; carry on still ends its own.
  stepInEnds?: IEventConsumer;
  // Agent signals' consumer (_plans/change-request-agent-interface.md, 5.1): a change request's
  // cause or ending becomes a `cr.signal.*`. Without it, none is written as it happens; the sweep
  // still writes them, later.
  agentSignals?: IEventConsumer;
  // The work signal watch (_plans/work-tracking-agent-interface.md, 4.2): `consume` reads a work
  // item's change request ending or moving off `rogo:events`, `signal` every work-item write off
  // `rogo:work-signals`. Without it, neither group is read; the sweep still writes the signals,
  // later.
  workSignalWatch?: IEventConsumer & { signal(message: WorkSignalMessage): Promise<void> };
  // The base conversation's room for a record changed outside a session
  // (_plans/mvp-rework/02-base-conversation.md, A5): an intake's work signal becomes a transient
  // `conversation.changed`. Without it, none is told; a page reads its record when it reconnects.
  conversationSignals?: { signal(message: WorkSignalMessage): Promise<void> };
  intakeWorkItems?: { signal(message: WorkSignalMessage): Promise<void> };
  // The ticket boards' status mirror (_plans/monday-ticket-triage.md, 4.3): `consume` reads a
  // decided proposal and a change request's move off `rogo:events`, `signal` every work-item write
  // off `rogo:work-signals`. Without it, neither group is read; the triage pass still reconciles
  // every linked Development item, later.
  ticketStatus?: IEventConsumer & { signal(message: WorkSignalMessage): Promise<void> };
  workPolicy?: IEventConsumer & { signal(message: WorkSignalMessage): Promise<void> };
}

interface ConsumerLoops {
  start(): void;
  stop(): Promise<void>;
  disconnect(): void;
}

const NO_LOOPS: ConsumerLoops = {
  start: () => {
    /* no-op */
  },
  stop: () => Promise.resolve(),
  disconnect: () => {
    /* no-op */
  },
};

function intakeWorkItemLoops(
  intakeWorkItems: StartConsumersArgs['intakeWorkItems'],
  consumerHostname: string,
  options: { blockMs: number; count: number },
): ConsumerLoops {
  if (intakeWorkItems === undefined) return NO_LOOPS;
  const client = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'cr_intake_work_items',
  );
  const loop = new StreamConsumerLoop(
    client,
    WORK_SIGNALS_STREAM,
    CR_INTAKE_WORK_ITEMS_GROUP,
    `${consumerHostname}-cr-intake-work-items`,
    {
      parse: parseWorkSignal,
      consumer: { consume: (message) => intakeWorkItems.signal(message) },
    },
    options,
  );
  return {
    start: () => {
      loop.start();
    },
    stop: () => loop.stop(),
    disconnect: () => {
      client.disconnect();
    },
  };
}

interface PairedGroups {
  readonly name: string;
  readonly eventsGroup: string;
  readonly signalsGroup: string;
}

// A consumer of both streams: its two groups, each on its own client.
function pairedLoops(
  consumer: StartConsumersArgs['ticketStatus'],
  groups: PairedGroups,
  consumerHostname: string,
  options: { blockMs: number; count: number },
): ConsumerLoops {
  if (consumer === undefined) return NO_LOOPS;
  const slug = groups.name.replaceAll('_', '-');
  const eventsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    `${groups.name}_events`,
  );
  const signalsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    groups.name,
  );
  const events = new StreamConsumerLoop(
    eventsClient,
    EVENTS_STREAM,
    groups.eventsGroup,
    `${consumerHostname}-${slug}-events`,
    { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer },
    options,
  );
  const signals = new StreamConsumerLoop(
    signalsClient,
    WORK_SIGNALS_STREAM,
    groups.signalsGroup,
    `${consumerHostname}-${slug}`,
    {
      parse: parseWorkSignal,
      consumer: { consume: (message) => consumer.signal(message) },
    },
    options,
  );
  return {
    start: () => {
      events.start();
      signals.start();
    },
    stop: async () => {
      await Promise.all([events.stop(), signals.stop()]);
    },
    disconnect: () => {
      eventsClient.disconnect();
      signalsClient.disconnect();
    },
  };
}

export async function startConsumers(args: StartConsumersArgs): Promise<ConsumerLifecycle> {
  const log = getLogger();
  const blockMs = args.blockMs ?? 5000;
  const count = args.count ?? 100;

  await setupConsumerGroups(args.redis);

  const fanoutClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'fanout',
  );
  const notificationClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'notifications',
  );
  const inFlightClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'in_flight',
  );
  const signalClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'work_signals',
  );
  const dispatchEventsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'dispatch_events',
  );
  const dispatchSignalsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'dispatch_signals',
  );

  const fanout = new StreamConsumerLoop(
    fanoutClient,
    EVENTS_STREAM,
    SOCKETIO_GROUP,
    `${args.consumerHostname}-socketio`,
    {
      parse: parseWorkflowEvent,
      identify: identifyWorkflowEvent,
      consumer: new SocketIOFanoutConsumer(getRealtimeBroadcaster()),
    },
    { blockMs, count },
  );

  const notifications = new StreamConsumerLoop(
    notificationClient,
    EVENTS_STREAM,
    NOTIFICATION_GROUP,
    `${args.consumerHostname}-notifications`,
    {
      parse: parseWorkflowEvent,
      identify: identifyWorkflowEvent,
      consumer: new NotificationProjectorConsumer(),
    },
    { blockMs, count },
  );

  // The Dashboard's room: every `cr.changed` to its CR's customer, and every
  // work signal (an intake or a work item, from the api or the worker).
  const inFlightFanout = new InFlightFanoutConsumer({
    broadcaster: getRealtimeBroadcaster(),
    repositoryOf: async (changeRequestId) => {
      const cr = await getChangeRequestService().findById(changeRequestId);
      return cr?.repositoryId ?? null;
    },
    customerOf: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
    ...(args.onInFlightChanged !== undefined && { changed: args.onInFlightChanged }),
    ...(args.onInFlightSubject !== undefined && { subject: args.onInFlightSubject }),
  });
  const inFlight = new StreamConsumerLoop(
    inFlightClient,
    EVENTS_STREAM,
    IN_FLIGHT_EVENTS_GROUP,
    `${args.consumerHostname}-in-flight`,
    { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: inFlightFanout },
    { blockMs, count },
  );
  const signals = new StreamConsumerLoop(
    signalClient,
    WORK_SIGNALS_STREAM,
    IN_FLIGHT_GROUP,
    `${args.consumerHostname}-work-signals`,
    {
      parse: parseWorkSignal,
      consumer: {
        consume: (signal) => {
          inFlightFanout.signal(signal.customerId, signal.subject, signal.created);
          return Promise.resolve();
        },
      },
    },
    { blockMs, count },
  );

  // The Dispatcher's wake-ups (stage 4, 7c): its own groups, so a slow evaluation never holds
  // the Dashboard's.
  const { onDispatchWork } = args;
  const dispatchWake =
    onDispatchWork === undefined
      ? null
      : new DispatchWakeConsumer({
          repositoryOf: async (changeRequestId) => {
            const cr = await getChangeRequestService().findById(changeRequestId);
            return cr?.repositoryId ?? null;
          },
          customerOf: (repositoryId) => getOrgDirectory().customerOfRepository(repositoryId),
          wake: onDispatchWork,
        });
  const dispatchEvents =
    dispatchWake === null
      ? null
      : new StreamConsumerLoop(
          dispatchEventsClient,
          EVENTS_STREAM,
          DISPATCH_EVENTS_GROUP,
          `${args.consumerHostname}-dispatch`,
          { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: dispatchWake },
          { blockMs, count },
        );
  const dispatchSignals =
    dispatchWake === null
      ? null
      : new StreamConsumerLoop(
          dispatchSignalsClient,
          WORK_SIGNALS_STREAM,
          DISPATCH_GROUP,
          `${args.consumerHostname}-dispatch-signals`,
          {
            parse: parseWorkSignal,
            consumer: {
              consume: (signal) => {
                dispatchWake.signal(signal.customerId, signal.subject);
                return Promise.resolve();
              },
            },
          },
          { blockMs, count },
        );

  // The Run Recorder: its own group, read from the stream's start, so a slow capture never holds
  // anyone else's.
  const runRecorderClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'run_recorder',
  );
  const runRecorder =
    args.runRecorder === undefined
      ? null
      : new StreamConsumerLoop(
          runRecorderClient,
          EVENTS_STREAM,
          RUN_RECORDER_GROUP,
          `${args.consumerHostname}-run-recorder`,
          {
            parse: parseWorkflowEvent,
            identify: identifyWorkflowEvent,
            consumer: args.runRecorder,
          },
          { blockMs, count },
        );

  const runRetrospectivesClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'run_retrospectives',
  );
  const runRetrospectives =
    args.runRetrospectives === undefined
      ? null
      : new StreamConsumerLoop(
          runRetrospectivesClient,
          EVENTS_STREAM,
          RUN_RETROSPECTIVES_GROUP,
          `${args.consumerHostname}-run-retrospectives`,
          {
            parse: parseWorkflowEvent,
            identify: identifyWorkflowEvent,
            consumer: args.runRetrospectives,
          },
          { blockMs, count },
        );

  const runAuditClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'run_audit',
  );
  const runAudit =
    args.runAudit === undefined
      ? null
      : new StreamConsumerLoop(
          runAuditClient,
          EVENTS_STREAM,
          RUN_AUDIT_GROUP,
          `${args.consumerHostname}-run-audit`,
          { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: args.runAudit },
          { blockMs, count },
        );

  const botHooksClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'bot_hooks',
  );
  const botHooks =
    args.botHooks === undefined
      ? null
      : new StreamConsumerLoop(
          botHooksClient,
          EVENTS_STREAM,
          BOT_HOOKS_GROUP,
          `${args.consumerHostname}-bot-hooks`,
          { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: args.botHooks },
          { blockMs, count },
        );

  const decisionsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'decisions',
  );
  const decisions =
    args.decisions === undefined
      ? null
      : new StreamConsumerLoop(
          decisionsClient,
          EVENTS_STREAM,
          DECISIONS_GROUP,
          `${args.consumerHostname}-decisions`,
          { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: args.decisions },
          { blockMs, count },
        );

  const stepInEndsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'step_in_ends',
  );
  const stepInEnds =
    args.stepInEnds === undefined
      ? null
      : new StreamConsumerLoop(
          stepInEndsClient,
          EVENTS_STREAM,
          STEP_IN_ENDS_GROUP,
          `${args.consumerHostname}-step-in-ends`,
          { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: args.stepInEnds },
          { blockMs, count },
        );

  const agentSignalsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'agent_signals',
  );
  const agentSignals =
    args.agentSignals === undefined
      ? null
      : new StreamConsumerLoop(
          agentSignalsClient,
          EVENTS_STREAM,
          AGENT_SIGNALS_GROUP,
          `${args.consumerHostname}-agent-signals`,
          {
            parse: parseWorkflowEvent,
            identify: identifyWorkflowEvent,
            consumer: args.agentSignals,
          },
          { blockMs, count },
        );

  // The work signal watch: its two groups, on its own clients.
  const { workSignalWatch } = args;
  const workWatchEventsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'work_signal_events',
  );
  const workWatchSignalsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'work_signal_watch',
  );
  const workWatchEvents =
    workSignalWatch === undefined
      ? null
      : new StreamConsumerLoop(
          workWatchEventsClient,
          EVENTS_STREAM,
          WORK_SIGNAL_EVENTS_GROUP,
          `${args.consumerHostname}-work-signal-events`,
          { parse: parseWorkflowEvent, identify: identifyWorkflowEvent, consumer: workSignalWatch },
          { blockMs, count },
        );
  const workWatchSignals =
    workSignalWatch === undefined
      ? null
      : new StreamConsumerLoop(
          workWatchSignalsClient,
          WORK_SIGNALS_STREAM,
          WORK_SIGNAL_WATCH_GROUP,
          `${args.consumerHostname}-work-signal-watch`,
          {
            parse: parseWorkSignal,
            consumer: { consume: (message) => workSignalWatch.signal(message) },
          },
          { blockMs, count },
        );

  // The base conversation's rooms: its own group on the work signals' stream, its own client.
  const { conversationSignals } = args;
  const conversationsClient = attachRedisLogging(
    new Redis(env.REDIS_URL, { lazyConnect: false }),
    'conversations',
  );
  const conversations =
    conversationSignals === undefined
      ? null
      : new StreamConsumerLoop(
          conversationsClient,
          WORK_SIGNALS_STREAM,
          CONVERSATIONS_GROUP,
          `${args.consumerHostname}-conversations`,
          {
            parse: parseWorkSignal,
            consumer: { consume: (message) => conversationSignals.signal(message) },
          },
          { blockMs, count },
        );

  const intakeWorkItemLoop = intakeWorkItemLoops(args.intakeWorkItems, args.consumerHostname, {
    blockMs,
    count,
  });

  const ticketStatus = pairedLoops(
    args.ticketStatus,
    {
      name: 'ticket_status',
      eventsGroup: TICKET_STATUS_EVENTS_GROUP,
      signalsGroup: TICKET_STATUS_GROUP,
    },
    args.consumerHostname,
    { blockMs, count },
  );
  const workPolicy = pairedLoops(
    args.workPolicy,
    {
      name: 'product_work_policy',
      eventsGroup: PRODUCT_WORK_POLICY_EVENTS_GROUP,
      signalsGroup: PRODUCT_WORK_POLICY_GROUP,
    },
    args.consumerHostname,
    { blockMs, count },
  );

  fanout.start();
  notifications.start();
  inFlight.start();
  signals.start();
  dispatchEvents?.start();
  dispatchSignals?.start();
  runRecorder?.start();
  runRetrospectives?.start();
  runAudit?.start();
  botHooks?.start();
  decisions?.start();
  stepInEnds?.start();
  agentSignals?.start();
  workWatchEvents?.start();
  workWatchSignals?.start();
  conversations?.start();
  intakeWorkItemLoop.start();
  ticketStatus.start();
  workPolicy.start();
  log.info({ stream: EVENTS_STREAM }, 'consumers.started');

  return {
    async stopAll() {
      log.info('consumers.stop.requested');
      await Promise.all([
        fanout.stop(),
        notifications.stop(),
        inFlight.stop(),
        signals.stop(),
        dispatchEvents?.stop(),
        dispatchSignals?.stop(),
        runRecorder?.stop(),
        runRetrospectives?.stop(),
        runAudit?.stop(),
        botHooks?.stop(),
        decisions?.stop(),
        stepInEnds?.stop(),
        agentSignals?.stop(),
        workWatchEvents?.stop(),
        workWatchSignals?.stop(),
        conversations?.stop(),
        intakeWorkItemLoop.stop(),
        ticketStatus.stop(),
        workPolicy.stop(),
      ]);
      fanoutClient.disconnect();
      notificationClient.disconnect();
      inFlightClient.disconnect();
      signalClient.disconnect();
      dispatchEventsClient.disconnect();
      dispatchSignalsClient.disconnect();
      runRecorderClient.disconnect();
      runRetrospectivesClient.disconnect();
      runAuditClient.disconnect();
      botHooksClient.disconnect();
      decisionsClient.disconnect();
      stepInEndsClient.disconnect();
      agentSignalsClient.disconnect();
      workWatchEventsClient.disconnect();
      workWatchSignalsClient.disconnect();
      conversationsClient.disconnect();
      intakeWorkItemLoop.disconnect();
      ticketStatus.disconnect();
      workPolicy.disconnect();
      log.info('consumers.stop.complete');
    },
  };
}
