import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import {
  restoreReplay,
  trialDatabase,
} from '../../src/change-requests/infrastructure/data/prisma/PrismaCrStoreReplay.js';
import type { AttemptStartEvidence } from '../../src/run-insights/core/activity-replay/attempt-start.js';

const run = promisify(execFile);
interface Options {
  apiDir: string;
  start: AttemptStartEvidence;
  worktree: string;
  origin: string;
  signal?: AbortSignal;
}
interface Trial {
  trialId: string;
  databaseUrl: string;
  digest: string;
  attempts: number;
}
async function docker(args: string[], env: NodeJS.ProcessEnv = process.env) {
  const { stdout } = await run('docker', args, { env, timeout: 30_000 });
  return stdout.trim();
}
async function waitForDatabase(container: string, signal?: AbortSignal) {
  for (let index = 0; index < 100; index++) {
    signal?.throwIfAborted();
    try {
      await docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
      return;
    } catch {
      await sleep(200, undefined, { signal });
    }
  }
  throw new Error('Replay PostgreSQL did not become ready');
}

async function provision(options: Options, container: string, trialId: string, password: string) {
  const name = trialDatabase(trialId);
  const address = await docker(['port', container, '5432/tcp']);
  if (!/^127\.0\.0\.1:[1-9]\d{1,4}$/.test(address))
    throw new Error('Unexpected replay database binding');
  await waitForDatabase(container, options.signal);
  const adminUrl = `postgresql://postgres:${password}@${address}/${name}`;
  const secret = randomBytes(32).toString('hex');
  const admin = new Client({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  await admin.connect();
  try {
    await admin.query(
      `CREATE ROLE "${name}" LOGIN PASSWORD '${secret}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`,
    );
    await admin.query(`ALTER DATABASE "${name}" OWNER TO "${name}"`);
    await admin.query(`ALTER DATABASE "${name}" SET rogo.replay_trial = '${trialId}'`);
    await admin.query('CREATE ROLE grafana_rogo_ro NOLOGIN');
    await admin.query('CREATE EXTENSION IF NOT EXISTS vector');
  } finally {
    await admin.end();
  }
  const databaseUrl = `postgresql://${name}:${secret}@${address}/${name}`;
  options.signal?.throwIfAborted();
  try {
    await run(path.join(options.apiDir, 'node_modules', '.bin', 'prisma'), ['migrate', 'deploy'], {
      cwd: options.apiDir,
      env: {
        PATH: process.env['PATH'],
        DATABASE_URL: databaseUrl,
        PRISMA_HIDE_UPDATE_MESSAGE: 'true',
      },
      timeout: 180_000,
      signal: options.signal,
    });
  } catch (error) {
    const code = error instanceof Error ? /P\d{4}|\d{2}[A-Z0-9]{3}/.exec(error.message)?.[0] : null;
    throw new Error(`Isolated replay migration failed (${code ?? 'unknown'})`);
  }
  return databaseUrl;
}

export async function withReplayDatabase<T>(
  options: Options,
  execute: (trial: Trial) => Promise<T>,
): Promise<T> {
  const trialId = randomUUID();
  const name = trialDatabase(trialId);
  const password = randomBytes(32).toString('hex');
  options.signal?.throwIfAborted();
  const container = await docker(
    [
      'run',
      '--rm',
      '--detach',
      '--pull=never',
      '--name',
      name,
      '--label',
      `rogo.activity-replay=${trialId}`,
      '--tmpfs',
      '/var/lib/postgresql',
      '--publish',
      '127.0.0.1::5432',
      '--env',
      'POSTGRES_PASSWORD',
      '--env',
      `POSTGRES_DB=${name}`,
      'pgvector/pgvector:pg18',
    ],
    { ...process.env, POSTGRES_PASSWORD: password },
  );
  if (!/^[a-f0-9]{64}$/.test(container)) throw new Error('No replay container identity');
  try {
    const databaseUrl = await provision(options, container, trialId, password);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
    try {
      options.signal?.throwIfAborted();
      const result = await restoreReplay(prisma, trialId, options.start, options);
      options.signal?.throwIfAborted();
      return await execute({ trialId, databaseUrl, ...result });
    } finally {
      await prisma.$disconnect();
    }
  } finally {
    await docker(['rm', '--force', container]);
  }
}
