import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PrismaClient } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../../logger.js';
import { isAbsence } from '../../../../shared/core/domain/absent-on.js';
import type { ReadinessOutcome } from '../../../core/domain/system-status.js';
import type { IReadinessCheck } from '../../../core/ports/ReadinessCheck.port.js';

interface MigrationRow {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

// "Is the schema this code expects the schema that is there?"
//
// NON-BLOCKING: a pending migration is a deployment that went half-way, and
// saying so loudly beats refusing every change request — the api is what serves
// the pages an operator fixes it from. Rogo runs `prisma migrate deploy` on
// every container start (`apps/api/docker-entrypoint.sh`), so a red here means
// that run failed, and the detail names which migration.
export class PrismaPendingMigrationsCheck implements IReadinessCheck {
  readonly id = 'schema.migrations';
  readonly title = 'No pending migrations';
  readonly blocking = false;

  constructor(private readonly prisma: PrismaClient) {}

  async run(): Promise<ReadinessOutcome> {
    let onDisk: string[];
    try {
      onDisk = migrationNamesOnDisk();
    } catch (error) {
      return {
        passed: false,
        detail: errorMessage(error, 'cannot read the migrations folder'),
      };
    }

    const rows = await this.prisma.$queryRawUnsafe<MigrationRow[]>(
      'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations',
    );
    const applied = new Set(
      rows
        .filter((row) => row.finished_at !== null && row.rolled_back_at === null)
        .map((row) => row.migration_name),
    );

    const pending = onDisk.filter((name) => !applied.has(name));
    const failed = rows
      .filter((row) => row.rolled_back_at !== null || row.finished_at === null)
      .map((row) => row.migration_name);

    if (pending.length === 0 && failed.length === 0) return { passed: true };

    const parts = [
      pending.length > 0 ? `${String(pending.length)} pending: ${pending.join(', ')}` : null,
      failed.length > 0 ? `${String(failed.length)} unfinished: ${failed.join(', ')}` : null,
    ].filter((part) => part !== null);

    return { passed: false, detail: parts.join('; ') };
  }
}

// The migration folders on disk — the same set `docker-entrypoint.sh` hands to
// `prisma migrate deploy`.
//
// Found by WALKING UP for `prisma/migrations`, never by counting levels: this
// file sits six directories below the repo root as `src/…/x.ts` and seven below
// `/app` in the image as `dist/src/…/x.js` (same reasoning as
// `infrastructure/agents/harness-root.ts`).
export function migrationNamesOnDisk(from: string = import.meta.url): string[] {
  const start = from.startsWith('file:') ? fileURLToPath(from) : from;
  const tried: string[] = [];
  let dir = path.dirname(start);
  for (;;) {
    const candidate = path.join(dir, 'prisma', 'migrations');
    tried.push(candidate);
    if (isDirectory(candidate)) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path derived from this module's own location.
      return readdirSync(candidate, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(`no 'prisma/migrations' above ${start}; tried: ${tried.join(', ')}`);
    }
    dir = parent;
  }
}

function isDirectory(p: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path derived from this module's own location.
    return statSync(p).isDirectory();
  } catch (error) {
    // Not there is the walk's answer; anything else is still "not this one", but logged
    // (run-logging 14.2).
    if (!isAbsence(error, ['ENOENT', 'ENOTDIR'])) {
      getLogger().warn({ err: error, path: p }, 'readiness.migrations.stat_failed');
    }
    return false;
  }
}
