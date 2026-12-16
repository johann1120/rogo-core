// The ask record in memory. Each row is stamped by `clock` when recorded, so `recent` reads them
// newest first as the Prisma adapter does; a spec moves the clock to date its rows.

import type { AskHistoryRow, AskRecord, IAskLog } from '../AskLog.port.js';

export class FakeAskLog implements IAskLog {
  readonly rows: AskRecord[] = [];
  // When each row of `rows` was recorded, by index.
  readonly recordedAt: Date[] = [];
  clock: () => Date = () => new Date();

  async record(row: AskRecord): Promise<void> {
    this.rows.push(structuredClone(row));
    this.recordedAt.push(this.clock());
  }

  recent(purpose: string, limit: number): Promise<AskHistoryRow[]> {
    const history = this.rows
      .map((row, i) => ({ row, at: this.recordedAt.at(i) ?? new Date(0), i }))
      .filter(({ row }) => row.purpose === purpose)
      .toSorted((a, b) => b.at.getTime() - a.at.getTime() || b.i - a.i)
      .slice(0, Math.max(0, Math.floor(limit)))
      .map(({ row, at }) => ({ outcome: row.outcome, at }));
    return Promise.resolve(history);
  }
}
