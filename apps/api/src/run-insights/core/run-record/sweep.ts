// One pass of the run record sweeper (_plans/cr-retro/run-analysis-service.md, 4.5), and the
// sealed outbox's relay (4.7). Activity events are at-most-once, so the sweeper is what makes
// capture complete; the consumer only makes it fast. Each pass is bounded, and every write is
// idempotent, so a pass and the consumer never conflict.

import type { Logger } from 'pino';

import type {
  CrRunRecordSealedData,
  WorkflowEvent,
} from '../../../change-requests/core/domain/workflow.js';
import type { RunRecordWork } from './ports/RunRecordWork.port.js';
import type { SealedNotice, SealedOutbox } from './ports/SealedOutbox.port.js';
import type { RunRecorder } from './RunRecorder.js';

export const SWEEP_LIMITS = { identities: 100, attempts: 50, seals: 10, notices: 100 } as const;

export interface SweepDeps {
  work: RunRecordWork;
  recorder: Pick<RunRecorder, 'captureAttempt' | 'seal' | 'noteIdentity'>;
  outbox: SealedOutbox;
  publish: (event: WorkflowEvent) => Promise<void>;
  logger: Logger;
}

export interface SweepReport {
  identities: number;
  captured: number;
  sealed: number;
  relayed: number;
}

export async function sweepOnce(deps: SweepDeps): Promise<SweepReport> {
  const report: SweepReport = { identities: 0, captured: 0, sealed: 0, relayed: 0 };
  for (const changeRequestId of await deps.work.pendingIdentities(SWEEP_LIMITS.identities)) {
    if (
      await guarded(deps.logger, { changeRequestId }, () =>
        deps.recorder.noteIdentity(changeRequestId),
      )
    ) {
      report.identities += 1;
    }
  }
  for (const attempt of await deps.work.pendingAttempts(SWEEP_LIMITS.attempts)) {
    const outcome = await guarded(deps.logger, attempt, () =>
      deps.recorder.captureAttempt(attempt.activityRecordId),
    );
    if (outcome === 'captured') report.captured += 1;
  }
  for (const changeRequestId of await deps.work.pendingSeals(SWEEP_LIMITS.seals)) {
    const outcome = await guarded(deps.logger, { changeRequestId }, () =>
      deps.recorder.seal(changeRequestId),
    );
    if (outcome?.status === 'sealed') report.sealed += 1;
  }
  report.relayed = await relayOutbox(deps);
  return report;
}

// Every undelivered notice, published then marked; a failed publish stays for the next pass.
export async function relayOutbox(
  deps: Pick<SweepDeps, 'outbox' | 'publish' | 'logger'>,
): Promise<number> {
  let relayed = 0;
  for (const notice of await deps.outbox.undelivered(SWEEP_LIMITS.notices)) {
    try {
      await deps.publish(sealedEventOf(notice));
      await deps.outbox.markDelivered(notice.recordId);
      relayed += 1;
    } catch (error) {
      deps.logger.warn({ recordId: notice.recordId, err: error }, 'run_record.relay.failed');
      return relayed;
    }
  }
  return relayed;
}

export function sealedEventOf(notice: SealedNotice): WorkflowEvent {
  const data: CrRunRecordSealedData = { recordId: notice.recordId };
  return {
    type: 'cr.run_record.sealed',
    correlationId: `run-record-${notice.recordId}`,
    changeRequestId: notice.changeRequestId,
    occurredAt: notice.createdAt.toISOString(),
    data: { ...data },
    eventId: `run-record:${notice.recordId}`,
  };
}

// One item's failure is logged and the pass goes on: the next pass tries it again.
async function guarded<T>(
  logger: Logger,
  subject: object,
  work: () => Promise<T>,
): Promise<T | null> {
  try {
    return await work();
  } catch (error) {
    logger.warn({ ...subject, err: error }, 'run_record.sweep.item_failed');
    return null;
  }
}
