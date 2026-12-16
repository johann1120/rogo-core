import { PrismaPg } from '@prisma/adapter-pg';
import type {
  ConnectionInfo,
  IsolationLevel,
  SqlDriverAdapter,
  SqlDriverAdapterFactory,
  SqlQuery,
  SqlResultSet,
  Transaction,
} from '@prisma/driver-adapter-utils';
import type pg from 'pg';
import { PgTransaction } from './PgTransaction.js';
import {
  type PgAdapterOptions,
  rethrowPgError,
  transactionSqlClient,
} from './TransactionSqlClient.js';

function closing(): Error {
  return new Error('PostgreSQL adapter is closing');
}
async function settledDisposals(work: readonly Promise<void>[]): Promise<void> {
  const results = await Promise.allSettled(work);
  const failures: unknown[] = [];
  for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, 'PostgreSQL adapter disposal failed');
}

export class SafePgAdapter implements SqlDriverAdapter {
  readonly provider = 'postgres' as const;
  readonly adapterName = '@prisma/adapter-pg';
  private readonly transactions = new Set<PgTransaction>();
  private readonly starting = new Set<Promise<PgTransaction>>();
  private closing = false;
  private disposal: Promise<void> | undefined;

  constructor(
    private readonly pool: pg.Pool,
    private readonly delegate: SqlDriverAdapter,
    private readonly options: PgAdapterOptions,
    private readonly released: () => void,
    private readonly onTransactionStartFailure?: () => void,
  ) {}

  queryRaw(query: SqlQuery): Promise<SqlResultSet> {
    if (this.closing) return Promise.reject(closing());
    return this.delegate.queryRaw(query);
  }

  executeRaw(query: SqlQuery): Promise<number> {
    if (this.closing) return Promise.reject(closing());
    return this.delegate.executeRaw(query);
  }

  executeScript(script: string): Promise<void> {
    if (this.closing) return Promise.reject(closing());
    return this.delegate.executeScript(script);
  }

  getConnectionInfo(): ConnectionInfo {
    return this.delegate.getConnectionInfo?.() ?? { supportsRelationJoins: true };
  }

  underlyingDriver(): pg.Pool {
    return this.pool;
  }

  async startTransaction(isolationLevel?: IsolationLevel): Promise<Transaction> {
    if (this.closing) throw closing();
    const pending = this.createTransaction(isolationLevel);
    this.starting.add(pending);
    try {
      return await pending;
    } catch (error) {
      try {
        this.onTransactionStartFailure?.();
      } catch {
        /* silent-catch-ok: diagnostic failure cannot change transaction outcome. */
      }
      throw error;
    } finally {
      this.starting.delete(pending);
    }
  }

  dispose(): Promise<void> {
    this.closing = true;
    this.disposal ??= this.closeOwned();
    return this.disposal;
  }

  private assertOpen(): void {
    if (this.closing) throw closing();
  }

  private async acquire(): Promise<pg.PoolClient> {
    try {
      return await this.pool.connect();
    } catch (error) {
      return rethrowPgError(error, this.options);
    }
  }

  private async createTransaction(isolationLevel?: IsolationLevel): Promise<PgTransaction> {
    const client = await this.acquire();
    if (this.closing) {
      client.release(closing());
      throw closing();
    }
    let transaction: PgTransaction;
    try {
      const codec = await transactionSqlClient(client, this.options);
      transaction = new PgTransaction(client, codec, this.options, () => {
        this.transactions.delete(transaction);
      });
    } catch (error) {
      client.release(error instanceof Error ? error : true);
      throw error;
    }
    this.transactions.add(transaction);
    try {
      this.assertOpen();
      await transaction.executeRaw({ sql: 'BEGIN', args: [], argTypes: [] });
      if (isolationLevel !== undefined)
        await transaction.executeRaw({
          sql: `SET TRANSACTION ISOLATION LEVEL ${isolationLevel}`,
          args: [],
          argTypes: [],
        });
      this.assertOpen();
      return transaction;
    } catch (error) {
      await transaction.abortStart(error);
      throw error;
    }
  }

  private async closeOwned(): Promise<void> {
    const failures: unknown[] = [];
    try {
      await settledDisposals([...this.transactions].map((transaction) => transaction.rollback()));
    } catch (error) {
      failures.push(error);
    }
    // Late acquisitions see closing and destroy their own clients before this
    // drain completes. Their start errors already belong to their callers.
    await Promise.allSettled(this.starting);
    try {
      await this.delegate.dispose();
    } catch (error) {
      failures.push(error);
    }
    this.released();
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, 'PostgreSQL adapter shutdown failed');
  }
}

export class SafePrismaPg implements SqlDriverAdapterFactory {
  readonly provider = 'postgres' as const;
  readonly adapterName = '@prisma/adapter-pg';
  private readonly delegate: PrismaPg;
  private readonly adapters = new Set<SafePgAdapter>();
  private readonly connecting = new Set<Promise<SafePgAdapter>>();
  private stopping = false;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly pool: pg.Pool,
    private readonly options?: PgAdapterOptions,
    private readonly onTransactionStartFailure?: () => void,
  ) {
    this.delegate = new PrismaPg(pool, { ...options, disposeExternalPool: false });
  }

  async connect(): Promise<SafePgAdapter> {
    if (this.stopping) throw closing();
    const pending = this.createAdapter();
    this.connecting.add(pending);
    try {
      return await pending;
    } finally {
      this.connecting.delete(pending);
    }
  }

  close(): Promise<void> {
    this.stopping = true;
    this.closing ??= this.closeOwned();
    return this.closing;
  }

  private async createAdapter(): Promise<SafePgAdapter> {
    const delegate = await this.delegate.connect();
    if (this.stopping) {
      await delegate.dispose();
      throw closing();
    }
    const adapter = new SafePgAdapter(
      this.pool,
      delegate,
      this.options,
      () => {
        this.adapters.delete(adapter);
      },
      this.onTransactionStartFailure,
    );
    this.adapters.add(adapter);
    return adapter;
  }

  private async closeOwned(): Promise<void> {
    await Promise.allSettled(this.connecting);
    await settledDisposals([...this.adapters].map((adapter) => adapter.dispose()));
  }
}
