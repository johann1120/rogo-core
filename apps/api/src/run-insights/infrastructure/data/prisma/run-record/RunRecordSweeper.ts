// The run record sweeper's timer (_plans/cr-retro/run-analysis-service.md, 4.5), like
// `traceRetention.ts`: one pass every RUN_RECORD_SWEEP_INTERVAL_MS, unref'd. Several api
// processes may run it; the shared sweep lease also holds its legacy row during expansion. A
// lease, not an advisory lock: a pass bundles git and copies transcripts for minutes, longer than
// a transaction should stay open, and a pooled connection cannot hold a session lock across it.

import { randomUUID } from 'node:crypto';

import type { Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';
import { noteSweepFailure, startSweep } from '../../../../../run-context.js';
import {
  acquireSweepLeaseIn,
  PrismaSweepLeases,
  releaseSweepLeaseIn,
} from '../../../../../shared/infrastructure/data/prisma/PrismaSweepLeases.js';

const LEASE_KEY = 'run_insights.run_record_settings:sweep_lease';
// Longer than any pass; a process that died mid-pass frees it by expiry.
const LEASE_MS = 30 * 60_000;

export interface RunRecordSweepOptions {
  prisma: PrismaClient;
  intervalMs: number;
  pass: () => Promise<unknown>;
  logger: Logger;
}

// Takes the lease when it is free or expired; false while another pass holds it.
export function takeSweepLease(
  prisma: PrismaClient | Prisma.TransactionClient,
  holder: string,
): Promise<boolean> {
  return isPrismaClient(prisma)
    ? new PrismaSweepLeases(prisma).acquire(LEASE_KEY, holder, LEASE_MS)
    : acquireSweepLeaseIn(prisma, LEASE_KEY, holder, LEASE_MS);
}

export function releaseSweepLease(
  prisma: PrismaClient | Prisma.TransactionClient,
  holder: string,
): Promise<void> {
  return isPrismaClient(prisma)
    ? new PrismaSweepLeases(prisma).release(LEASE_KEY, holder)
    : releaseSweepLeaseIn(prisma, LEASE_KEY, holder);
}

function isPrismaClient(prisma: PrismaClient | Prisma.TransactionClient): prisma is PrismaClient {
  return '$transaction' in prisma;
}

export function startRunRecordSweep(options: RunRecordSweepOptions): () => void {
  const { prisma, intervalMs, pass, logger } = options;
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'run_record.sweep.disabled');
    return () => {
      /* no-op */
    };
  }
  const holder = randomUUID();
  const sweep = startSweep({
    name: 'run_record',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: async () => {
      try {
        if (!(await takeSweepLease(prisma, holder))) return;
        try {
          await pass();
        } finally {
          await releaseSweepLease(prisma, holder);
        }
      } catch (error) {
        noteSweepFailure();
        logger.warn({ err: error }, 'run_record.sweep.failed');
      }
    },
  });
  logger.info({ intervalMs }, 'run_record.sweep.started');
  return () => {
    sweep.stop();
  };
}
