// What every headless harness run says about itself (_plans/run-logging/run-logging-and-error-handling.md,
// Area 3): the frame a run's lines are written in, and the per-tool-call and per-submit lines both
// runners write alike. The ids are never added to a line by hand: a run enters `withRunContext`
// with `runFrameOf(params)` and the logger's mixin writes them on every line inside it — the
// runner's own, and every line written by code the run calls.

import type { Logger } from 'pino';

import { correlationStore } from '../../../../logger.js';
import type { RunIds } from '../../../../run-context.js';
import { failureEvidence } from '../../../../shared/core/domain/failure-evidence.js';
import type { RunParams } from '../../../core/ports/HeadlessAgentRunner.port.js';

// The run's frame: its harness, who it is — its identity (a judge's or a draft's, run-logging
// 2.10), else its decision context — and its own correlation only when no frame is open. An id
// neither names is left out, so an outer frame's (the executor's step frame) stands.
export function runFrameOf(params: RunParams, harness: string): RunIds {
  const context = params.decisionContext;
  const identity = params.identity;
  return {
    harness,
    ...(correlationStore.getStore() === undefined &&
      params.correlationId !== undefined && { correlationId: params.correlationId }),
    ...defined('changeRequestId', identity?.changeRequestId ?? context?.changeRequestId),
    ...defined('activityRecordId', identity?.activityRecordId ?? context?.activityRecordId),
    ...defined('stepActivityType', identity?.stepActivityType),
    ...defined('stepAttempt', identity?.stepAttempt),
  };
}

function defined<K extends string, V>(key: K, value: V | null | undefined): Partial<Record<K, V>> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

// The bytes a tool call's input takes, as JSON.
export function inputBytesOf(input: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(input ?? null), 'utf8');
  } catch {
    // silent-catch-ok: a circular input cannot be measured; -1 on the line says so rather than
    // failing the fold.
    return -1;
  }
}

// How a submit's refusal is kept on its line: the gate's own message, bounded and scrubbed.
const REFUSAL_MAX_CHARS = 2048;

export interface ToolCallEnded {
  readonly toolUseId: string;
  readonly tool: string;
  readonly inputBytes: number;
  readonly failed: boolean;
  readonly durationMs: number | null;
  readonly resultBytes: number | null;
}

// `harness.run.tool` — debug: the detail of how a run worked, one line per finished tool call.
export function logToolEnded(
  logger: Pick<Logger, 'debug'>,
  fields: Record<string, unknown>,
  call: ToolCallEnded,
): void {
  logger.debug(
    {
      ...fields,
      toolUseId: call.toolUseId,
      tool: call.tool,
      inputBytes: call.inputBytes,
      outcome: call.failed ? 'error' : 'ok',
      durationMs: call.durationMs,
      resultBytes: call.resultBytes,
    },
    'harness.run.tool',
  );
}

export interface SubmitSeen {
  readonly submitTool: string;
  readonly accepted: boolean;
  // Consecutive refusals so far, this one included; 0 after an accepted submit.
  readonly rejectedStreak: number;
  // Every submit of the run so far, this one included.
  readonly submits: number;
  // What the gate answered a refused submit.
  readonly result: string | null | undefined;
}

// `harness.run.submit` — info when the gate accepted the deliverable, warn when it refused it,
// with the refusal's bounded text: what the caller sent was refused (the contract's levels).
export function logSubmit(
  logger: Pick<Logger, 'info' | 'warn'>,
  fields: Record<string, unknown>,
  submit: SubmitSeen,
): void {
  const line = {
    ...fields,
    submitTool: submit.submitTool,
    accepted: submit.accepted,
    rejectedStreak: submit.rejectedStreak,
    submits: submit.submits,
  };
  if (submit.accepted) {
    logger.info(line, 'harness.run.submit');
    return;
  }
  const refusal = failureEvidence(submit.result, REFUSAL_MAX_CHARS);
  logger.warn({ ...line, ...(refusal !== undefined && { refusal }) }, 'harness.run.submit');
}
