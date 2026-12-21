import type {
  LinkMutation,
  ReservationLimit,
  TicketWorkLink,
  TicketWorkLinks,
} from '../TicketWorkLinks.port.js';
import { reservationRow } from '../TicketWorkLinks.port.js';

export class FakeTicketWorkLinks implements TicketWorkLinks {
  private readonly rows = new Map<string, TicketWorkLink>();
  private readonly pending = new Map<string, Promise<unknown>>();

  private async locked<T>(id: string, action: () => Promise<T>): Promise<T> {
    const result = (this.pending.get(id) ?? Promise.resolve()).then(action);
    const tail = result.catch(() => null);
    this.pending.set(id, tail);
    try {
      return await result;
    } finally {
      if (this.pending.get(id) === tail) this.pending.delete(id);
    }
  }
  private all() {
    return structuredClone(
      [...this.rows.values()].toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    );
  }
  get(connectionId: string, key: string) {
    return Promise.resolve(structuredClone(this.rows.get(`${connectionId}:${key}`) ?? null));
  }
  byProposal(id: string) {
    return Promise.resolve(this.all().find((row) => row.proposalId === id) ?? null);
  }
  byWorkItem(id: string) {
    return Promise.resolve(this.all().filter((row) => row.workItemId === id));
  }
  open(connectionId: string) {
    return Promise.resolve(
      this.all().filter((row) => row.connectionId === connectionId && row.open),
    );
  }
  createdSince(connectionId: string, at: Date) {
    return Promise.resolve(
      this.all().filter((row) => row.connectionId === connectionId && row.createdAt >= at).length,
    );
  }
  change(
    connectionId: string,
    key: string,
    mutate: LinkMutation,
    limit?: ReservationLimit,
  ): Promise<TicketWorkLink | null> {
    const id = `${connectionId}:${key}`;
    const run = () =>
      this.locked(id, async () => {
        const current = await this.get(connectionId, key);
        if (!current && limit && (await this.createdSince(connectionId, limit.since)) >= limit.max)
          return null;
        const next = await mutate(structuredClone(current));
        if (!next) return current;
        const saved = structuredClone(reservationRow(connectionId, key, current, next));
        this.rows.set(id, saved);
        return structuredClone(saved);
      });
    return limit ? this.locked(connectionId, run) : run();
  }
}
