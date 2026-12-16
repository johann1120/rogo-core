// The mark of a state of work in flight (_plans/initiatives-and-epics/detailed-design-stage3.md,
// decision 3): an amber disc waits for you (and pings, unless `still`), a red
// square is stuck, an ink dot moves, a ring is queued, a grey ring is held or
// paused, a green check is done. Shape and colour both carry the state, so
// Your turn and Stuck never share one (`IN_FLIGHT_STATE` in `lib/status.ts`).
//
// Decorative (`aria-hidden`) unless `label` names it: beside words that
// already say the state it would only be said twice.

import type { InFlightState } from '@rogo/api-schemas';

import { IN_FLIGHT_STATE } from '@/shared/lib/status';
import { cn } from '@/shared/lib/utils';

export function StateMark({
  state,
  size = 'md',
  still = false,
  label,
  className,
}: {
  readonly state: InFlightState;
  /** `md` on the line; `sm` in the column, the header's stacks and chips. */
  readonly size?: 'md' | 'sm';
  /** No ping: a mark in a list of many, or a legend. */
  readonly still?: boolean;
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const look = IN_FLIGHT_STATE[state];
  const classes = cn('relative block shrink-0', size === 'sm' ? look.small : look.mark, className);
  const inside = (
    <>
      {state === 'yours' && !still ? (
        <span className="absolute inset-0 animate-ping rounded-full border-2 border-accent motion-reduce:hidden" />
      ) : null}
      {state === 'done' ? (
        <svg viewBox="0 0 16 16" className="size-2" aria-hidden="true">
          <path
            d="m3.5 8.25 3 3 6-6.5"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </>
  );
  if (label !== undefined) {
    return (
      <span
        role="img"
        aria-label={label}
        data-slot="state-mark"
        data-state={state}
        className={classes}
      >
        {inside}
      </span>
    );
  }
  return (
    <span aria-hidden="true" data-slot="state-mark" data-state={state} className={classes}>
      {inside}
    </span>
  );
}
