import type { QueryResultRow } from 'pg';
import { z } from 'zod';
import type {
  DatabaseDiagnosticsSource,
  DatabaseSample,
  RuntimePoolState,
} from '../../../core/runtime-diagnostics/DatabaseDiagnostics.js';
export interface RuntimeDatabaseDiagnosticsReader {
  applicationState(): RuntimePoolState;
  diagnosticsState(): RuntimePoolState;
  queryDiagnostics<T extends QueryResultRow>(sql: string, args?: unknown[]): Promise<T[]>;
}
interface TransactionCounts extends QueryResultRow {
  details: unknown;
  count: string;
  idle_count: string;
  oldest_ms: string | null;
  oldest_idle_ms: string | null;
}
const transactionDetails = z
  .array(
    z.strictObject({
      pid: z.number().int().positive(),
      state: z.string().max(40),
      ageMs: z.number().nonnegative(),
      queryId: z
        .string()
        .regex(/^-?\d{1,20}$/)
        .nullable(),
    }),
  )
  .max(10);
// Runtime's diagnostics pool enforces one slot, 1s acquire/query/statement limits.
// Only this process's exact application identity is watched; no SQL text is read.
export class PostgresRuntimeDiagnosticsSource implements DatabaseDiagnosticsSource {
  constructor(private readonly runtime: RuntimeDatabaseDiagnosticsReader) {}
  async sample(): Promise<DatabaseSample> {
    const applicationPool = this.runtime.applicationState();
    const rows = await this.runtime.queryDiagnostics<TransactionCounts>(
      `
      WITH watched AS (
        SELECT pid, state, xact_start, query_id
          FROM pg_stat_activity
         WHERE datname = current_database() AND application_name = $1
           AND xact_start IS NOT NULL AND pid <> pg_backend_pid()
      )
      SELECT count(*)::text AS count,
             count(*) FILTER (WHERE state LIKE 'idle in transaction%')::text AS idle_count,
             (max(extract(epoch FROM (clock_timestamp() - xact_start))) * 1000)::text AS oldest_ms,
             (max(extract(epoch FROM (clock_timestamp() - xact_start)))
               FILTER (WHERE state LIKE 'idle in transaction%') * 1000)::text AS oldest_idle_ms,
             (SELECT coalesce(jsonb_agg(jsonb_build_object(
               'pid', aged.pid, 'state', aged.state,
               'ageMs', extract(epoch FROM (clock_timestamp() - aged.xact_start)) * 1000,
               'queryId', aged.query_id::text)), '[]'::jsonb)
                FROM (SELECT * FROM watched WHERE state LIKE 'idle in transaction%'
                       ORDER BY xact_start LIMIT 10) aged) AS details
        FROM watched
    `,
      [applicationPool.applicationName],
    );
    const row = rows[0];
    if (!row) throw new Error('Transaction diagnostics returned no aggregate');
    const number = (value: string | null): number => {
      const result = Number(value ?? 0);
      if (!Number.isFinite(result) || result < 0) throw new Error('Invalid transaction diagnostic');
      return result;
    };
    return {
      applicationPool: this.runtime.applicationState(),
      diagnosticsPool: this.runtime.diagnosticsState(),
      transactions: {
        count: number(row.count),
        idleCount: number(row.idle_count),
        oldestMs: number(row.oldest_ms),
        oldestIdleMs: number(row.oldest_idle_ms),
        details: transactionDetails.parse(row.details),
      },
    };
  }
}
