import type { TicketTriageFailure, TicketTriageFailures } from '../TicketTriageFailures.port.js';

const keyOf = (connectionId: string, ticketId: string) => `${connectionId}:${ticketId}`;
const byFirstFailure = (a: TicketTriageFailure, b: TicketTriageFailure) =>
  a.firstFailedAt.getTime() - b.firstFailedAt.getTime();

export class FakeTicketTriageFailures implements TicketTriageFailures {
  private readonly rows = new Map<string, TicketTriageFailure>();

  list(connectionId: string) {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.connectionId === connectionId)
        .toSorted(byFirstFailure)
        .map((row) => structuredClone(row)),
    );
  }

  givenUp() {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.givenUpAt !== null)
        .toSorted(byFirstFailure)
        .map((row) => structuredClone(row)),
    );
  }

  save(failure: TicketTriageFailure) {
    this.rows.set(keyOf(failure.connectionId, failure.ticketId), structuredClone(failure));
    return Promise.resolve();
  }

  clear(connectionId: string, ticketId: string) {
    this.rows.delete(keyOf(connectionId, ticketId));
    return Promise.resolve();
  }
}
