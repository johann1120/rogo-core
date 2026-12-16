// architecture-review Phase 5 — the retry decision lives on the error.
//
// The system activities run under an unbounded retry policy, so an error
// that repeating cannot fix has to say so itself. `withActivity` is the one
// place that says it: every `DomainError` thrown through it surfaces as an
// ApplicationFailure with `nonRetryable: true`; everything else passes
// through and is retried. The subclass list is discovered, not typed out —
// the next domain error someone adds is covered the moment it extends
// `DomainError`.

import { ApplicationFailure } from '@temporalio/common';
import { describe, expect, it } from 'vitest';
import { withActivity } from '../../../src/change-requests/infrastructure/temporal/activities/_correlation.js';
import { correlationStore } from '../../../src/logger.js';
import * as errors from '../../../src/shared/core/domain/errors.js';
import { DomainError } from '../../../src/shared/core/domain/errors.js';

type ErrorCtor = new (...args: string[]) => Error;

function isDomainErrorSubclass(value: unknown): value is ErrorCtor {
  return (
    typeof value === 'function' &&
    value !== DomainError &&
    (value as { prototype: unknown }).prototype instanceof DomainError
  );
}

const DOMAIN_ERRORS = Object.values(errors as Record<string, unknown>).filter(
  isDomainErrorSubclass,
);

describe('withActivity', () => {
  it('discovers the DomainError subclasses errors.ts exports', () => {
    expect(DOMAIN_ERRORS.map((ctor) => ctor.name).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'AgentCannotWorkActivityError',
      'ChangeRequestNotFoundError',
      'EventLogOrphanError',
      'IndependenceViolationError',
      'InvalidPhaseTransitionError',
      'InvalidStateTransitionError',
      'NoAgentAssignedError',
      'PhaseNotFoundError',
      'TicketSlotOccupiedError',
      'UnknownActivityError',
    ]);
  });

  it.each(
    DOMAIN_ERRORS.map((ctor) => [ctor.name, ctor] as const),
  )('%s surfaces as a non-retryable ApplicationFailure typed by its name', async (_name, Ctor) => {
    // Every domain error takes string args; extras are ignored.
    const thrown = new Ctor('a', 'b');
    expect(thrown).toBeInstanceOf(DomainError);
    expect(thrown.name).toBe(Ctor.name);

    let caught: unknown;
    try {
      await withActivity('corr-1', () => Promise.reject(thrown));
    } catch (e: unknown) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(ApplicationFailure);
    const failure = caught as ApplicationFailure;
    expect(failure.nonRetryable).toBe(true);
    expect(failure.type).toBe(Ctor.name);
    expect(failure.message).toBe(thrown.message);
    expect(failure.cause).toBe(thrown);
  });

  it('passes a plain Error through unchanged (retried by the policy)', async () => {
    const plain = new Error('redis blip');
    await expect(withActivity('corr-1', () => Promise.reject(plain))).rejects.toBe(plain);
  });

  it('returns the body result', async () => {
    await expect(withActivity('corr-1', () => Promise.resolve(42))).resolves.toBe(42);
  });

  it('enters the correlation frame for the body', async () => {
    expect(correlationStore.getStore()).toBeUndefined();
    const seen = await withActivity('corr-frame', () =>
      Promise.resolve(correlationStore.getStore()),
    );
    expect(seen?.correlationId).toBe('corr-frame');
    expect(seen?.requestId).toBe('corr-frame');
    expect(correlationStore.getStore()).toBeUndefined();
  });
});
