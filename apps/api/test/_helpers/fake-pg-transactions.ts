import { EventEmitter } from 'node:events';
import pg, { type PoolClient, type QueryArrayConfig, type QueryArrayResult } from 'pg';

// A public pg client protocol fake. PrismaPg still owns SQL execution, result
// conversion and engine-issued terminal statements, as it does with real pg.
// eslint-disable-next-line unicorn/prefer-event-target -- pg.PoolClient publicly exposes the EventEmitter protocol.
class FakeTransactionClient extends EventEmitter {
  readonly committed: number[] = [];
  private pending: number[] | null = null;
  private level = 'read committed';
  private released = true;

  checkout(): PoolClient {
    if (!this.released) throw new Error('Fake pool connection already checked out');
    this.released = false;
    return this as unknown as PoolClient;
  }

  release(): void {
    if (this.released) throw new Error('Fake pool double release');
    this.released = true;
  }

  query(query: QueryArrayConfig | string, values?: unknown[]): Promise<QueryArrayResult> {
    const sql = (typeof query === 'string' ? query : query.text).trim();
    const args = values ?? (typeof query === 'string' ? [] : (query.values ?? []));
    let names: string[] = [];
    let types: number[] = [];
    let rows: unknown[][] = [];
    let rowCount = 0;
    if (sql === 'BEGIN') {
      this.pending = [];
      this.level = 'read committed';
    } else if (sql.startsWith('SET TRANSACTION ISOLATION LEVEL '))
      this.level = sql.slice('SET TRANSACTION ISOLATION LEVEL '.length).toLowerCase();
    else if (sql === 'COMMIT') {
      this.committed.push(...(this.pending ?? []));
      this.pending = null;
      this.level = 'read committed';
    } else if (sql === 'ROLLBACK') {
      this.pending = null;
      this.level = 'read committed';
    } else if (sql.startsWith('INSERT INTO "database_runtime_')) {
      const value = args[0];
      if (typeof value !== 'number') throw new Error('Expected fixture integer');
      (this.pending ?? this.committed).push(value);
      rowCount = 1;
    } else if (sql === 'SHOW transaction_isolation') {
      names = ['transaction_isolation'];
      types = [25];
      rows = [[this.level]];
      rowCount = 1;
    } else if (sql.startsWith('SELECT value FROM "database_runtime_')) {
      names = ['value'];
      types = [23];
      rows = [...this.committed, ...(this.pending ?? [])]
        .toSorted((a, b) => a - b)
        .map((value) => [value]);
      rowCount = rows.length;
    } else throw new Error(`Unsupported fake database query: ${sql}`);
    return Promise.resolve({
      command: sql.split(' ')[0] ?? '',
      rowCount,
      oid: 0,
      fields: names.map((name, i) => ({
        name,
        dataTypeID: types.at(i) ?? 25,
        tableID: 0,
        columnID: 0,
        dataTypeSize: -1,
        dataTypeModifier: -1,
        format: 'text',
      })),
      rows,
    } as QueryArrayResult);
  }
}

export class FakePgTransactionPool extends pg.Pool {
  private readonly connection = new FakeTransactionClient();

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
    const client = this.connection.checkout();
    if (callback !== undefined) {
      callback(undefined, client, () => {
        client.release();
      });
      return;
    }
    return Promise.resolve(client);
  }

  override query = ((query: QueryArrayConfig | string, values?: unknown[]) =>
    this.connection.query(query, values)) as pg.Pool['query'];
}
