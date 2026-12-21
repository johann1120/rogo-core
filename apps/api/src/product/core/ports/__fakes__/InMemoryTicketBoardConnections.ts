import { randomUUID } from 'node:crypto';

import type {
  TicketBoardConnection,
  TicketBoardConnections,
  TicketBoardConnectionWrite,
  TicketBoardMap,
} from '../TicketBoardConnections.port.js';

export class InMemoryTicketBoardConnections implements TicketBoardConnections {
  readonly rows = new Map<string, TicketBoardConnection>();
  now: () => Date = () => new Date();

  put(connection: TicketBoardConnection): TicketBoardConnection {
    this.rows.set(connection.id, structuredClone(connection));
    return connection;
  }

  get(id: string): Promise<TicketBoardConnection | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  ofCustomer(customerId: string): Promise<TicketBoardConnection[]> {
    return Promise.resolve(this.sorted().filter((row) => row.customerId === customerId));
  }

  enabled(): Promise<TicketBoardConnection[]> {
    return Promise.resolve(
      this.sorted().filter(
        (row) => !row.reconnectNeeded && row.enabled && row.catchAllItemId !== null,
      ),
    );
  }

  connect(write: TicketBoardConnectionWrite): Promise<TicketBoardConnection> {
    const existing = [...this.rows.values()].find(
      (row) => row.customerId === write.customerId && row.ticketsBoardId === write.ticketsBoardId,
    );
    const at = this.now();
    const { tokenSealed, triageFrom, ...rest } = write;
    const saved: TicketBoardConnection = structuredClone({
      id: existing?.id ?? randomUUID(),
      provider: 'monday' as const,
      createdAt: existing?.createdAt ?? at,
      ...rest,
      reconnectNeeded: false,
      tokenSealed: tokenSealed ?? existing?.tokenSealed ?? null,
      triageFrom: existing?.triageFrom ?? triageFrom,
      updatedAt: at,
    });
    this.rows.set(saved.id, saved);
    return Promise.resolve(structuredClone(saved));
  }

  setMap(id: string, map: TicketBoardMap): Promise<TicketBoardConnection | null> {
    const row = this.rows.get(id);
    if (row === undefined) return Promise.resolve(null);
    const saved = { ...row, ...structuredClone(map), updatedAt: this.now() };
    this.rows.set(id, saved);
    return Promise.resolve(structuredClone(saved));
  }

  private sorted(): TicketBoardConnection[] {
    return [...this.rows.values()]
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((row) => structuredClone(row));
  }
}
