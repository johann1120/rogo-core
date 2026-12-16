import { errorMessage } from '@rogo/api-schemas/primitives';
import type { Logger } from 'pino';

import { getLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import { decodeEventEnvelope } from '../../core/domain/workflow-event-log.js';
import type { IEventDeliveryOutbox, IEventTransport } from '../../core/ports/EventDelivery.port.js';

// One advisory-locked lane drains generic deliveries. It never calls the durable publisher:
// its transport is Redis directly, so relaying cannot append another outbox row recursively.
export class EventDeliveryRelay {
  private running: Promise<number> | undefined;
  private stopping = false;
  // Failed passes in a row (the contract's "Repeats"): the relay ticks every second, so an outage
  // logs its first failure and then its recovery with the count, never one line per tick.
  private failedPasses = 0;

  constructor(
    private readonly outbox: IEventDeliveryOutbox,
    private readonly transport: IEventTransport,
    private readonly logger?: Pick<Logger, 'warn'> & Partial<Pick<Logger, 'info'>>,
  ) {}

  run(): Promise<number> {
    if (this.stopping) return Promise.resolve(0);
    if (this.running !== undefined) return this.running;
    this.running = this.relay().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    await this.running;
  }

  private async relay(): Promise<number> {
    try {
      return (
        (await this.outbox.exclusivelyEvents(async () => {
          await this.transport.prepare?.();
          let published = 0;
          let failed = false;
          for (const row of await this.outbox.pendingEvents(100)) {
            try {
              await this.transport.publishEnvelope(row.envelope, row.id);
              await this.outbox.markEventPublished(row.id, new Date());
              published += 1;
            } catch (error) {
              const reason = errorMessage(error);
              this.noteFailedPass(() =>
                this.logger?.warn(
                  {
                    err: error,
                    deliveryId: row.id,
                    attempt: row.attempts + 1,
                    ...envelopeIdentity(row.envelope),
                  },
                  'events.delivery.failed',
                ),
              );
              await this.outbox.markEventFailed(row.id, reason.slice(0, 2000));
              failed = true;
              // Never publish a later event before this one on an outage.
              break;
            }
          }
          if (!failed) this.noteCleanPass();
          return published;
        })) ?? 0
      );
    } catch (error) {
      this.noteFailedPass(() => this.logger?.warn({ err: error }, 'events.delivery.relay_failed'));
      return 0;
    }
  }

  private noteFailedPass(logFirst: () => void): void {
    noteSweepFailure();
    this.failedPasses += 1;
    if (this.failedPasses === 1) logFirst();
  }

  private noteCleanPass(): void {
    if (this.failedPasses === 0) return;
    this.logger?.info?.({ failedPasses: this.failedPasses }, 'events.delivery.recovered');
    this.failedPasses = 0;
  }
}

// Which event a failed delivery carries — type, change request, correlation, eventId — read
// from its envelope; nothing when the envelope itself cannot be read.
function envelopeIdentity(envelope: string): Record<string, string> {
  let fields: string[];
  try {
    fields = decodeEventEnvelope(envelope);
  } catch (error) {
    // Only on a failed delivery's own line: the reason the envelope did not decode (run-logging
    // 15.2), at debug beside the failure line that names it unreadable.
    getLogger().debug(
      { err: error, bytes: envelope.length },
      'events.delivery.envelope_unreadable',
    );
    return { envelope: 'unreadable' };
  }
  const out: Record<string, string> = {};
  for (let i = 0; i < fields.length - 1; i += 2) {
    // eslint-disable-next-line security/detect-object-injection -- `i` is a numeric loop counter
    const key = fields[i];
    const value = fields[i + 1];
    if (
      (key === 'type' ||
        key === 'changeRequestId' ||
        key === 'correlationId' ||
        key === 'eventId') &&
      value !== undefined &&
      value !== ''
    ) {
      // eslint-disable-next-line security/detect-object-injection -- `key` is one of four literals
      out[key] = value;
    }
  }
  return out;
}

// Retry at boot and after outages, independently of future application publishes.
export function startEventDeliveryRelay(
  relay: Pick<EventDeliveryRelay, 'run' | 'stop'>,
  intervalMs = 1000,
): () => Promise<void> {
  const sweep = startSweep({
    name: 'event_delivery_relay',
    intervalMs,
    initial: true,
    overlap: 'skip',
    shutdown: 'drain',
    work: () => relay.run(),
  });
  return async () => {
    sweep.stop();
    await relay.stop();
    await sweep.drain();
  };
}
