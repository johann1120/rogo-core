import type {
  DoneCandidate,
  TicketTriageRecord,
  TriageDocument,
} from '../tickets/triage-record.js';

export interface TicketTriageStore {
  get(connectionId: string, ticketId: string): Promise<TicketTriageRecord | null>;
  doneCandidates(connectionId: string): Promise<(DoneCandidate & { ticketId: string })[]>;
  unfinished(connectionId: string): Promise<TicketTriageRecord[]>;
  awaitingReply(connectionId: string): Promise<TicketTriageRecord[]>;
  change(
    connectionId: string,
    ticketId: string,
    mutate: (current: TicketTriageRecord | null) => TriageDocument | null,
  ): Promise<TicketTriageRecord | null>;
}

let implementation: TicketTriageStore | undefined;
export function registerTicketTriageStore(port: TicketTriageStore): void {
  implementation = port;
}
export function getTicketTriageStore(): TicketTriageStore {
  if (!implementation) throw new Error('TicketTriageStore not wired');
  return implementation;
}
export function resetTicketTriageStore(): void {
  implementation = undefined;
}
