// The `rogo-run-recorder` consumer (_plans/cr-retro/run-analysis-service.md, 4.5): captures an
// attempt as soon as it completes, notes a CR's identity when its first step starts, and seals a
// CR's run when its workflow ends — that run's final record, one per generation
// (_plans/one-redo-always-available.md 1.8) — then relays the sealed notice. It only makes
// recording fast — the sweeper makes it complete — so every failure is logged and the message
// acked.

import type {
  CrActivityCompletedData,
  WorkflowEvent,
} from '../../../../change-requests/core/domain/workflow.js';
import { crLogger } from '../../../../logger.js';
import type { IEventConsumer } from '../../../../shared/infrastructure/events/IEventConsumer.js';
import type { RunRecorder, SealTarget } from '../../../core/run-record/RunRecorder.js';
import { relayOutbox, type SweepDeps } from '../../../core/run-record/sweep.js';

const ENDED = new Set(['cr.workflow.completed', 'cr.workflow.failed', 'cr.workflow.cancelled']);
// `waiting` is a step handed to a person: the verdict projection marks it capture-ready later,
// and the sweeper takes it.
const CAPTURED = new Set(['success', 'failed', 'blocked']);

export class RunRecorderConsumer implements IEventConsumer {
  constructor(
    private readonly recorder: Pick<RunRecorder, 'captureAttempt' | 'seal' | 'noteIdentity'>,
    private readonly relay: Pick<SweepDeps, 'outbox' | 'publish' | 'logger'>,
  ) {}

  async consume(event: WorkflowEvent): Promise<void> {
    try {
      await this.handle(event);
    } catch (error) {
      crLogger(event.changeRequestId, { type: event.type }).warn(
        { err: error, eventId: event.eventId },
        'run_record.consumer.failed',
      );
    }
  }

  private async handle(event: WorkflowEvent): Promise<void> {
    if (event.type === 'cr.activity.started') {
      await this.recorder.noteIdentity(event.changeRequestId);
      return;
    }
    if (event.type === 'cr.activity.completed') {
      const data = event.data as unknown as CrActivityCompletedData;
      if (CAPTURED.has(data.status)) await this.recorder.captureAttempt(data.activityRecordId);
      return;
    }
    if (ENDED.has(event.type)) {
      const sealed = await this.recorder.seal(event.changeRequestId, sealTargetOf(event));
      if (sealed.status === 'sealed') await relayOutbox(this.relay);
    }
  }
}

const DIGITS = /^\d+$/;

// The generation an ending event's id names, or undefined when it names none:
//  - the workflow's own ending event: `cr:<crId>:generation:<g>:seq:<s>:terminal` (v9);
//  - the older scheme: `cr-<id>:<seq>` for a first run, `cr-<id>~g<n>:<seq>` for a restarted one
//    (`domain/workflow-generation.ts`).
export function generationOfEventId(id: string): number | undefined {
  const fields = id.split(':');
  if (fields[0] === 'cr' && fields[2] === 'generation' && fields[4] === 'seq') {
    const generation = fields[3] ?? '';
    return DIGITS.test(generation) ? Number(generation) : undefined;
  }
  const [scope = '', seq = '', ...rest] = fields;
  if (!scope.startsWith('cr-') || rest.length > 0 || !DIGITS.test(seq)) return undefined;
  const marker = scope.indexOf('~g');
  if (marker === -1) return 0;
  const generation = scope.slice(marker + 2);
  return DIGITS.test(generation) ? Number(generation) : undefined;
}

// The run an ending event is of (_plans/one-redo-always-available.md 1.8): its generation, read
// from the id the workflow gave it; the run `recover_cr` cancelled, when it names one; how and
// when it ended. A generation the id does not carry is the CR's current one.
export function sealTargetOf(event: WorkflowEvent): SealTarget {
  const id = event.eventId ?? '';
  const generation = generationOfEventId(id);
  const runId = event.data['recoveredRunId'];
  const endedAt = new Date(event.occurredAt);
  return {
    ...(generation !== undefined && Number.isSafeInteger(generation) && { generation }),
    ...(typeof runId === 'string' && runId !== '' && { runId }),
    outcome: event.type.slice('cr.workflow.'.length),
    ...(!Number.isNaN(endedAt.getTime()) && { endedAt }),
  };
}
