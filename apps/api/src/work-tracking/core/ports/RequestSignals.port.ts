import type { InFlightSubject } from '@rogo/api-schemas';

export interface RequestSignals {
  subject(customerId: string, subject: InFlightSubject, created: boolean): Promise<void>;
  changes(changeRequestIds: readonly string[]): Promise<void>;
}

let implementation: RequestSignals | undefined;

export function registerRequestSignals(port: RequestSignals): void {
  implementation = port;
}

export function getRequestSignals(): RequestSignals {
  if (!implementation) throw new Error('RequestSignals not wired');
  return implementation;
}

export function resetRequestSignals(): void {
  implementation = undefined;
}
