// Why no subscription link could run a step (_plans/subscription-fallback/design.md,
// D5): every link named, with the reason it was passed over. The step fails and
// the change request parks; Resume chooses again.

import { errorMessage } from '@rogo/api-schemas/primitives';

export type SkipReason =
  | 'disabled'
  | 'needs_login'
  | 'cooldown'
  | 'low_usage'
  | 'same_family_as_producer'
  | 'not_read_only'
  | 'unknown_profile'
  | 'busy';

export interface SkippedLink {
  readonly harness: string;
  readonly model: string;
  readonly reason: SkipReason;
  // The reason in words: "cooldown: exhausted until 2026-10-03T12:00Z".
  readonly detail: string;
}

export class SubscriptionsUnavailableError extends Error {
  readonly skipped: readonly SkippedLink[];
  // `all_busy`: every usable link stayed busy for the whole wait. `none_usable`:
  // no link passed the checks at all.
  readonly why: 'all_busy' | 'none_usable';

  constructor(why: 'all_busy' | 'none_usable', skipped: readonly SkippedLink[]) {
    const links = skipped.map((s) => `${s.harness}/${s.model}: ${s.detail}`).join('; ');
    super(
      why === 'all_busy'
        ? `No subscription slot came free: ${links}. Raise the subscription's max concurrent, or Resume later.`
        : `No subscription link can run this step: ${links}.`,
    );
    this.name = 'SubscriptionsUnavailableError';
    this.why = why;
    this.skipped = skipped;
  }
}

// A link failed over with too little of the attempt left to start the step
// again on the next one (D6, `MIN_RESTART_MS`): the step parks with the
// failure's own message and the link it would have moved to. Resume chooses
// again — a link cooling down for `exhausted` or `needs_login` is still passed
// over, so the run starts on the next one.
export class SubscriptionFailoverTooLateError extends Error {
  constructor(
    cause: unknown,
    readonly next: { readonly harness: string; readonly model: string },
    minutesLeft: number,
  ) {
    super(
      `${errorMessage(cause)} — not restarted on ` +
        `${next.harness}/${next.model}: ${String(Math.max(0, Math.floor(minutesLeft)))} min left ` +
        'before the attempt times out. Resume starts there.',
      { cause },
    );
    this.name = 'SubscriptionFailoverTooLateError';
  }
}

// A look-only run's copy of the worktree could not be opened, or what changed
// in it could not be read (codex-look-only-steps.md, the gate's steps 1 and 4).
// Fails closed: the step fails, no verdict is kept, and it is never a failover
// — the next link would hit the same worktree. When the run itself threw, its
// error is the cause.
export class LookOnlyCopyError extends Error {
  constructor(
    readonly stage: 'open' | 'read',
    detail: unknown,
    cause?: unknown,
  ) {
    const what = errorMessage(detail);
    super(
      stage === 'open'
        ? `Could not open a copy of the worktree for the look-only run: ${what}`
        : `Could not read what the look-only run changed in its copy of the worktree: ${what}`,
      { cause: cause ?? detail },
    );
    this.name = 'LookOnlyCopyError';
  }
}
