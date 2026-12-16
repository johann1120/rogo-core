import {
  DriverAdapterError,
  type SqlQuery,
  type SqlResultSet,
  type Transaction,
} from '@prisma/driver-adapter-utils';
import { escapeIdentifier, type PoolClient } from 'pg';
import type { PgAdapterOptions, TransactionSqlClient } from './TransactionSqlClient.js';

function closed(): DriverAdapterError {
  return new DriverAdapterError({
    kind: 'TransactionAlreadyClosed',
    cause: 'The transaction has completed or is being disposed',
  });
}
function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error('PostgreSQL transaction failed', { cause: error });
}
function terminalOf(sql: string): 'COMMIT' | 'ROLLBACK' | undefined {
  const statement = sql.trim().replace(/;$/, '').trim().toUpperCase();
  return statement === 'COMMIT' || statement === 'ROLLBACK' ? statement : undefined;
}

// A checked-out client stays owned through its last query and terminal SQL.
// Disposal is one idempotent lifecycle, not a release followed by late repair.
export class PgTransaction implements Transaction {
  readonly provider = 'postgres' as const;
  readonly adapterName = '@prisma/adapter-pg';
  readonly options = Object.freeze({ usePhantomQuery: false });
  private tail: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private terminal: 'COMMIT' | 'ROLLBACK' | undefined;
  private broken: Error | undefined;
  private readonly onError: (error: Error) => void;

  constructor(
    private readonly client: PoolClient,
    private readonly codec: TransactionSqlClient,
    options: PgAdapterOptions,
    private readonly released: () => void,
  ) {
    this.onError = (error) => {
      this.broken = error;
      options?.onConnectionError?.(error);
    };
    client.on('error', this.onError);
  }

  queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    return this.enqueue(query, () => this.codec.queryable.queryRaw(query));
  }

  executeRaw(query: SqlQuery): Promise<number> {
    return this.enqueue(query, () => this.codec.queryable.executeRaw(query));
  }

  commit(): Promise<void> {
    return this.dispose('COMMIT');
  }

  rollback(): Promise<void> {
    return this.dispose('ROLLBACK');
  }

  async createSavepoint(name: string): Promise<void> {
    await this.executeRaw({
      sql: `SAVEPOINT ${escapeIdentifier(name)}`,
      args: [],
      argTypes: [],
    });
  }

  async rollbackToSavepoint(name: string): Promise<void> {
    await this.executeRaw({
      sql: `ROLLBACK TO SAVEPOINT ${escapeIdentifier(name)}`,
      args: [],
      argTypes: [],
    });
  }

  async releaseSavepoint(name: string): Promise<void> {
    await this.executeRaw({
      sql: `RELEASE SAVEPOINT ${escapeIdentifier(name)}`,
      args: [],
      argTypes: [],
    });
  }

  abortStart(error: unknown): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    // Failed initialization has no usable transaction to hand back. Destroy
    // its owned client rather than returning uncertain server state to a pool.
    this.broken = asError(error);
    return this.dispose('ROLLBACK', true);
  }

  private enqueue<T>(query: SqlQuery, work: () => Promise<T>): Promise<T> {
    if (this.closing !== undefined) return Promise.reject(closed());
    const next = this.tail.then(async () => {
      if (this.terminal !== undefined) throw closed();
      const result = await work();
      this.terminal = terminalOf(query.sql);
      return result;
    });
    // silent-catch-ok: returned operation owns its failure; this tail only drains work.
    this.tail = next.then(
      () => {
        /* silent-catch-ok: operation result is delivered to its caller; this tail only drains */
      },
      () => {
        /* silent-catch-ok: operation result is delivered to its caller; this tail only drains */
      },
    );
    return next;
  }

  private dispose(statement: 'COMMIT' | 'ROLLBACK', failedStart = false): Promise<void> {
    this.closing ??= this.finish(statement, failedStart);
    return this.closing;
  }

  private async finish(statement: 'COMMIT' | 'ROLLBACK', failedStart: boolean): Promise<void> {
    await this.tail;
    const failures: unknown[] = [];
    let destroy = this.broken;
    if (destroy === undefined && this.terminal === undefined) {
      try {
        await this.codec.queryable.executeRaw({ sql: statement, args: [], argTypes: [] });
        this.terminal = statement;
      } catch (error) {
        destroy = asError(error);
        failures.push(error);
      }
    } else if (destroy !== undefined && this.terminal === undefined && !failedStart)
      failures.push(destroy);
    try {
      await this.codec.dispose();
    } catch (error) {
      destroy ??= asError(error);
      failures.push(error);
    }
    // A connection error can arrive while terminal SQL or codec disposal awaits.
    destroy ??= this.broken;
    this.client.removeListener('error', this.onError);
    try {
      this.client.release(destroy);
    } catch (error) {
      failures.push(error);
    } finally {
      this.released();
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, 'PostgreSQL transaction disposal failed');
  }
}
