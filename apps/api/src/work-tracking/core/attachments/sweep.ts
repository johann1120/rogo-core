// The attachments sweep's timer (_plans/target-chat-and-attachments.md, 1.3): a file nothing links
// to for ATTACHMENT_UNREFERENCED_RETENTION_HOURS may hold customer data nobody keeps, so this is
// retention, not housekeeping. One pass at boot, then every ATTACHMENT_SWEEP_INTERVAL_MS, unref'd;
// several api processes may run it and the store's lease lets one pass run at a time. Either knob
// at 0 disables it.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { Attachments } from '../ports/Attachments.port.js';

export function startAttachmentSweep(
  attachments: Pick<Attachments, 'sweep'>,
  intervalMs: number,
  retentionHours: number,
  logger: Pick<Logger, 'info' | 'warn'>,
): () => void {
  if (intervalMs <= 0 || retentionHours <= 0) {
    logger.info({ intervalMs, retentionHours }, 'attachments.sweep.disabled');
    return () => {
      // Sweep disabled — nothing to stop.
    };
  }
  const sweep = startSweep({
    name: 'attachments',
    intervalMs,
    initial: true,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      attachments.sweep().catch((error: unknown) => {
        noteSweepFailure();
        // A failed pass never takes the process down: the next tick retries.
        logger.warn({ err: error }, 'attachments.sweep.failed');
      }),
  });
  return () => {
    sweep.stop();
  };
}
