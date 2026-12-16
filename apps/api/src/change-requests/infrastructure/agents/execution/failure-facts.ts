// What the executor knows about a failure, read off what it holds, for the pure classification
// (`core/domain/failure-class.ts`, _plans/change-request-agent-interface.md 3.2). Walking an
// error's cause chain is this side's job: the classification decides from plain facts.

import type { Prisma } from '@prisma/client';
import { errorMessage } from '@rogo/api-schemas/primitives';
import type { AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { runFailureOf } from '../../../../agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ProviderUnavailableError } from '../../../../models/core/domain/providers/errors.js';
import { ActivityCancelledError } from '../../../core/domain/cancellation.js';
import { classifyFailure, type FailureClass } from '../../../core/domain/failure-class.js';

// The agent's result failed the executor's shape check (`assertResultShape`): its own type, so
// the classification can tell it from any other throw.
export class ResultShapeError extends Error {
  override readonly name = 'ResultShapeError';
}

function* chainOf(error: unknown): Generator<Error> {
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    yield current;
  }
}

// The class of an attempt that threw (the executor's catch).
export function thrownFailureClass(error: unknown, aborted: boolean): FailureClass {
  const chain = [...chainOf(error)];
  const unavailable = chain.find((e) => e instanceof ProviderUnavailableError);
  return classifyFailure({
    at: 'thrown',
    errorName: error instanceof Error ? error.name : 'Error',
    message: errorMessage(error),
    cancelled: aborted || chain.some((e) => e instanceof ActivityCancelledError),
    providerUnavailable:
      unavailable instanceof ProviderUnavailableError ? unavailable.errorClass : null,
    runErrorClass: runFailureOf(error).errorClass,
    resultShape: chain.some((e) => e instanceof ResultShapeError),
  });
}

// The class of a result the agent returned failed or blocked (`closeRecord`); null for any other
// status — a success or a wait is no failure.
export function resultFailureClass(result: AgentResult): FailureClass | null {
  if (result.status !== 'failed' && result.status !== 'blocked') return null;
  // A person stepped in (04-join-any-session): nothing failed.
  if (result.steppedIn !== undefined) return null;
  const reason = (result.outputData as { reason?: unknown } | undefined)?.reason;
  return classifyFailure({
    at: 'agent_result',
    status: result.status,
    reason: typeof reason === 'string' ? reason : null,
  });
}

// The class of a delivery that failed after the record closed (`postRun`).
export function postRunFailureClass(reason: string): FailureClass {
  return classifyFailure({ at: 'post_run', reason });
}

export function failureClassJson(value: FailureClass): Prisma.InputJsonObject {
  return { kind: value.kind, source: value.source, detail: value.detail };
}
