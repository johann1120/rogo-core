// The Dashboard's signal in memory: every signal kept in order, for a test to
// read. `failWith` makes the next signals throw, as a WorkSignal must not,
// so a test proves a caller's write stands anyway.

import type { InFlightSubject } from '@rogo/api-schemas';

import type { WorkSignal } from '../../../../dispatch/core/ports/WorkSignal.port.js';

interface Signal {
  customerId: string;
  subject: InFlightSubject;
  created?: true;
}

export class FakeWorkSignal implements WorkSignal {
  readonly signals: Signal[] = [];
  private failure: Error | null = null;
  listener: ((signal: Signal) => Promise<void>) | null = null;

  failWith(error: Error | null): void {
    this.failure = error;
  }

  // The signals about one subject.
  of(type: InFlightSubject['type'], id: string): Signal[] {
    return this.signals.filter((s) => s.subject.type === type && s.subject.id === id);
  }

  changed(customerId: string, subject: InFlightSubject, created = false): Promise<void> {
    if (this.failure !== null) return Promise.reject(this.failure);
    const signal: Signal = { customerId, subject: { ...subject }, ...(created && { created }) };
    this.signals.push(signal);
    return this.listener?.(signal) ?? Promise.resolve();
  }
}
