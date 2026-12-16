// "Something the Dashboard shows changed", over a Redis stream of its own
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b). Wired in the
// api and the worker, so an intake a headless run moves in the worker reaches
// the api like one moved in the api.
//
// `rogo:events` is change request shaped (`WorkflowEvent.changeRequestId` is
// required), so a signal about an intake or a work item goes to
// `rogo:work-signals`, capped at ~10k entries. The api reads it with the
// consumer group `in-flight` (created with the others,
// `setupConsumerGroups.ts`) and forwards each signal to the customer's room.
//
// Never throws: a failed append is logged, and the write it follows stands.
// A lost signal costs a delay: the page re-reads every minute.

import { type InFlightSubject, inFlightSubjectSchema } from '@rogo/api-schemas';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';

import type { WorkSignal } from '../../core/ports/WorkSignal.port.js';

export const WORK_SIGNALS_STREAM = 'rogo:work-signals';

const MAX_LEN = '10000';

export interface WorkSignalMessage {
  customerId: string;
  subject: InFlightSubject;
  created: boolean;
}

export class RedisWorkSignal implements WorkSignal {
  constructor(
    private readonly client: Redis,
    private readonly log: Pick<Logger, 'warn'>,
    // Its own stream in a test, so it never meets the api's group.
    private readonly stream: string = WORK_SIGNALS_STREAM,
  ) {}

  async changed(customerId: string, subject: InFlightSubject, created = false): Promise<void> {
    try {
      await this.client.xadd(
        this.stream,
        'MAXLEN',
        '~',
        MAX_LEN,
        '*',
        'customerId',
        customerId,
        'type',
        subject.type,
        'id',
        subject.id,
        ...(created ? ['created', '1'] : []),
      );
    } catch (error) {
      this.log.warn({ customerId, subject, err: error }, 'work_signal.append_failed');
    }
  }
}

// A stream entry's fields (`[name, value, …]`) back as the signal; null for
// an entry that is not one, which a reader acks and skips.
export function parseWorkSignal(fields: readonly string[]): WorkSignalMessage | null {
  const values = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    // eslint-disable-next-line security/detect-object-injection -- `i` is a numeric loop counter, not user input
    const name = fields[i];
    const value = fields[i + 1];
    if (name !== undefined && value !== undefined) values.set(name, value);
  }
  const customerId = values.get('customerId');
  const subject = inFlightSubjectSchema.safeParse({
    type: values.get('type'),
    id: values.get('id'),
  });
  if (customerId === undefined || customerId === '' || !subject.success) return null;
  return { customerId, subject: subject.data, created: values.get('created') === '1' };
}
