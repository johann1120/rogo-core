// The typed failure classification and retry_step's bound
// (_plans/change-request-agent-interface.md, 3.2): every named source, and what may be repeated
// alone.

import { describe, expect, it } from 'vitest';
import {
  AUTO_RETRY_CAP,
  classifyFailure,
  type FailureFacts,
  failureClassOf,
  type RetryCandidate,
  retryableFailure,
} from '../../../src/change-requests/core/domain/failure-class.js';

const thrown = (over: Partial<Extract<FailureFacts, { at: 'thrown' }>> = {}): FailureFacts => ({
  at: 'thrown',
  errorName: 'Error',
  message: 'boom',
  cancelled: false,
  providerUnavailable: null,
  runErrorClass: 'unknown',
  resultShape: false,
  ...over,
});

describe('classifyFailure', () => {
  describe('a thrown error', () => {
    it.each([
      'rate_limited',
      'unreachable',
      'server_error',
      'timeout',
    ] as const)('a provider that failed over (%s) is infrastructure', (errorClass) => {
      expect(classifyFailure(thrown({ runErrorClass: errorClass }))).toEqual({
        kind: 'infrastructure',
        source: 'provider_error',
        detail: errorClass,
      });
    });

    it.each([
      'exhausted',
      'bad_request',
      'auth',
    ] as const)('a provider class the next try would repeat (%s) is unknown, still named', (errorClass) => {
      expect(classifyFailure(thrown({ runErrorClass: errorClass }))).toEqual({
        kind: 'unknown',
        source: 'provider_error',
        detail: errorClass,
      });
    });

    it('a provider not answering before the step started is infrastructure', () => {
      expect(classifyFailure(thrown({ providerUnavailable: 'unreachable' }))).toEqual({
        kind: 'infrastructure',
        source: 'provider_unavailable',
        detail: 'unreachable',
      });
    });

    it('an unavailable provider on a class that would repeat is unknown', () => {
      expect(classifyFailure(thrown({ providerUnavailable: 'auth' }))).toEqual({
        kind: 'unknown',
        source: 'provider_unavailable',
        detail: 'auth',
      });
    });

    it('a push that dropped its connection is infrastructure', () => {
      expect(
        classifyFailure(
          thrown({ message: 'fatal: unable to access: gnutls_handshake() failed: TLS' }),
        ),
      ).toEqual({ kind: 'infrastructure', source: 'git_transient', detail: 'push' });
    });

    it('GitHub commit_refs transaction failure is infrastructure even when rejected', () => {
      expect(
        classifyFailure(
          thrown({
            message:
              'remote: fatal error in commit_refs\n ! [remote rejected] branch -> branch (failure)',
          }),
        ),
      ).toEqual({ kind: 'infrastructure', source: 'git_transient', detail: 'push' });
    });

    it('a rejected push is not transient', () => {
      expect(
        classifyFailure(thrown({ message: '! [rejected] main -> main (non-fast-forward)' })),
      ).toEqual({ kind: 'unknown', source: 'thrown', detail: 'Error' });
    });

    it('a result the executor cannot record is validation', () => {
      expect(classifyFailure(thrown({ resultShape: true, errorName: 'ResultShapeError' }))).toEqual(
        { kind: 'validation', source: 'result_shape', detail: 'ResultShapeError' },
      );
    });

    it('a cancel is never repeated alone, whatever else the chain says', () => {
      expect(classifyFailure(thrown({ cancelled: true, runErrorClass: 'timeout' }))).toEqual({
        kind: 'unknown',
        source: 'cancelled',
        detail: 'cancelled',
      });
    });

    it('anything else is unknown, named by the error', () => {
      expect(classifyFailure(thrown({ errorName: 'AgentCannotWorkActivityError' }))).toEqual({
        kind: 'unknown',
        source: 'thrown',
        detail: 'AgentCannotWorkActivityError',
      });
    });
  });

  describe('a failed or blocked result', () => {
    it.each(['max_turns', 'budget'])('a ceiling (%s) is the model’s', (reason) => {
      expect(classifyFailure({ at: 'agent_result', status: 'failed', reason })).toEqual({
        kind: 'model',
        source: 'ceiling',
        detail: reason,
      });
    });

    it('no submit is the model’s', () => {
      expect(
        classifyFailure({ at: 'agent_result', status: 'failed', reason: 'no_submit' }),
      ).toEqual({ kind: 'model', source: 'no_submit', detail: 'no_submit' });
    });

    // one-citation-reader-and-shared-helpers 1.4: the host stopped a run whose accepted payload kept
    // drawing the same finding — returned, not thrown, so it is the doer's, not a check's.
    it('no progress is the model’s', () => {
      expect(
        classifyFailure({ at: 'agent_result', status: 'failed', reason: 'no_progress' }),
      ).toEqual({ kind: 'model', source: 'no_progress', detail: 'no_progress' });
    });

    it('every submit refused is validation', () => {
      expect(
        classifyFailure({ at: 'agent_result', status: 'failed', reason: 'rejected_submits' }),
      ).toEqual({ kind: 'validation', source: 'submit_rejected', detail: 'rejected_submits' });
    });

    it('a repeated refusal of inherited content is a gate defect, separately from the rejection cap', () => {
      expect(
        classifyFailure({ at: 'agent_result', status: 'failed', reason: 'gate_defect' }),
      ).toEqual({
        kind: 'validation',
        source: 'gate_defect',
        detail: 'gate_defect',
      });
    });

    it('a result that says nothing more is unknown, named by its status', () => {
      expect(classifyFailure({ at: 'agent_result', status: 'blocked', reason: null })).toEqual({
        kind: 'unknown',
        source: 'agent_result',
        detail: 'blocked',
      });
    });
  });

  describe('a delivery after the record closed', () => {
    it('a dropped push is infrastructure', () => {
      expect(classifyFailure({ at: 'post_run', reason: 'push: Connection reset by peer' })).toEqual(
        { kind: 'infrastructure', source: 'git_transient', detail: 'push' },
      );
    });

    it('anything else is delivery', () => {
      expect(classifyFailure({ at: 'post_run', reason: 'ENOSPC: no space left' })).toEqual({
        kind: 'delivery',
        source: 'post_run_delivery',
        detail: 'delivery',
      });
    });
  });
});

describe('failureClassOf', () => {
  it('reads a stored class back', () => {
    const value = { kind: 'model', source: 'ceiling', detail: 'max_turns' };
    expect(failureClassOf(value)).toEqual(value);
  });

  it('is null for no class and for one that does not parse', () => {
    expect(failureClassOf(null)).toBeNull();
    expect(failureClassOf()).toBeNull();
    expect(failureClassOf({ kind: 'weather', source: 'thrown', detail: 'x' })).toBeNull();
  });
});

describe('retryableFailure', () => {
  const infra: RetryCandidate = {
    id: 'rec-1',
    status: 'failed',
    failureClass: { kind: 'infrastructure', source: 'provider_error', detail: 'timeout' },
  };
  const bound = { latestRecordIdOfStep: 'rec-1', automaticRepeats: 0 };

  it('the cap is two automatic repeats per failed attempt', () => {
    expect(AUTO_RETRY_CAP).toBe(2);
  });

  it('an infrastructure failure on the step’s latest record, under the cap, is retryable', () => {
    expect(retryableFailure(infra, bound)).toEqual({ retryable: true });
    expect(retryableFailure(infra, { ...bound, automaticRepeats: 1 })).toEqual({
      retryable: true,
    });
  });

  it('a delivery failure on a record that kept the agent’s status counts as failed', () => {
    expect(
      retryableFailure(
        {
          id: 'rec-1',
          status: 'success',
          deliveryError: 'post-run: early EOF',
          failureClass: { kind: 'infrastructure', source: 'git_transient', detail: 'push' },
        },
        bound,
      ),
    ).toEqual({ retryable: true });
  });

  it('the cap reached needs approval', () => {
    expect(retryableFailure(infra, { ...bound, automaticRepeats: AUTO_RETRY_CAP })).toEqual({
      retryable: false,
      reason: 'cap_reached',
    });
    expect(retryableFailure(infra, { ...bound, automaticRepeats: 1, cap: 1 })).toEqual({
      retryable: false,
      reason: 'cap_reached',
    });
  });

  it('a record a later attempt superseded is not the one to repeat', () => {
    expect(retryableFailure(infra, { ...bound, latestRecordIdOfStep: 'rec-2' })).toEqual({
      retryable: false,
      reason: 'superseded',
    });
  });

  it('a record that did not fail is not retried', () => {
    expect(retryableFailure({ ...infra, status: 'success' }, bound)).toEqual({
      retryable: false,
      reason: 'not_failed',
    });
  });

  it('an unclassified failure needs approval', () => {
    expect(retryableFailure({ ...infra, failureClass: null }, bound)).toEqual({
      retryable: false,
      reason: 'unclassified',
    });
  });

  it.each([
    'model',
    'validation',
    'delivery',
    'unknown',
  ] as const)('a %s failure needs approval', (kind) => {
    expect(
      retryableFailure({ ...infra, failureClass: { kind, source: 'thrown', detail: 'x' } }, bound),
    ).toEqual({ retryable: false, reason: 'not_infrastructure' });
  });
});
