import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { truncate } from '@rogo/api-schemas/primitives';
import pg, { type PoolConfig, type QueryResultRow } from 'pg';
import {
  DATABASE_DIAGNOSTICS_POOL_MAX,
  DEFAULT_DATABASE_POOL_MAX,
} from '../../../core/domain/database-pool.js';
import { SafePrismaPg } from './SafePrismaPg.js';

export interface DatabasePoolState {
  readonly applicationName: string;
  readonly max: number;
  readonly total: number;
  readonly idle: number;
  readonly waiting: number;
}
export interface DatabaseRuntimeOptions {
  readonly connectionString: string;
  readonly processName: string;
  readonly applicationPoolMax?: number;
  readonly onWarning?: (event: { target: string; message: string }) => void;
  readonly onError?: (event: { target: string; message: string }) => void;
  readonly beforeClose?: () => Promise<void> | void;
  readonly onTransactionStartFailure?: () => void;
  readonly onPoolError?: (pool: 'application' | 'diagnostics', error: Error) => void;
}
interface DatabaseRuntimeDependencies {
  pool?: (config: PoolConfig) => pg.Pool;
}

// One owner per process: Prisma disposes its adapter; this runtime alone ends
// the two external pools. Diagnostics never borrows an application connection.
export class DatabaseRuntime {
  readonly prisma: PrismaClient;
  readonly adapterFactory: SafePrismaPg;
  private readonly application: pg.Pool;
  private readonly diagnostics: pg.Pool;
  private readonly applicationName: string;
  private readonly diagnosticsName: string;
  private readonly max: number;
  private startPromise: Promise<void> | undefined;
  private closePromise: Promise<void> | undefined;
  private stopping = false;
  private readonly beforeClose: DatabaseRuntimeOptions['beforeClose'];

  constructor(options: DatabaseRuntimeOptions, dependencies: DatabaseRuntimeDependencies = {}) {
    this.beforeClose = options.beforeClose;
    this.max = options.applicationPoolMax ?? DEFAULT_DATABASE_POOL_MAX;
    if (!Number.isSafeInteger(this.max) || this.max < 1)
      throw new RangeError('Application database pool maximum must be a positive integer');
    const identity = `${truncate(options.processName.replaceAll(/[^A-Za-z0-9/_-]/g, '_'), 31)}/${String(process.pid)}/${randomUUID().slice(0, 8)}`;
    this.applicationName = `${identity}/application`;
    this.diagnosticsName = `${identity}/diagnostics`;
    const pool = dependencies.pool ?? ((config: PoolConfig) => new pg.Pool(config));
    this.application = pool({
      connectionString: this.connectionString(
        options.connectionString,
        this.applicationName,
        false,
      ),
      application_name: this.applicationName,
      max: this.max,
    });
    this.diagnostics = pool({
      connectionString: this.connectionString(options.connectionString, this.diagnosticsName, true),
      application_name: this.diagnosticsName,
      max: DATABASE_DIAGNOSTICS_POOL_MAX,
      connectionTimeoutMillis: 1000,
      query_timeout: 1000,
      statement_timeout: 1000,
    });
    this.application.on('error', (error: Error) => options.onPoolError?.('application', error));
    this.diagnostics.on('error', (error: Error) => options.onPoolError?.('diagnostics', error));
    this.adapterFactory = new SafePrismaPg(
      this.application,
      { disposeExternalPool: false },
      options.onTransactionStartFailure,
    );
    const prisma = new PrismaClient({
      adapter: this.adapterFactory,
      log: [
        { level: 'warn', emit: 'event' },
        { level: 'error', emit: 'event' },
      ],
    });
    prisma.$on('warn', (event) => options.onWarning?.(event));
    prisma.$on('error', (event) => options.onError?.(event));
    this.prisma = prisma;
  }

  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('Database runtime is closing'));
    this.startPromise ??= this.prisma.$connect();
    return this.startPromise;
  }

  applicationState(): DatabasePoolState {
    return this.state(this.application, this.applicationName, this.max);
  }

  diagnosticsState(): DatabasePoolState {
    return this.state(this.diagnostics, this.diagnosticsName, DATABASE_DIAGNOSTICS_POOL_MAX);
  }

  async queryDiagnostics<T extends QueryResultRow>(
    sql: string,
    args: unknown[] = [],
  ): Promise<T[]> {
    if (this.stopping) throw new Error('Database runtime is closing');
    const result = await this.diagnostics.query<T>(sql, args);
    return result.rows;
  }

  drain(): Promise<void> {
    return this.close();
  }

  close(): Promise<void> {
    this.stopping = true;
    this.closePromise ??= this.closeOwned();
    return this.closePromise;
  }

  private connectionString(source: string, applicationName: string, diagnostics: boolean): string {
    const url = new URL(source);
    // pg URI parameters otherwise override the explicit PoolConfig values.
    url.searchParams.set('application_name', applicationName);
    if (diagnostics) {
      url.searchParams.set('query_timeout', '1000');
      url.searchParams.set('statement_timeout', '1000');
    }
    return url.toString();
  }

  private state(pool: pg.Pool, applicationName: string, max: number): DatabasePoolState {
    return Object.freeze({
      applicationName,
      max,
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    });
  }

  private async closeOwned(): Promise<void> {
    const failures: unknown[] = [];
    try {
      await this.beforeClose?.();
    } catch (error) {
      failures.push(error);
    }
    try {
      // Start and close can race at boot; disposal follows completed startup.
      // silent-catch-ok: startup failure has already been returned to its caller.
      await this.startPromise?.catch(() => {
        /* caller retains the startup failure */
      });
      await this.prisma.$disconnect();
    } catch (error) {
      failures.push(error);
    }
    // Also drain manually connected adapters, and cover failed Prisma disposal.
    try {
      await this.adapterFactory.close();
    } catch (error) {
      failures.push(error);
    }
    const results = await Promise.allSettled([this.application.end(), this.diagnostics.end()]);
    for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Database runtime shutdown failed');
  }
}
