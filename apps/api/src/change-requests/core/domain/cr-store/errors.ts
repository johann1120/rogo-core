// What a CR store write is refused with (one-cr-store 3.1), for the port's callers and for code
// that may not import a port (Temporal activities read the classes here).

import type { CrView } from '@rogo/api-schemas';

// What a read of a change request's document answers (the port's `CrRead`).
interface CrReadOf {
  readonly view: CrView;
  readonly generation: number;
  readonly version: number;
}

export class CrStoreMissingError extends Error {
  constructor(readonly crId: string) {
    super(`change request ${crId} has no CR store row`);
    this.name = 'CrStoreMissingError';
  }
}

// Final: the writer belongs to another generation. Never retried.
export class CrGenerationMismatchError extends Error {
  constructor(
    readonly crId: string,
    readonly expected: number,
    readonly current: number,
  ) {
    super(
      `change request ${crId} is at generation ${String(current)}, not ${String(expected)}: the write is refused`,
    );
    this.name = 'CrGenerationMismatchError';
  }
}

// The attempt is no longer the exact CR-owned output the caller prepared its amendment from.
export class CrAttemptWriteConflictError extends Error {
  constructor(
    readonly crId: string,
    readonly attemptId: string,
  ) {
    super(
      `attempt ${attemptId} is not the current output of change request ${crId}: the write is refused`,
    );
    this.name = 'CrAttemptWriteConflictError';
  }
}

// The operation id was applied with another change.
export class CrReceiptConflictError extends Error {
  constructor(
    readonly crId: string,
    readonly opId: string,
  ) {
    super(`operation ${opId} on change request ${crId} was applied with a different change`);
    this.name = 'CrReceiptConflictError';
  }
}

// The caller read an older version: it re-validates against `current` and applies again.
export class CrStaleVersionError extends Error {
  constructor(
    readonly crId: string,
    readonly expected: number,
    readonly current: CrReadOf,
  ) {
    super(
      `change request ${crId} is at version ${String(current.version)}, not ${String(expected)}`,
    );
    this.name = 'CrStaleVersionError';
  }
}
