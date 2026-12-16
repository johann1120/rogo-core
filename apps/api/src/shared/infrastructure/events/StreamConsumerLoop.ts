// XREADGROUP loop, transport-only. Knows how to read + dispatch + ack;
// knows nothing about what the consumer does with the event. One instance
// per consumer group. Sequential per-loop processing preserves stream
// order within a group; concurrency across groups (P6-D2).

import { setTimeout as sleep } from 'node:timers/promises';

import type { Redis } from 'ioredis';

import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';

export interface StreamConsumerOpts {
  blockMs: number;
  count: number;
}

// What one stream's entries are, and who handles them. `parse` turns an
// entry's field pairs back into its message; null is an entry that is not
// one, acked and skipped. `rogo:events` carries WorkflowEvents
// (`parseWorkflowEvent`); `rogo:work-signals` the Dashboard's signals.
// `identify` says which event a parsed message is, so its handler runs inside
// the event's correlation and a failure names it; a stream whose messages
// belong to no change request (the work signals) leaves it out.
export interface StreamReader<T> {
  parse(fields: string[]): T | null;
  identify?(message: T): StreamMessageIdentity;
  consumer: { consume(message: T): Promise<void> };
}

export interface StreamMessageIdentity {
  correlationId?: string;
  eventId?: string;
  type?: string;
  changeRequestId?: string;
}

// ioredis types XREADGROUP loosely; this matches the runtime shape.
type StreamReply = [stream: string, messages: [id: string, fields: string[]][]][] | null;

export class StreamConsumerLoop<T> {
  private running = false;
  private inflight: Promise<void> = Promise.resolve();

  constructor(
    private readonly redis: Redis,
    private readonly streamKey: string,
    private readonly group: string,
    private readonly consumerName: string,
    private readonly reader: StreamReader<T>,
    private readonly opts: StreamConsumerOpts,
  ) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.inflight;
  }

  private async loop(): Promise<void> {
    const log = getLogger();
    // A Redis outage fails every read, every 500 ms: the first failure is logged and the
    // recovery, with the count — never each retry (run-logging 15.2, "Repeats").
    let failedReads = 0;
    let failingSince = 0;
    while (this.running) {
      let reply: StreamReply = null;
      try {
        reply = (await this.redis.xreadgroup(
          'GROUP',
          this.group,
          this.consumerName,
          'COUNT',
          String(this.opts.count),
          'BLOCK',
          String(this.opts.blockMs),
          'STREAMS',
          this.streamKey,
          '>',
        )) as StreamReply;
      } catch (error) {
        failedReads += 1;
        if (failedReads === 1) {
          failingSince = Date.now();
          log.warn({ group: this.group, err: error }, 'consumer.read.failed');
        }
        await sleep(500);
        continue;
      }
      if (failedReads > 0) {
        log.info(
          { group: this.group, failedReads, failingMs: Date.now() - failingSince },
          'consumer.read.recovered',
        );
        failedReads = 0;
      }
      if (!reply) continue;

      for (const entry of reply) {
        const messages = entry[1];
        for (const msg of messages) {
          const messageId = msg[0];
          const fields = msg[1];
          this.inflight = this.process(messageId, fields);
          await this.inflight;
        }
      }
    }
  }

  // One entry: parse, run the handler inside the event's correlation, ack. A
  // message whose parse or handler throws is not acked: it stays pending in the
  // group's PEL (no reclaim yet — P6-D18), and the line says so.
  private async process(messageId: string, fields: string[]): Promise<void> {
    let message: T | null;
    try {
      message = this.reader.parse(fields);
    } catch (error) {
      getLogger().error(
        { messageId, group: this.group, stream: this.streamKey, pending: true, err: error },
        'consumer.parse.failed',
      );
      return;
    }
    const identity = message === null ? {} : (this.reader.identify?.(message) ?? {});
    const handle = async (): Promise<void> => {
      const started = Date.now();
      try {
        if (message !== null) await this.reader.consumer.consume(message);
        await this.redis.xack(this.streamKey, this.group, messageId);
        // Each consume at debug, inside the event's frame (run-logging 15.2).
        getLogger().debug(
          {
            ...definedFields(identity),
            messageId,
            group: this.group,
            stream: this.streamKey,
            ms: Date.now() - started,
            ...(message === null && { skipped: true }),
          },
          'consumer.processed',
        );
      } catch (error) {
        // Resolved here, inside the frame, so the line carries the event's correlationId.
        getLogger().error(
          {
            ...definedFields(identity),
            messageId,
            group: this.group,
            stream: this.streamKey,
            pending: true,
            err: error,
          },
          'consumer.process.failed',
        );
      }
    };
    // The event's frame (run-logging 0.3): its correlation and its change request on every line.
    await (identity.correlationId === undefined && identity.changeRequestId === undefined
      ? handle()
      : withRunContext(
          {
            ...(identity.correlationId !== undefined && { correlationId: identity.correlationId }),
            ...(identity.changeRequestId !== undefined && {
              changeRequestId: identity.changeRequestId,
            }),
          },
          handle,
        ));
  }
}

// The identity's fields that are set — the correlationId comes from the frame.
function definedFields(
  identity: StreamMessageIdentity,
): Omit<StreamMessageIdentity, 'correlationId'> {
  const { type, eventId, changeRequestId } = identity;
  return {
    ...(type !== undefined && { type }),
    ...(eventId !== undefined && { eventId }),
    ...(changeRequestId !== undefined && { changeRequestId }),
  };
}
