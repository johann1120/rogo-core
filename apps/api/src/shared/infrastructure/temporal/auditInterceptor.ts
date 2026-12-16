// The audit interceptor (audit-pipeline Phase 2): brackets every Temporal
// activity attempt with `activity.started` before the function and
// `activity.finished` in `finally`, so a throw is a `failed` row rather than a
// missing one. It is what tells the record an unattended step ran at all.
//
// The record id comes from the Temporal identity (`activityRecordIdFor`) —
// never from the arguments — so it is the id the executor persists, on every
// attempt. The CR-level fields come from `args[0]` when it carries them
// (`ExecuteActivityInput` does); a CR-less activity is still recorded.
//
// Listed AFTER the OTel activity interceptor in the worker, so it runs inside
// the activity span and the emitter sees the trace id. It adds no workflow
// commands and no workflow modules: the replay corpus is untouched.
//
// The emitter never throws by contract; the try/catch here is the second
// belt — nothing about the record may fail the work.
//
// A failed attempt's row also says what failed (failure-logging-and-diagnosis 2.4): the
// ApplicationFailure type, `nonRetryable`, and the inner message capped at
// FAILURE_MESSAGE_MAX_CHARS. The full message, chain and stack are logged, not audited.
//
// It reports what an attempt CONSUMED (tokens, money, which model answered)
// without knowing what an agent is: the executor leaves those numbers on
// `ActivityCostSlate` and this picks them up by record id. Inverted on
// purpose — see that file's header for why the interceptor must not read
// them off `next(input)`'s return value.

import { truncate } from '@rogo/api-schemas/primitives';
import { type AuditSubject, FAILURE_MESSAGE_MAX_CHARS } from '@rogo/audit-events';
import type { Context as ActivityContext } from '@temporalio/activity';
import type {
  ActivityExecuteInput,
  ActivityInboundCallsInterceptor,
  Next,
  WorkerInterceptors,
} from '@temporalio/worker';
import {
  executionEpochOfArg,
  generationOfArg,
} from '../../../change-requests/core/domain/workflow-generation.js';
import { takeActivityCost } from '../../../change-requests/core/ports/ActivityCostSlate.port.js';
import {
  activityRecordIdFor,
  allocatedActivityRecordId,
} from '../../../change-requests/infrastructure/temporal/activity-record-id.js';
import { getLogger } from '../../../logger.js';
import { auditPanelOf } from '../../../platform/core/audit/panel.js';
import {
  getAuditEmitter,
  type IAuditEmitter,
} from '../../../platform/core/ports/AuditEmitter.port.js';
import { describeTemporalFailure } from './describe-temporal-failure.js';

export class AuditActivityInboundInterceptor implements ActivityInboundCallsInterceptor {
  constructor(
    private readonly ctx: ActivityContext,
    // Resolved per call, not at construction: the worker builds the factory
    // before the ports are wired, and a test registers its fake first.
    private readonly emitter: () => IAuditEmitter = getAuditEmitter,
    private readonly now: () => number = Date.now,
  ) {}

  async execute(
    input: ActivityExecuteInput,
    next: Next<ActivityInboundCallsInterceptor, 'execute'>,
  ): Promise<unknown> {
    const { info } = this.ctx;
    const workflow = info.workflowExecution;
    // No workflow identity → no record id to join on. Nothing to record.
    // A restarted run's generation rides on the first argument (`workflow-generation.ts`).
    const activityRecordId = activityRecordIdOf(info, input.args[0]);
    if (workflow === undefined || activityRecordId === null) return next(input);

    const facts = factsOf(input.args[0]);
    const subject: AuditSubject = { activityRecordId, ...facts.subject };
    const startedAt = this.now();
    this.emit({
      type: 'activity.started',
      subject,
      ...(facts.correlationId !== undefined && { correlationId: facts.correlationId }),
      payload: {
        temporal: {
          workflowId: workflow.workflowId,
          runId: workflow.runId,
          activityId: info.activityId,
          attempt: info.attempt,
        },
        activityFn: info.activityType,
      },
    });

    let status: 'ok' | 'failed' = 'ok';
    let errorType: string | undefined;
    let failure: FailureFacts = {};
    try {
      return await next(input);
    } catch (error) {
      status = 'failed';
      errorType = errorTypeOf(error);
      failure = failureFactsOf(error);
      throw error;
    } finally {
      // What the attempt consumed, if anything did. The executor left it on
      // the slate on its way out; an activity with no model behind it
      // (`setCrStatusFn`, `publish-event`) leaves nothing and reports
      // nothing. Read here rather than dug out of `next()`'s opaque return —
      // this file stays ignorant of what an agent is.
      const cost = takeActivityCost(activityRecordId);
      this.emit({
        type: 'activity.finished',
        subject,
        ...(facts.correlationId !== undefined && { correlationId: facts.correlationId }),
        payload: {
          status,
          ...(errorType !== undefined && { errorType }),
          ...failure,
          durationMs: Math.max(0, this.now() - startedAt),
          attempt: info.attempt,
          ...cost,
        },
      });
    }
  }

  private emit(event: Parameters<IAuditEmitter['emit']>[0]): void {
    try {
      this.emitter().emit(event);
    } catch (error) {
      // The record is a witness, never a participant: the attempt goes on, the line says why.
      getLogger().warn({ err: error, type: event.type }, 'audit.activity.emit_failed');
    }
  }
}

// The CR-level facts an activity input may carry. Read, never trusted for
// identity: the record id is derived above. A panel run's input carries its
// place on the panel (`ExecuteActivityInput.panel`, review-panels 3.1): a
// member's role and key, the consolidator's role (5.3).
function factsOf(arg: unknown): {
  subject: Pick<AuditSubject, 'changeRequestId' | 'activityType' | 'phaseId' | 'panel'>;
  correlationId?: string;
} {
  if (typeof arg !== 'object' || arg === null) return { subject: {} };
  const record = arg as Partial<
    Record<'changeRequestId' | 'activityType' | 'phaseId' | 'correlationId' | 'panel', unknown>
  >;
  const changeRequestId = nonEmpty(record.changeRequestId);
  const activityType = nonEmpty(record.activityType);
  const phaseId = nonEmpty(record.phaseId);
  const correlationId = nonEmpty(record.correlationId);
  const panel = auditPanelOf(record.panel);
  return {
    subject: {
      ...(changeRequestId !== undefined && { changeRequestId }),
      ...(activityType !== undefined && { activityType }),
      ...(phaseId !== undefined && { phaseId }),
      ...(panel !== undefined && { panel }),
    },
    ...(correlationId !== undefined && { correlationId }),
  };
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

// The record id of this attempt: the workflow-allocated one when the input carries it, else the
// one derived from the Temporal identity (a restarted run's generation rides on the first
// argument, `workflow-generation.ts`). Null without a workflow identity. Shared with the
// failure-log interceptor so both name the same record.
export function activityRecordIdOf(info: ActivityContext['info'], arg: unknown): string | null {
  return (
    allocatedActivityRecordId(arg) ??
    activityRecordIdFor(info, generationOfArg(arg), executionEpochOfArg(arg))
  );
}

interface FailureFacts {
  failureType?: string;
  nonRetryable?: boolean;
  failureMessage?: string;
}

// What the audit row says about a failed attempt beyond the error's class: the
// ApplicationFailure type, whether Temporal will retry it, and the inner message, capped (a
// message may carry data; the full text, chain and stack stay in `activity.attempt.failed`).
function failureFactsOf(error: unknown): FailureFacts {
  try {
    const failure = describeTemporalFailure(error);
    const message = truncate(failure.message, FAILURE_MESSAGE_MAX_CHARS);
    return {
      ...(failure.applicationType !== undefined && { failureType: failure.applicationType }),
      ...(failure.nonRetryable !== undefined && { nonRetryable: failure.nonRetryable }),
      ...(message !== '' && { failureMessage: message }),
    };
  } catch (error) {
    getLogger().debug({ err: error }, 'audit.activity.failure_undescribed');
    return {};
  }
}

function errorTypeOf(error: unknown): string {
  if (error instanceof Error) return error.constructor.name || 'Error';
  return typeof error;
}

/** The worker's audit interceptors — activity inbound only. */
export function auditWorkerInterceptors(): Required<Pick<WorkerInterceptors, 'activity'>> {
  return { activity: [(ctx) => ({ inbound: new AuditActivityInboundInterceptor(ctx) })] };
}
