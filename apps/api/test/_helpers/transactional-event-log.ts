import { vi } from 'vitest';

// A Prisma-shaped event table for owner-adapter unit fixtures. The real lock, conflict and
// rollback semantics are proved by the shared EventLog database contract.
export function transactionalEventLog() {
  const rows: Record<string, unknown>[] = [];
  const counters = new Map<string, number>();
  const eventLog = {
    findUnique: vi.fn(({ where }: { where: { id?: string; eventId?: string } }) =>
      Promise.resolve(
        rows.find((row) =>
          where.eventId === undefined ? row['id'] === where.id : row['eventId'] === where.eventId,
        ) ?? null,
      ),
    ),
    createMany: vi.fn(({ data }: { data: Record<string, unknown>[] }) => {
      rows.push(...data);
      return Promise.resolve({ count: data.length });
    }),
  };
  return {
    rows,
    eventLog,
    $queryRaw: vi.fn((_sql: TemplateStringsArray, stream: string) =>
      Promise.resolve([{ seq: counters.get(stream) ?? 0 }]),
    ),
    $executeRaw: vi.fn((sql: TemplateStringsArray, ...values: unknown[]) => {
      if (sql.join('').includes('UPDATE shared.event_log_streams'))
        counters.set(String(values[1]), Number(values[0]));
      return Promise.resolve(1);
    }),
  };
}
