// The transcript sweep's timer (_plans/one-cr-store.md 7.3), registered as the other sweeps are: one
// pass every interval, unref'd, one process at a time across the stack under a shared sweep lease
// (`shared.sweep_leases`). A pass copies every ended attempt whose worker died before its copy
// (`sweepTranscripts`). 0 or less never starts it.

import { randomUUID } from 'node:crypto';

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { ISweepLeases } from '../../../shared/core/ports/SweepLeases.port.js';
import { sweepTranscripts, type TranscriptCopyDeps } from './copy-transcripts.js';

export const TRANSCRIPT_SWEEP_LEASE_KEY = 'change_requests.cr_transcripts:sweep_lease';
// Longer than any pass; a process that died mid-pass frees it by expiry.
const LEASE_MS = 30 * 60_000;

export interface TranscriptSweepOptions {
  readonly copy: TranscriptCopyDeps;
  readonly leases: ISweepLeases;
  readonly intervalMs: number;
  readonly logger: Pick<Logger, 'info' | 'warn' | 'debug'>;
  readonly now?: () => Date;
}

// One pass under the lease; false when another process holds it.
export async function transcriptSweepPass(
  options: Omit<TranscriptSweepOptions, 'intervalMs'>,
  holder: string,
): Promise<boolean> {
  if (!(await options.leases.acquire(TRANSCRIPT_SWEEP_LEASE_KEY, holder, LEASE_MS))) return false;
  try {
    await sweepTranscripts(options.copy, (options.now ?? (() => new Date()))());
  } finally {
    await options.leases.release(TRANSCRIPT_SWEEP_LEASE_KEY, holder);
  }
  return true;
}

export function startTranscriptSweep(options: TranscriptSweepOptions): () => void {
  const { intervalMs, logger } = options;
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'transcript.sweep.disabled');
    return () => {
      /* no-op */
    };
  }
  const holder = randomUUID();
  const sweep = startSweep({
    name: 'transcripts',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      transcriptSweepPass(options, holder).catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'transcript.sweep.failed');
      }),
  });
  logger.info({ intervalMs }, 'transcript.sweep.started');
  return () => {
    sweep.stop();
  };
}
