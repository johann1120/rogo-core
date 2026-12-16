// The target chat sweep's timer (_plans/target-chat-and-attachments.md, 3.6): a conversation idle
// for TARGET_CHAT_IDLE_MINUTES holds a session slot and a folder of a person's files, so it is
// closed. Every TARGET_CHAT_SWEEP_INTERVAL_MS, unref'd; the store's lease lets one pass run at a
// time across processes. Either knob at 0 disables it.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../run-context.js';
import type { TargetChatService } from './TargetChatService.js';

export function startTargetChatSweep(
  service: Pick<TargetChatService, 'sweep'>,
  intervalMs: number,
  idleMinutes: number,
  logger: Pick<Logger, 'info' | 'warn'>,
): () => void {
  if (intervalMs <= 0 || idleMinutes <= 0) {
    logger.info({ intervalMs, idleMinutes }, 'target_chat.sweep.disabled');
    return () => {
      // Sweep disabled — nothing to stop.
    };
  }
  const sweep = startSweep({
    name: 'target_chat',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      service.sweep().catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'target_chat.sweep.failed');
      }),
  });
  return () => {
    sweep.stop();
  };
}
