// The failure-log interceptor (_plans/failure-logging-and-diagnosis.md, 2.4 and 2.5): every
// activity attempt runs inside its correlation frame, a failed attempt is logged with its cause,
// and the attempt's serialized input and result are measured.
//
// 2.4 — the correlation frame. `_correlation.ts` opens the frame INSIDE the activity function,
// so a catch outside it (the SDK's, the audit interceptor's) ran with no correlation id. Here the
// frame wraps the whole `next(input)` and its catch, taken from the input's `correlationId` the
// same way the activities take it. On a throw: one `activity.attempt.failed` warn carrying
// `describeTemporalFailure` (the inner message, failure kind, type, retryability), the error
// itself under `err` (pino serializes the stack and cause chain), the activity, the attempt, the
// CR and the attempt's record id — then the error is rethrown unchanged. The SDK's own
// "Activity failed" warn stays; the read tools show each attempt once.
//
// 2.5 — payload sizes, counted the way the default payload converter counts them (the worker
// sets no data converter): each argument's `toPayload(...).data` byte length, summed, and the
// result's. `activity.payload.size` at debug; above 512 KB at warn; above 1.5 MB (Temporal
// rejects 2 MB) at error, naming the largest top-level fields. An oversized RESULT does not throw
// here — the SDK encodes it after this returns and the server rejects the completion later — so
// this line (and the core logger's completion rejection) is what records it. A failure to measure
// is logged and never changes the attempt's outcome.
//
// Adds no workflow commands and no workflow modules: the replay corpus is untouched.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { Context as ActivityContext } from '@temporalio/activity';
import { defaultPayloadConverter } from '@temporalio/common';
import type {
  ActivityExecuteInput,
  ActivityInboundCallsInterceptor,
  Next,
  WorkerInterceptors,
} from '@temporalio/worker';
import type pino from 'pino';

import { getLogger } from '../../../logger.js';
import { withRunContext } from '../../../run-context.js';
import { activityRecordIdOf } from './auditInterceptor.js';
import { describeTemporalFailure } from './describe-temporal-failure.js';
import { changeRequestIdOf } from './temporal-runtime-logger.js';

export const PAYLOAD_WARN_BYTES = 512 * 1024;
export const PAYLOAD_ERROR_BYTES = 1.5 * 1024 * 1024;
// How many of the largest top-level fields a warn or error line names.
const LARGEST_FIELDS = 3;

type Direction = 'input' | 'result';

interface FieldSize {
  field: string;
  bytes: number;
}

// The serialized size of one value, as the default payload converter encodes it.
function payloadBytes(value: unknown): number {
  return defaultPayloadConverter.toPayload(value).data?.byteLength ?? 0;
}

// The largest top-level fields of the values measured: an object argument's own keys
// (prefixed with its position when there is more than one argument), anything else as itself.
// Only computed above the warn threshold — it serializes each field again.
function largestFields(values: readonly unknown[], label: string): FieldSize[] {
  const sizes: FieldSize[] = [];
  values.forEach((value, index) => {
    const prefix = values.length > 1 ? `${label}[${String(index)}].` : '';
    if (isRecord(value)) {
      for (const [key, field] of Object.entries(value)) {
        if (field === undefined) continue;
        sizes.push({ field: `${prefix}${key}`, bytes: payloadBytes(field) });
      }
    } else {
      sizes.push({
        field: values.length > 1 ? `${label}[${String(index)}]` : label,
        bytes: payloadBytes(value),
      });
    }
  });
  return sizes.toSorted((a, b) => b.bytes - a.bytes).slice(0, LARGEST_FIELDS);
}

interface AttemptIdentity {
  activityType: string;
  // The step's own activity (`design_triage`) when the input names one — `activityType` is the
  // Temporal function (`executeActivityFn`), which says which call but not which step.
  stepActivityType?: string;
  attempt: number;
  changeRequestId?: string;
  activityRecordId?: string;
}

function stringField(arg: unknown, key: string): string | undefined {
  if (!isRecord(arg)) return undefined;
  const value: unknown = Reflect.get(arg, key);
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export class FailureLogActivityInboundInterceptor implements ActivityInboundCallsInterceptor {
  constructor(
    private readonly ctx: ActivityContext,
    // Resolved per line, inside the frame, so the line carries the frame's correlation id.
    private readonly logger: () => pino.Logger = getLogger,
    private readonly measure: (value: unknown) => number = payloadBytes,
  ) {}

  execute(
    input: ActivityExecuteInput,
    next: Next<ActivityInboundCallsInterceptor, 'execute'>,
  ): Promise<unknown> {
    const correlationId = stringField(input.args[0], 'correlationId');
    const identity = this.identityOf(input.args[0]);
    const run = (): Promise<unknown> => this.attempt(input, next, identity);
    // Nothing to name the attempt by: no frame, as before (a fresh correlation would be a new
    // Loki stream per attempt).
    if (correlationId === undefined && identity.changeRequestId === undefined) return run();
    // The attempt's frame (run-logging 0.3): every line inside it — the activity body's, every
    // adapter's — carries the change request, the step's record and the step's type.
    return withRunContext(
      {
        ...(correlationId !== undefined && { correlationId }),
        ...(identity.changeRequestId !== undefined && {
          changeRequestId: identity.changeRequestId,
        }),
        ...(identity.activityRecordId !== undefined && {
          activityRecordId: identity.activityRecordId,
        }),
        ...(identity.stepActivityType !== undefined && {
          stepActivityType: identity.stepActivityType,
        }),
      },
      run,
    );
  }

  private async attempt(
    input: ActivityExecuteInput,
    next: Next<ActivityInboundCallsInterceptor, 'execute'>,
    identity: AttemptIdentity,
  ): Promise<unknown> {
    this.report(identity, 'input', input.args);
    let result: unknown;
    try {
      result = await next(input);
    } catch (error) {
      this.logFailure(identity, error);
      throw error;
    }
    this.report(identity, 'result', [result]);
    return result;
  }

  private identityOf(arg: unknown): AttemptIdentity {
    const { info } = this.ctx;
    // An activity whose input names no change request still runs in a CR's workflow (`cr-<id>`).
    const changeRequestId =
      stringField(arg, 'changeRequestId') ?? changeRequestIdOf(info.workflowExecution?.workflowId);
    const stepActivityType = stringField(arg, 'activityType');
    let activityRecordId: string | undefined;
    try {
      activityRecordId = activityRecordIdOf(info, arg) ?? undefined;
    } catch (error) {
      // An identity that cannot be derived leaves the field off; it never fails the work.
      this.logger().debug({ err: error }, 'activity.identity.record_id_unknown');
    }
    return {
      activityType: info.activityType,
      ...(stepActivityType !== undefined && { stepActivityType }),
      attempt: info.attempt,
      ...(changeRequestId !== undefined && { changeRequestId }),
      ...(activityRecordId !== undefined && { activityRecordId }),
    };
  }

  private logFailure(identity: AttemptIdentity, error: unknown): void {
    try {
      this.logger().warn(
        { ...describeTemporalFailure(error), err: error, ...identity },
        'activity.attempt.failed',
      );
    } catch {
      // silent-catch-ok: the logger itself threw — the line is a witness, never a participant,
      // and the original error is what is rethrown
    }
  }

  private report(
    identity: AttemptIdentity,
    direction: Direction,
    values: readonly unknown[],
  ): void {
    try {
      const bytes = values.reduce<number>((sum, value) => sum + this.measure(value), 0);
      const fields = { ...identity, direction, bytes };
      if (bytes > PAYLOAD_ERROR_BYTES) {
        this.logger().error(
          {
            ...fields,
            limitBytes: PAYLOAD_ERROR_BYTES,
            largestFields: largestFields(values, direction),
          },
          'activity.payload.size',
        );
      } else if (bytes > PAYLOAD_WARN_BYTES) {
        this.logger().warn(
          {
            ...fields,
            limitBytes: PAYLOAD_WARN_BYTES,
            largestFields: largestFields(values, direction),
          },
          'activity.payload.size',
        );
      } else {
        this.logger().debug(fields, 'activity.payload.size');
      }
    } catch (error) {
      try {
        this.logger().warn(
          { ...identity, direction, err: error },
          'activity.payload.measure_failed',
        );
      } catch {
        // silent-catch-ok: the logger itself threw — nothing about the measurement may change
        // the attempt's outcome
      }
    }
  }
}

/** The worker's failure-log interceptors — activity inbound only. */
export function failureLogWorkerInterceptors(): Required<Pick<WorkerInterceptors, 'activity'>> {
  return { activity: [(ctx) => ({ inbound: new FailureLogActivityInboundInterceptor(ctx) })] };
}
