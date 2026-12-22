// The `rogo-agent-signals` consumer and the sweep's timer (_plans/change-request-agent-interface.md,
// 5.1, 5.7). The consumer hands every event to the agent signals (`core/agent-interface/signals.ts`),
// which read `cr.human.requested`, `cr.changed` with reason `ticket.opened`, `cr.blocked`,
// `cr.gate.max_cycles` and `cr.workflow.completed|failed|cancelled` and pass over the rest — the
// `cr.signal.*` they publish themselves among them. The group is created at `$`: a cause from
// before it existed is the sweep's.
//
// `consume` never throws: a message the loop sees fail stays pending forever. A failure is logged
// and the message acked; the sweep, once a minute, is the backstop.

import type { Logger } from 'pino';

import { crLogger } from '../../../logger.js';
import { noteSweepFailure, startSweep } from '../../../run-context.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { IEventConsumer } from '../../../shared/infrastructure/events/IEventConsumer.js';
import type { AgentSignals } from '../../core/agent-interface/signals.js';
import type { WorkflowEvent } from '../../core/domain/workflow.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

export class AgentSignalConsumer implements IEventConsumer {
  constructor(private readonly signals: Pick<AgentSignals, 'onEvent'>) {}

  async consume(event: WorkflowEvent): Promise<void> {
    try {
      await this.signals.onEvent(event, ROGO);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, eventId: event.eventId },
        'agent_signals.consumer.failed',
      );
    }
  }
}

// The sweep's timer: one pass every `intervalMs`, unref'd, never two at once in this process (the
// outbox's lock keeps the relay to one across processes). 0 turns it off.
export function startAgentSignalSweep(
  signals: Pick<AgentSignals, 'sweep'>,
  intervalMs: number,
  logger: Pick<Logger, 'info' | 'warn'>,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'agent_signals.sweep.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'agent_signals',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      signals.sweep(ROGO).catch((error: unknown) => {
        noteSweepFailure();
        logger.warn({ err: error }, 'agent_signals.sweep.failed');
      }),
  });
  logger.info({ intervalMs }, 'agent_signals.sweep.started');
  return () => {
    sweep.stop();
  };
}
