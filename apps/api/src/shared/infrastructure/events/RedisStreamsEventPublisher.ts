// Redis is transport only. Durable publishers queue the exact wire fields before this adapter
// runs; cr.changed still reaches it directly as a transient refetch signal.
import type { Redis } from 'ioredis';

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import { decodeEventEnvelope, encodeEventEnvelope } from '../../core/domain/workflow-event-log.js';
import type { IEventTransport } from '../../core/ports/EventDelivery.port.js';
import type { IEventPublisher } from '../../core/ports/EventPublisher.port.js';
import { setupConsumerGroups } from './setupConsumerGroups.js';

export const EVENTS_STREAM = 'rogo:events';
const DELIVERY_TTL_SECONDS = 30 * 24 * 60 * 60;
// XADD comes first: Redis Lua errors do not roll back commands already executed. A failed XADD
// must leave no dedup marker. The retry key is bounded transport state, never durable history.
const DELIVER_ONCE = `
local previous = redis.call('GET', KEYS[1])
if previous then return previous end
local fields = {}
for i = 3, #ARGV do fields[#fields + 1] = ARGV[i] end
local message = redis.call('XADD', ARGV[1], 'MAXLEN', '~', '100000', '*', unpack(fields))
redis.call('SET', KEYS[1], message, 'EX', ARGV[2])
return message
`;

export class RedisStreamsEventPublisher implements IEventPublisher, IEventTransport {
  private generation = 0;
  private groupsReady: { generation: number; ready: Promise<void> } | undefined;

  constructor(
    private readonly client: Redis,
    private readonly prepareGroups: () => Promise<void> = () => setupConsumerGroups(client),
  ) {
    const changed = (): void => {
      this.generation += 1;
      this.groupsReady = undefined;
    };
    this.client.on('close', changed);
    this.client.on('end', changed);
    this.client.on('ready', changed);
  }

  async prepare(): Promise<void> {
    if (this.client.status !== 'ready') throw new Error('Redis events transport is not ready');
    await this.ensureGroups();
  }

  private async ensureGroups(): Promise<number> {
    const generation = this.generation;
    let pending = this.groupsReady;
    if (pending?.generation !== generation) {
      pending = { generation, ready: this.prepareGroups() };
      this.groupsReady = pending;
    }
    try {
      await pending.ready;
    } catch (error) {
      if (this.groupsReady === pending) this.groupsReady = undefined;
      throw error;
    }
    if (this.generation !== generation || this.client.status !== 'ready') {
      throw new Error('Redis connection changed while preparing event consumers');
    }
    return generation;
  }

  async publish(event: WorkflowEvent): Promise<void> {
    // The orphan-history fallback still carries a real signal. Its original outbox may mark
    // it published after this returns, so its $ consumers must exist before the raw XADD too.
    if (event.type !== 'cr.changed') await this.prepare();
    await this.publishEnvelope(encodeEventEnvelope(event));
  }

  async publishEnvelope(envelope: string, deliveryId?: string): Promise<void> {
    const fields = decodeEventEnvelope(envelope);
    // Do not leave an offline-queued command that publishes after the relay already recorded
    // its failure. A later boot/tick retries the durable row once Redis is ready again.
    if (this.client.status !== 'ready') throw new Error('Redis events transport is not ready');
    if (deliveryId !== undefined) {
      const generation = await this.ensureGroups();
      if (generation !== this.generation) throw new Error('Redis event consumer readiness changed');
    }
    await (deliveryId === undefined
      ? this.client.xadd(EVENTS_STREAM, 'MAXLEN', '~', '100000', '*', ...fields)
      : this.client.eval(
          DELIVER_ONCE,
          1,
          `rogo:event-delivery:${deliveryId}`,
          EVENTS_STREAM,
          String(DELIVERY_TTL_SECONDS),
          ...fields,
        ));
  }
}
