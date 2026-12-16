// Gives Grafana's read-only role its login (_plans/cr-retro/run-audit-service.md, 4.1). The
// migration `20261005130000_run_audit` creates `grafana_rogo_ro` NOLOGIN and grants it SELECT on the
// run audit's views in `run_insights`; this sets LOGIN and the password from GRAFANA_ROGO_RO_PASSWORD, at every api
// and worker start (`docker-entrypoint.sh`). Unset, it does nothing.
//
// The password is never in SQL or in git: the statement carries a SCRAM-SHA-256 verifier made
// here, so neither the server's statement log nor `pg_stat_activity` ever sees the password. The
// role is cluster-wide, so one stack per cluster sets it (local's, for local and develop).
//
// It never fails the container: every error is logged and it exits 0.

import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';

export const GRAFANA_ROLE = 'grafana_rogo_ro';
const ITERATIONS = 4096;

// A SCRAM-SHA-256 verifier in PostgreSQL's stored format:
// `SCRAM-SHA-256$<iterations>:<salt>$<StoredKey>:<ServerKey>` (RFC 5802, RFC 7677).
export function scramVerifier(password: string, salt: Buffer = randomBytes(16)): string {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, ITERATIONS, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  return `SCRAM-SHA-256$${String(ITERATIONS)}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}

export interface GrafanaLoginDeps {
  password: string | undefined;
  // Runs one statement as the migration role.
  execute(sql: string): Promise<unknown>;
  log(message: string): void;
}

// Sets the role's login; resolves either way. 'skipped' when no password is set.
export async function ensureGrafanaLogin(
  deps: GrafanaLoginDeps,
): Promise<'set' | 'skipped' | 'failed'> {
  if (deps.password === undefined || deps.password === '') {
    deps.log(`grafana-role: GRAFANA_ROGO_RO_PASSWORD unset, ${GRAFANA_ROLE} keeps no login`);
    return 'skipped';
  }
  try {
    // A verifier is base64, `$`, `:` and digits: nothing a quoted literal needs escaped.
    const verifier = scramVerifier(deps.password);
    await deps.execute(`ALTER ROLE "${GRAFANA_ROLE}" WITH LOGIN PASSWORD '${verifier}'`);
    deps.log(`grafana-role: ${GRAFANA_ROLE} may log in`);
    return 'set';
  } catch (error) {
    deps.log(
      `grafana-role: could not set ${GRAFANA_ROLE}'s login, carrying on: ${errorMessage(error)}`,
    );
    return 'failed';
  }
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  let prisma: PrismaClient | undefined;
  try {
    if (url === undefined) throw new Error('DATABASE_URL is unset');
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
    prisma = client;
    await ensureGrafanaLogin({
      password: process.env['GRAFANA_ROGO_RO_PASSWORD'],
      execute: (sql) => client.$executeRawUnsafe(sql),
      log: (message) => {
        console.log(message);
      },
    });
  } catch (error) {
    console.log(`grafana-role: carrying on: ${errorMessage(error)}`);
  } finally {
    try {
      await prisma?.$disconnect();
    } catch {
      // the work is done either way
    }
  }
}

// Imported by its spec; run by the entrypoint.
if (process.argv[1]?.endsWith('grafana-role.ts') === true) {
  await main();
  process.exit(0);
}
