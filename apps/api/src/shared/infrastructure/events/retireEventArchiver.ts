// Import the old transport-first archiver's outstanding history before retiring its group.
// This runs under the general delivery lane's readiness barrier. No imported event carries a
// delivery envelope: the original Redis message was already published and must not be replayed.
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import { EventLogOrphanError } from '../../core/domain/errors.js';
import {
  presentId,
  resolveEntityId,
  resolveEntityType,
} from '../../core/domain/workflow-event-log.js';
import { type IEventLog, streamForEvent } from '../../core/ports/EventLog.port.js';
import { parseWorkflowEvent } from './parseWorkflowEvent.js';
import { EVENTS_STREAM } from './setupConsumerGroups.js';

const OLD_GROUP = 'rogo-archiver';
const IMPORT_CONSUMER = 'durable-history-migration';
const BATCH = 100;
type Message = [id: string, fields: string[]];
type StreamRead = [stream: string, messages: Message[]][] | null;

// Testing pending state and claiming one unread entry happen atomically with destruction.
// An old consumer racing a claim makes XPENDING nonzero; a new unread message is claimed for
// this importer and handled on its next loop. No pending or unread message is discarded.
const RETIRE_IF_DRAINED = `
local pending = redis.call('XPENDING', KEYS[1], ARGV[1])
if pending[1] > 0 then return 0 end
local unread = redis.call('XREADGROUP', 'GROUP', ARGV[1], ARGV[2], 'COUNT', 1, 'STREAMS', KEYS[1], '>')
if unread then return 0 end
return redis.call('XGROUP', 'DESTROY', KEYS[1], ARGV[1])
`;

function validate(fields: string[], id: string): void {
  if (fields.length % 2 !== 0)
    throw new Error(`Malformed legacy archiver message ${id}: odd field count`);
  const values = new Map<string, string>();
  for (let index = 0; index < fields.length; index += 2) {
    // eslint-disable-next-line security/detect-object-injection -- bounded numeric index into Redis field pairs
    const name = fields[index];
    const value = fields[index + 1];
    if (name === undefined || value === undefined || values.has(name)) {
      throw new Error(`Malformed legacy archiver message ${id}: duplicate or missing field`);
    }
    values.set(name, value);
  }
  for (const required of ['type', 'correlationId', 'changeRequestId', 'occurredAt', 'data']) {
    if (!values.has(required))
      throw new Error(`Malformed legacy archiver message ${id}: missing ${required}`);
  }
  if (!values.get('type') || !Number.isFinite(Date.parse(values.get('occurredAt') ?? ''))) {
    throw new Error(`Malformed legacy archiver message ${id}: invalid type or timestamp`);
  }
  let data: unknown;
  try {
    data = JSON.parse(values.get('data') ?? '');
  } catch {
    throw new Error(`Malformed legacy archiver message ${id}: invalid data`);
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`Malformed legacy archiver message ${id}: data is not an object`);
  }
}

export class EventArchiverRetirementPending extends Error {
  constructor() {
    super('Legacy event archiver retirement is pending; retry the bounded import pass');
  }
}

interface ImportBudget {
  processed: number;
  imported: number;
  maxEvents: number;
  deadline: number;
}

function importBudget(options: { maxEvents?: number; maxDurationMs?: number }): ImportBudget {
  const maxEvents = options.maxEvents ?? 1000;
  const maxDurationMs = options.maxDurationMs ?? 20_000;
  if (
    !Number.isSafeInteger(maxEvents) ||
    maxEvents < 1 ||
    !Number.isFinite(maxDurationMs) ||
    maxDurationMs <= 0
  ) {
    throw new Error('Event archiver retirement requires a positive event/time budget');
  }
  return { processed: 0, imported: 0, maxEvents, deadline: Date.now() + maxDurationMs };
}

function exhausted(budget: ImportBudget): boolean {
  return budget.processed >= budget.maxEvents || Date.now() >= budget.deadline;
}

function retainer(
  redis: Redis,
  log: IEventLog,
  logger: Pick<Logger, 'warn'>,
  budget: ImportBudget,
): (message: Message) => Promise<void> {
  return async ([id, fields]) => {
    if (exhausted(budget)) throw new EventArchiverRetirementPending();
    validate(fields, id);
    const event = parseWorkflowEvent(fields);
    if (event.type !== 'cr.changed') {
      const entityType = resolveEntityType(event.type);
      const entityId = resolveEntityId(event);
      const changeRequestId = presentId(event.changeRequestId);
      try {
        await log.append(streamForEvent({ changeRequestId, entityType, entityId }), {
          eventId: event.eventId ?? `redis:${id}`,
          eventType: event.type,
          changeRequestId,
          correlationId: event.correlationId,
          occurredAt: new Date(event.occurredAt),
          entityType,
          entityId,
          eventData: event.data,
        });
        budget.imported += 1;
      } catch (error) {
        if (!(error instanceof EventLogOrphanError)) throw error;
        logger.warn(
          { streamId: id, changeRequestId, eventType: event.type },
          'events.archiver.orphan_cr.skipped',
        );
      }
    }
    // A commit, or an explicit history exclusion, precedes the acknowledgement.
    await redis.xack(EVENTS_STREAM, OLD_GROUP, id);
    budget.processed += 1;
  };
}

async function retainPending(
  redis: Redis,
  retain: (message: Message) => Promise<void>,
  count: number,
): Promise<void> {
  const pending = (await redis.xpending(EVENTS_STREAM, OLD_GROUP, '-', '+', count)) as [
    string,
    string,
    number,
    number,
  ][];
  for (const [id] of pending) {
    const messages = (await redis.xrange(EVENTS_STREAM, id, id)) as Message[];
    const message = messages[0];
    if (message === undefined)
      throw new Error(`Legacy archiver pending message ${id} was trimmed; refusing retirement`);
    await retain(message);
  }
}

async function retainUnread(
  redis: Redis,
  retain: (message: Message) => Promise<void>,
  count: number,
): Promise<void> {
  const unread = (await redis.xreadgroup(
    'GROUP',
    OLD_GROUP,
    IMPORT_CONSUMER,
    'COUNT',
    count,
    'STREAMS',
    EVENTS_STREAM,
    '>',
  )) as StreamRead;
  for (const [, messages] of unread ?? []) for (const message of messages) await retain(message);
}

export async function retireEventArchiver(
  redis: Redis,
  log: IEventLog,
  logger: Pick<Logger, 'warn' | 'info'>,
  options: { maxEvents?: number; maxDurationMs?: number } = {},
): Promise<void> {
  const budget = importBudget(options);
  const retain = retainer(redis, log, logger, budget);
  const capacity = (): number => Math.min(BATCH, budget.maxEvents - budget.processed);
  try {
    for (;;) {
      if (!exhausted(budget)) await retainPending(redis, retain, capacity());
      if (!exhausted(budget)) await retainUnread(redis, retain, capacity());
      const retired = await redis.eval(
        RETIRE_IF_DRAINED,
        1,
        EVENTS_STREAM,
        OLD_GROUP,
        IMPORT_CONSUMER,
      );
      if (retired === 1) {
        logger.info({ imported: budget.imported }, 'events.archiver.retired');
        return;
      }
      if (exhausted(budget)) throw new EventArchiverRetirementPending();
    }
  } catch (error) {
    // A sibling process may have completed the same idempotent handoff while this one waited.
    if (error instanceof Error && error.message.includes('NOGROUP')) return;
    throw error;
  }
}
