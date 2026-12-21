export const TICKET_TRIAGE_LEASE_TTL_MS = 60 * 60_000;
export const ticketTriageLeaseKey = (connectionId: string): string =>
  `product.ticket_triage:${connectionId}`;
