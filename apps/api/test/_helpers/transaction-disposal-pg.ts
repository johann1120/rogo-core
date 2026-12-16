import { EventEmitter } from 'node:events';
import pg, { type PoolClient, type QueryArrayConfig, type QueryArrayResult } from 'pg';

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export interface DisposalEvent {
  type: 'query' | 'release';
  client: number;
  sql?: string;
  destroyed?: boolean;
}
export interface QueryBarrier {
  entered: Promise<boolean>;
  release: () => void;
}

export class DisposalPgControls {
  readonly events: DisposalEvent[] = [];
  private readonly identities = new WeakMap<object, number>();
  private nextIdentity = 1;
  private rollbackFailure = false;
  private rollbackBarrier: { entered: Deferred<boolean>; released: Deferred<boolean> } | undefined;
  private activeClient: PoolClient | undefined;

  failRollback(): void {
    this.rollbackFailure = true;
  }
  blockRollback(): QueryBarrier {
    const entered = deferred<boolean>();
    const released = deferred<boolean>();
    this.rollbackBarrier = { entered, released };
    return {
      entered: entered.promise,
      release: () => {
        released.resolve(true);
      },
    };
  }
  breakActiveClient(): void {
    if (this.activeClient === undefined) throw new Error('No active transaction client');
    this.activeClient.emit(
      'error',
      Object.assign(new Error('injected connection failure'), { code: '08006' }),
    );
  }
  wrap(client: PoolClient): PoolClient {
    let identity = this.identities.get(client);
    if (identity === undefined) {
      identity = this.nextIdentity++;
      this.identities.set(client, identity);
    }
    const id = identity;
    const originalQuery = client.query.bind(client);
    const originalRelease = client.release.bind(client);
    client.query = ((...args: unknown[]) => {
      const value = args[0] as string | { text: string };
      const sql = (typeof value === 'string' ? value : value.text).trim();
      this.events.push({ type: 'query', client: id, sql });
      if (sql === 'BEGIN') this.activeClient = client;
      const run = () => Reflect.apply(originalQuery, client, args) as Promise<unknown>;
      if (sql !== 'ROLLBACK') return run();
      if (this.rollbackFailure) {
        this.rollbackFailure = false;
        return Promise.reject(
          Object.assign(new Error('injected rollback failure'), { code: '08006' }),
        );
      }
      const barrier = this.rollbackBarrier;
      this.rollbackBarrier = undefined;
      if (barrier === undefined) return run();
      barrier.entered.resolve(true);
      return barrier.released.promise.then(run);
    }) as pg.PoolClient['query'];
    client.release = (error?: Error | boolean) => {
      this.events.push({
        type: 'release',
        client: id,
        destroyed: error === true || error instanceof Error,
      });
      client.query = originalQuery;
      client.release = originalRelease;
      if (this.activeClient === client) this.activeClient = undefined;
      originalRelease.call(client, error);
    };
    return client;
  }
}

// Public pool subclass: the real adapter receives normal pg clients and sees
// barriers/faults through their documented query/release/EventEmitter methods.
export class ObservedPgPool extends pg.Pool {
  readonly controls = new DisposalPgControls();
  override connect(): Promise<PoolClient>;
  override connect(
    callback: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: unknown) => void,
    ) => void,
  ): void;
  override connect(
    callback?: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: unknown) => void,
    ) => void,
  ): Promise<PoolClient> | undefined {
    const acquired = super.connect().then((client) => this.controls.wrap(client));
    if (callback === undefined) return acquired;
    void acquired.then(
      (client) => {
        callback(undefined, client, (error) => {
          client.release(error instanceof Error ? error : undefined);
        });
      },
      (error: unknown) => {
        callback(
          error instanceof Error ? error : new Error('Pool acquisition failed'),
          undefined,
          () => {
            /* acquisition failed: no client exists to release */
          },
        );
      },
    );
  }
}

function result(
  sql: string,
  rows: unknown[][] = [],
  names: string[] = [],
  types: number[] = [],
  rowCount = rows.length,
): QueryArrayResult {
  return {
    command: sql.split(' ')[0] ?? '',
    rowCount,
    oid: 0,
    rows,
    fields: names.map((name, index) => ({
      name,
      dataTypeID: types.at(index) ?? 25,
      tableID: 0,
      columnID: 0,
      dataTypeSize: -1,
      dataTypeModifier: -1,
      format: 'text',
    })),
  } as QueryArrayResult;
}

// eslint-disable-next-line unicorn/prefer-event-target -- the public pg client protocol is EventEmitter.
class FakeDisposalClient extends EventEmitter {
  private pending: number[] | null = null;
  private isolation = 'read committed';
  private readonly savepoints = new Map<string, number>();
  constructor(
    private readonly committed: number[],
    private readonly giveBack: (client: FakeDisposalClient, destroyed: boolean) => void,
  ) {
    super();
  }
  release(error?: Error | boolean): void {
    this.giveBack(this, error === true || error instanceof Error);
  }
  query(query: QueryArrayConfig | string, values?: unknown[]): Promise<QueryArrayResult> {
    const sql = (typeof query === 'string' ? query : query.text).trim();
    const args = values ?? (typeof query === 'string' ? [] : (query.values ?? []));
    if (sql === 'BEGIN') this.begin();
    else if (sql.startsWith('SET TRANSACTION ISOLATION LEVEL '))
      this.isolation = sql.slice('SET TRANSACTION ISOLATION LEVEL '.length).toLowerCase();
    else if (sql === 'COMMIT') {
      this.committed.push(...(this.pending ?? []));
      this.pending = null;
      this.isolation = 'read committed';
    } else if (sql === 'ROLLBACK') {
      this.pending = null;
      this.isolation = 'read committed';
    } else if (this.savepoint(sql)) {
      return Promise.resolve(result(sql));
    } else if (sql.startsWith('INSERT INTO "transaction_disposal_')) {
      if (typeof args[0] !== 'number') throw new Error('Expected fixture integer');
      (this.pending ?? this.committed).push(args[0]);
      return Promise.resolve(result(sql, [], [], [], 1));
    } else if (sql.startsWith('SELECT value FROM "transaction_disposal_')) {
      return Promise.resolve(
        result(
          sql,
          [...this.committed, ...(this.pending ?? [])]
            .toSorted((a, b) => a - b)
            .map((value) => [value]),
          ['value'],
          [23],
        ),
      );
    } else if (sql === 'SHOW transaction_isolation')
      return Promise.resolve(result(sql, [[this.isolation]], ['transaction_isolation'], [25]));
    else if (sql === 'SELECT 1') return Promise.resolve(result(sql, [[1]], ['?column?'], [23]));
    else throw new Error(`Unsupported fake disposal query: ${sql}`);
    return Promise.resolve(result(sql));
  }
  private begin(): void {
    if (this.pending !== null) return;
    this.pending = [];
    this.isolation = 'read committed';
    this.savepoints.clear();
  }
  private savepoint(sql: string): boolean {
    if (sql.startsWith('SAVEPOINT ')) {
      this.savepoints.set(sql.slice('SAVEPOINT '.length), this.pending?.length ?? 0);
    } else if (sql.startsWith('ROLLBACK TO SAVEPOINT ')) {
      const name = sql.slice('ROLLBACK TO SAVEPOINT '.length);
      const length = this.savepoints.get(name);
      if (length === undefined || this.pending === null) throw new Error('Unknown savepoint');
      this.pending.length = length;
    } else if (sql.startsWith('RELEASE SAVEPOINT ')) {
      this.savepoints.delete(sql.slice('RELEASE SAVEPOINT '.length));
    } else return false;
    return true;
  }
}

export class FakeDisposalPool extends pg.Pool {
  readonly controls = new DisposalPgControls();
  private readonly committed: number[] = [];
  private readonly clients = new Set<FakeDisposalClient>();
  private readonly busy = new Set<FakeDisposalClient>();
  private readonly available: FakeDisposalClient[] = [];
  private readonly waiting: Deferred<PoolClient>[] = [];
  private closeWaiter: Deferred<boolean> | undefined;
  private closing = false;
  override totalCount = 0;
  override idleCount = 0;
  override waitingCount = 0;
  private counts(): void {
    this.totalCount = this.clients.size;
    this.idleCount = this.available.length;
    this.waitingCount = this.waiting.length;
  }
  override connect(): Promise<PoolClient>;
  override connect(
    callback: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: unknown) => void,
    ) => void,
  ): void;
  override connect(
    callback?: (
      err: Error | undefined,
      client: PoolClient | undefined,
      done: (release?: unknown) => void,
    ) => void,
  ): Promise<PoolClient> | undefined {
    const acquired = this.acquire();
    if (callback === undefined) return acquired;
    void acquired.then(
      (client) => {
        callback(undefined, client, (error) => {
          client.release(error instanceof Error ? error : undefined);
        });
      },
      (error: unknown) => {
        callback(
          error instanceof Error ? error : new Error('Pool acquisition failed'),
          undefined,
          () => {
            /* acquisition failed: no client exists to release */
          },
        );
      },
    );
  }
  override query = (async (query: QueryArrayConfig | string, values?: unknown[]) => {
    const client = await this.acquire();
    try {
      return await client.query(query as QueryArrayConfig, values);
    } finally {
      client.release();
    }
  }) as pg.Pool['query'];
  override end(): Promise<void>;
  override end(callback: () => void): void;
  override end(callback?: () => void): Promise<void> | undefined {
    this.closing = true;
    this.closeWaiter ??= deferred<boolean>();
    if (this.busy.size === 0) this.closeWaiter.resolve(true);
    const closed = this.closeWaiter.promise.then(() => {
      /* public Promise<void> completion */
    });
    if (callback === undefined) return closed;
    void closed.then(callback);
  }
  private acquire(): Promise<PoolClient> {
    if (this.closing) return Promise.reject(new Error('Fake pool is closing'));
    let client = this.available.shift();
    if (client === undefined && this.clients.size === 0) {
      client = new FakeDisposalClient(this.committed, (given, destroyed) => {
        this.release(given, destroyed);
      });
      this.clients.add(client);
    }
    if (client === undefined) {
      const waiter = deferred<PoolClient>();
      this.waiting.push(waiter);
      this.counts();
      return waiter.promise;
    }
    this.busy.add(client);
    this.counts();
    return Promise.resolve(this.controls.wrap(client as unknown as PoolClient));
  }
  private release(client: FakeDisposalClient, destroyed: boolean): void {
    if (!this.busy.delete(client)) throw new Error('Fake pool double release');
    if (destroyed) this.clients.delete(client);
    else this.available.push(client);
    const waiter = this.waiting.shift();
    this.counts();
    if (waiter !== undefined) void this.acquire().then(waiter.resolve);
    if (this.closing && this.busy.size === 0) this.closeWaiter?.resolve(true);
  }
}
