// The work signal watch's consumers and its sweep's timer (_plans/work-tracking-agent-interface.md,
// 4.2). Two consumer groups feed the work signals (`core/agent-interface/signals.ts`):
//
// - `rogo-work-signal-watch` on `rogo:work-signals`, which every work-item write already signals
//   (`signalWorkItem`; a link, an unlink, a status move, an edit, and since 4.2 `recordPlan`): a
//   second group beside the Dashboard's `in-flight` and the Dispatcher's `dispatch`;
// - `rogo-work-signal-events` on `rogo:events`, for `cr.workflow.completed|failed|cancelled` and
//   `cr.state.changed`: a work item's change request ending or moving.
//
// Both groups are created at `$`: what happened before they existed is the sweep's.
//
// `consume` and `signal` never throw: a message the loop sees fail stays pending forever. A
// failure is logged and the message acked; the sweep is the backstop.

import type { Logger } from 'pino';

import type { WorkflowEvent } from '../../../change-requests/core/domain/workflow.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { WorkSignalStreamMessage, WorkSignals } from '../../core/agent-interface/signals.js';

const ROGO = Viewer.rogo('an event consumer reacts for Rogo');

export class WorkSignalWatchConsumer {
  constructor(
    private readonly signals: Pick<WorkSignals, 'onEvent' | 'onWorkSignal'>,
    private readonly logger: Pick<Logger, 'warn'>,
  ) {}

  // One event off `rogo:events`.
  async consume(event: WorkflowEvent): Promise<void> {
    try {
      await this.signals.onEvent(event, ROGO);
    } catch (error) {
      // work-tracking may not import the logger (depcruise): the injected one is the boot
      // logger, so the event's identity, its correlation included, goes on the line by hand.
      this.logger.warn(
        {
          err: error,
          type: event.type,
          changeRequestId: event.changeRequestId,
          correlationId: event.correlationId,
          eventId: event.eventId,
        },
        'work_signals.consumer.failed',
      );
    }
  }

  // One message off `rogo:work-signals`.
  async signal(message: WorkSignalStreamMessage): Promise<void> {
    try {
      await this.signals.onWorkSignal(message, ROGO);
    } catch (error) {
      this.logger.warn(
        { err: error, customerId: message.customerId, subject: message.subject },
        'work_signals.consumer.failed',
      );
    }
  }
}

// The sweep's timer: one pass every `intervalMs`, unref'd, never two at once in this process (the
// lease keeps a pass to one process). 0 turns it off.
export function startWorkSignalSweep(
  signals: Pick<WorkSignals, 'sweep'>,
  intervalMs: number,
  logger: Pick<Logger, 'info' | 'warn'>,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'work_signals.sweep.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'work_signals',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      signals.sweep(ROGO).catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'work_signals.sweep.failed');
      }),
  });
  logger.info({ intervalMs }, 'work_signals.sweep.started');
  return () => {
    sweep.stop();
  };
}
