import {
  documentOf,
  doneCandidatesOf,
  hasOpenRound,
  type TicketTriageRecord,
  type TriageDocument,
} from '../../tickets/triage-record.js';
import type { TicketTriageStore } from '../TicketTriageStore.port.js';

export class FakeTicketTriageStore implements TicketTriageStore {
  private readonly rows = new Map<string, TicketTriageRecord>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  private all(): TicketTriageRecord[] {
    return [...this.rows.values()]
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((row) => structuredClone(row));
  }

  get(connectionId: string, ticketId: string): Promise<TicketTriageRecord | null> {
    const row = this.rows.get(`${connectionId}:${ticketId}`);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  doneCandidates(connectionId: string) {
    return Promise.resolve(
      doneCandidatesOf(this.all().filter((row) => row.connectionId === connectionId)),
    );
  }
  unfinished(connectionId: string): Promise<TicketTriageRecord[]> {
    return Promise.resolve(
      this.all().filter((row) => row.connectionId === connectionId && row.state === 'planned'),
    );
  }

  awaitingReply(connectionId: string): Promise<TicketTriageRecord[]> {
    return Promise.resolve(
      this.all().filter((row) => row.connectionId === connectionId && hasOpenRound(row)),
    );
  }

  change(
    connectionId: string,
    ticketId: string,
    mutate: (current: TicketTriageRecord | null) => TriageDocument | null,
  ): Promise<TicketTriageRecord | null> {
    const key = `${connectionId}:${ticketId}`;
    const current = this.rows.get(key) ?? null;
    const next = mutate(current === null ? null : structuredClone(current));
    if (next === null) return Promise.resolve(current === null ? null : structuredClone(current));
    const at = this.now();
    const row: TicketTriageRecord = {
      ...structuredClone(documentOf(next)),
      connectionId,
      ticketId,
      createdAt: current?.createdAt ?? at,
      updatedAt: at,
    };
    this.rows.set(key, row);
    return Promise.resolve(structuredClone(row));
  }
}
