// A step attempt's typed failure classification (_plans/change-request-agent-interface.md, 3.2).
// The executor knows why an attempt failed at the moment it fails — a provider's error class, a
// ceiling, a refused submit, a dropped push — and nowhere else does: once the record is closed
// only `error_message` survives, and a message is not a type. So the executor names the source
// and classifies there, onto `activity_records.failure_class`, and the agent interface's policy
// (3.1) reads it: `retry_step` acts alone only on `infrastructure`.
//
// Pure: the executor turns what it holds (the thrown error, the agent's result, the post-run
// reason) into `FailureFacts` — walking cause chains is its job — and this decides. Anything not
// proven to be one of the named kinds is `unknown`, and an unknown cause is `approval`.

import type { FailureClass, FailureKind, FailureSource } from '@rogo/api-schemas';
import { failureClassSchema } from '@rogo/api-schemas';
import {
  type ErrorClass,
  FAILOVER_CLASSES,
  UNAVAILABLE_CLASSES,
} from '../../../models/core/domain/providers/errors.js';
import { WORKFLOW_AUTO_RETRY_CAP } from '../../../platform/core/domain/settings/workflow.js';
import { isTransientPushError } from './transient-push-error.js';

// What the executor knows at each of its three failure points.
export type FailureFacts =
  // The attempt threw (the executor's catch): anything from context gathering to the agent's
  // run. Each field is read off the error and its cause chain by the executor.
  | {
      at: 'thrown';
      // The thrown error's name (`Error` for a non-Error throw).
      errorName: string;
      message: string;
      // An `ActivityCancelledError` anywhere in the chain, or the signal fired.
      cancelled: boolean;
      // A `ProviderUnavailableError` in the chain: its class; null without one.
      providerUnavailable: ErrorClass | null;
      // `runFailureOf(error).errorClass` — a `HeadlessRunError`'s class; `unknown` without one.
      runErrorClass: ErrorClass;
      // The agent's result failed `assertResultShape`.
      resultShape: boolean;
    }
  // The agent returned `failed` or `blocked` (`closeRecord`): `outputData.reason` when it says
  // one (a ceiling, `no_submit` or `no_progress`, set by the structured-contract engine).
  | { at: 'agent_result'; status: 'failed' | 'blocked'; reason: string | null }
  // Delivery after the record closed failed (`postRun`): the reason without its `post-run: `.
  | { at: 'post_run'; reason: string };

// The ceilings a run stops on before it submits (`base-agent.ts` CEILINGS), less the refused
// submits, which are a validation failure rather than the model's.
const MODEL_CEILINGS: ReadonlySet<string> = new Set(['max_turns', 'budget']);

const of = (kind: FailureKind, source: FailureSource, detail: string): FailureClass => ({
  kind,
  source,
  detail,
});

export function classifyFailure(facts: FailureFacts): FailureClass {
  switch (facts.at) {
    case 'thrown': {
      return classifyThrown(facts);
    }
    case 'agent_result': {
      return classifyAgentResult(facts);
    }
    case 'post_run': {
      return isTransientPushError(facts.reason)
        ? of('infrastructure', 'git_transient', 'push')
        : of('delivery', 'post_run_delivery', 'delivery');
    }
    default: {
      facts satisfies never;
      return of('unknown', 'thrown', 'unknown');
    }
  }
}

function classifyThrown(facts: Extract<FailureFacts, { at: 'thrown' }>): FailureClass {
  // The operator stopped it: never something to repeat alone.
  if (facts.cancelled) return of('unknown', 'cancelled', 'cancelled');
  if (facts.providerUnavailable !== null) {
    const transient =
      UNAVAILABLE_CLASSES.has(facts.providerUnavailable) ||
      FAILOVER_CLASSES.has(facts.providerUnavailable);
    return of(
      transient ? 'infrastructure' : 'unknown',
      'provider_unavailable',
      facts.providerUnavailable,
    );
  }
  // A harness's own class. Only the classes a run fails over on are transient: a plan used
  // up, a refused credential or a bad request fail the same way on the next try.
  if (facts.runErrorClass !== 'unknown') {
    return of(
      FAILOVER_CLASSES.has(facts.runErrorClass) ? 'infrastructure' : 'unknown',
      'provider_error',
      facts.runErrorClass,
    );
  }
  if (facts.resultShape) return of('validation', 'result_shape', facts.errorName);
  // A push inside the attempt (a redo's reset, a delivery the attempt made itself) that dropped
  // its connection after its own retries.
  if (isTransientPushError(facts.message)) return of('infrastructure', 'git_transient', 'push');
  return of('unknown', 'thrown', facts.errorName);
}

function classifyAgentResult(facts: Extract<FailureFacts, { at: 'agent_result' }>): FailureClass {
  const reason = facts.reason;
  if (reason !== null && MODEL_CEILINGS.has(reason)) return of('model', 'ceiling', reason);
  if (reason === 'no_submit') return of('model', 'no_submit', 'no_submit');
  if (reason === 'rejected_submits') {
    return of('validation', 'submit_rejected', 'rejected_submits');
  }
  if (reason === 'gate_defect') return of('validation', 'gate_defect', 'gate_defect');
  // The host stopped the run: its accepted payload kept drawing the same finding
  // (one-citation-reader 1.4). The doer's, as a ceiling is — not a check that could not run.
  if (reason === 'no_progress') return of('model', 'no_progress', 'no_progress');
  return of('unknown', 'agent_result', facts.status);
}

// The stored column back as a type: null for a record without one (not failed, or failed before
// the column existed) and for anything that does not parse — an unreadable class is no class.
export function failureClassOf(value?: unknown): FailureClass | null {
  if (value === null || value === undefined) return null;
  const parsed = failureClassSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

// ── retry_step's bound (3.2) ────────────────────────────────────────────────

// How many times `retry_step` may repeat one failed attempt on its own, without the operator's
// approval. Two: a provider or a push that drops twice in a row on the same step is no longer a
// hiccup, and a third try is the operator's call. Counted per failed attempt — the caller counts
// the automatic repeats already made of the step since its last attempt that was not one.
export const AUTO_RETRY_CAP = WORKFLOW_AUTO_RETRY_CAP.default;

// What the retry is checked against: the record the failure names, and the step's latest record.
export interface RetryCandidate {
  // The failed record `step_failed` names.
  id: string;
  status: string;
  // Set when delivery failed after the record closed with the agent's status.
  deliveryError?: string | null;
  failureClass: FailureClass | null;
}

export interface RetryBound {
  // The id of the step's latest record: the retry is bound to the failed attempt, so a record
  // a later attempt superseded is no longer the one to repeat.
  latestRecordIdOfStep: string;
  // Automatic repeats already made of this attempt.
  automaticRepeats: number;
  cap?: number;
}

export type RetryVerdict =
  | { retryable: true }
  | {
      retryable: false;
      reason: 'not_failed' | 'superseded' | 'not_infrastructure' | 'unclassified' | 'cap_reached';
    };

// Whether `retry_step` may redo this step alone: the record is the step's latest, it failed,
// its classification is `infrastructure`, and the cap is not reached. Everything else is the
// operator's approval. It redoes only that step — the caller never rewinds to a producer or a
// reviewer gate on it.
export function retryableFailure(candidate: RetryCandidate, bound: RetryBound): RetryVerdict {
  const cap = bound.cap ?? AUTO_RETRY_CAP;
  const failed =
    candidate.status === 'failed' ||
    candidate.status === 'blocked' ||
    (candidate.deliveryError !== null && candidate.deliveryError !== undefined);
  if (!failed) return { retryable: false, reason: 'not_failed' };
  if (candidate.id !== bound.latestRecordIdOfStep)
    return { retryable: false, reason: 'superseded' };
  if (candidate.failureClass === null) return { retryable: false, reason: 'unclassified' };
  if (candidate.failureClass.kind !== 'infrastructure') {
    return { retryable: false, reason: 'not_infrastructure' };
  }
  if (bound.automaticRepeats >= cap) return { retryable: false, reason: 'cap_reached' };
  return { retryable: true };
}

export type { FailureClass, FailureKind, FailureSource } from '@rogo/api-schemas';
