// The run audit sweeper's timer (_plans/cr-retro/run-audit-service.md, 3.4): one pass every
// RUN_AUDIT_SWEEP_INTERVAL_MS (2 minutes), unref'd, in the api. Several api processes may run it;
// the store's lease row lets one pass run at a time. 0 disables it. Each tick runs under its own
// `run_audit.sweep` span (CR-17) — the set and the pass's counts, ERROR on a throw — through the
// shared tracer, a no-op when tracing is off.

import { SpanStatusCode } from '@opentelemetry/api';
import type { Logger } from 'pino';

import { getTracer } from '../../../../platform/infrastructure/otel/tracer.js';
import { noteSweepFailure, startSweep } from '../../../../run-context.js';
import { CURRENT_AUDIT_SET } from '../../../core/run-audit/check-sets.js';
import type { RunAuditSweeper, SweepResult } from '../../../core/run-audit/RunAuditSweeper.js';

// One tick under its span: the pass's counts as attributes, ERROR and the exception on a throw,
// the span always ended. A tick that found the lease held reports no counts.
export function tracedTick(
  sweeper: Pick<RunAuditSweeper, 'tick'> & Partial<Pick<RunAuditSweeper, 'setName'>>,
): Promise<SweepResult | null> {
  return getTracer().startActiveSpan('run_audit.sweep', async (span) => {
    span.setAttribute('rogo.run_audit.set', sweeper.setName ?? CURRENT_AUDIT_SET);
    try {
      const result = await sweeper.tick();
      if (result !== null) {
        span.setAttributes({
          'rogo.run_audit.taken': result.taken,
          'rogo.run_audit.audited': result.audited,
          'rogo.run_audit.failed': result.failed,
          'rogo.run_audit.reannounced': result.reannounced,
        });
      }
      return result;
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.recordException(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      span.end();
    }
  });
}

export function startRunAuditSweep(
  sweeper: Pick<RunAuditSweeper, 'tick'> & Partial<Pick<RunAuditSweeper, 'setName'>>,
  intervalMs: number,
  logger: Logger,
): () => void {
  if (intervalMs <= 0) {
    logger.info({ intervalMs }, 'run_audit.sweep.disabled');
    return () => {
      /* no-op */
    };
  }
  const sweep = startSweep({
    name: 'run_audit',
    intervalMs,
    initial: false,
    overlap: 'skip',
    shutdown: 'drain',
    work: () =>
      tracedTick(sweeper)
        .then((result) => {
          if (result !== null && result.failed > 0) noteSweepFailure();
          return result;
        })
        .catch((error: unknown) => {
          noteSweepFailure();
          logger.warn({ err: error }, 'run_audit.sweep.failed');
        }),
  });
  logger.info({ intervalMs }, 'run_audit.sweep.started');
  return () => {
    sweep.stop();
  };
}
