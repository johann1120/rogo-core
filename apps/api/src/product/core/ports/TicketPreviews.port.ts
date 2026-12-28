import type { TicketTriageVerdict } from '@rogo/api-schemas';
import type { TriageDocument } from '../tickets/triage-record.js';

export interface StoredTicketPreview {
  readonly id: string;
  readonly connectionId: string;
  readonly ticketId: string;
  readonly createdAt: Date;
  readonly digest: string;
  readonly verdict: TicketTriageVerdict | null;
  readonly document: TriageDocument;
  readonly resumed: boolean;
  readonly sources?: { repositoryId: string; revision: string; paths: string[] }[];
}
export interface TicketPreviews {
  save(preview: StoredTicketPreview): Promise<void>;
  get(connectionId: string, id: string): Promise<StoredTicketPreview | null>;
}
export const TICKET_PREVIEW_TTL_MS = 15 * 60 * 1000;
