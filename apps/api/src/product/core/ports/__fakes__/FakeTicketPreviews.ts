import {
  type StoredTicketPreview,
  TICKET_PREVIEW_TTL_MS,
  type TicketPreviews,
} from '../TicketPreviews.port.js';

export class FakeTicketPreviews implements TicketPreviews {
  private readonly rows = new Map<string, StoredTicketPreview>();
  save(preview: StoredTicketPreview) {
    if (this.rows.has(preview.id)) return Promise.reject(new Error('Preview already saved'));
    const cutoff = preview.createdAt.getTime() - TICKET_PREVIEW_TTL_MS;
    for (const [id, row] of this.rows) if (row.createdAt.getTime() <= cutoff) this.rows.delete(id);
    this.rows.set(preview.id, structuredClone(preview));
    return Promise.resolve();
  }
  get(connectionId: string, id: string) {
    const row = this.rows.get(id);
    return Promise.resolve(row?.connectionId === connectionId ? structuredClone(row) : null);
  }
}
