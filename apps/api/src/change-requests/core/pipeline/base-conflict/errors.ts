// What the merge check refuses a step with (_plans/merge-conflict-with-main.md 1.5).

// The target branch does not merge into the change request: the merge conflict is stored, and
// the step is refused with the files named. The CR parks with the reason.
export class BaseConflictError extends Error {
  constructor(
    reason: string,
    readonly baseConflictId: string,
  ) {
    super(reason);
    this.name = 'BaseConflictError';
  }
}

// The check could not be made (the fetch failed or took too long, origin has no such branch):
// nothing is stored and nothing is asserted, and the step is refused with why. Resume checks
// again.
export class BaseUncheckedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'BaseUncheckedError';
  }
}

// ── Resolving it (_plans/merge-conflict-with-main.md Phase 4) ──────────────────────────────

// What the person acted on is no longer what is there: another merge conflict is the CR's open
// one, it was resolved or superseded, or the branch moved under it. Read it again.
export class BaseConflictChangedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'BaseConflictChangedError';
  }
}

// The change request is not parked on this merge conflict, so nothing would run on its merge.
export class NotParkedOnBaseConflictError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'NotParkedOnBaseConflictError';
  }
}

// The merge is written only once every conflict is decided (Open decision G).
export class UndecidedConflictsError extends Error {
  constructor(readonly undecided: number) {
    super(
      `${String(undecided)} ${undecided === 1 ? 'conflict is' : 'conflicts are'} not decided yet: decide every conflict, then merge.`,
    );
    this.name = 'UndecidedConflictsError';
  }
}

// A decision this conflict does not take: a text for a whole-file conflict, a text with a
// conflict-marker line left in it, an edit with no text, Approve with nothing proposed.
export class ConflictDecisionRefusedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'ConflictDecisionRefusedError';
  }
}

// Asking Claude again is for a proposal that failed; any other is queued, running or there.
export class ProposalNotFailedError extends Error {
  constructor(state: string) {
    super(`Claude's proposal is ${state}, not failed: there is nothing to ask again.`);
    this.name = 'ProposalNotFailedError';
  }
}

// The conflict the person named is not one of this merge conflict's.
export class ConflictNotFoundError extends Error {
  constructor(itemId: string) {
    super(`No conflict ${itemId} in this merge conflict.`);
    this.name = 'ConflictNotFoundError';
  }
}
