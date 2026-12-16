import { PrismaPg } from '@prisma/adapter-pg';
import type { SqlDriverAdapter } from '@prisma/driver-adapter-utils';
import pg, { type PoolClient } from 'pg';

export type PgAdapterOptions = ConstructorParameters<typeof PrismaPg>[1];

// A public Pool facade routes the supported PrismaPg query codec to the client
// this owner acquired. It opens no connections and never owns client release.
class TransactionQueryPool extends pg.Pool {
  override query: pg.Pool['query'];

  constructor(query: pg.Pool['query']) {
    super({ max: 1 });
    this.query = query;
  }
}

export interface TransactionSqlClient {
  readonly queryable: SqlDriverAdapter;
  dispose(): Promise<void>;
}

async function queryCodec(
  query: pg.Pool['query'],
  options: PgAdapterOptions,
): Promise<TransactionSqlClient> {
  const facade = new TransactionQueryPool(query);
  const queryable = await new PrismaPg(facade, {
    ...options,
    disposeExternalPool: false,
  }).connect();
  return {
    queryable,
    dispose: async () => {
      await queryable.dispose();
      await facade.end();
    },
  };
}

export function transactionSqlClient(
  client: PoolClient,
  options: PgAdapterOptions,
): Promise<TransactionSqlClient> {
  return queryCodec(client.query.bind(client), options);
}

// Pool acquisition errors need the same public conversion as query failures.
// A rejecting public transport preserves PrismaPg's error mapping without a
// second copied converter or a call into any private adapter member.
export async function rethrowPgError(error: unknown, options: PgAdapterOptions): Promise<never> {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- preserve the driver's exact value for the public PrismaPg converter, including its unknown-error passthrough.
  const rejecting = (() => Promise.reject(error)) as pg.Pool['query'];
  const codec = await queryCodec(rejecting, options);
  try {
    await codec.queryable.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
    throw new Error('Rejecting PostgreSQL transport unexpectedly returned');
  } finally {
    await codec.dispose();
  }
}
