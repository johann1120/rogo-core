// The bot hook dispatcher's timer (_plans/cr-retro/improvement-bot.md, 2.4): one pass every
// BOT_HOOK_DISPATCH_MS (5 s), unref'd, in the api. Several api processes may run it; the store's
// lease row lets one pass run at a time. 0 disables it.

import type { Logger } from 'pino';

import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import type { BotHookDispatcher } from '../../../core/bot-hooks/Dispatcher.js';

export function startBotHookDispatch(
  dispatcher: Pick<BotHookDispatcher, 'tick'>,
  intervalMs: number,
  logger: Logger,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'bot_hooks.dispatch.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'bot_hooks_dispatch',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      dispatcher.tick().catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'bot_hooks.dispatch.failed');
      }),
  });
  logger.info({ intervalMs }, 'bot_hooks.dispatch.started');
  return () => {
    sweep.stop();
  };
}
