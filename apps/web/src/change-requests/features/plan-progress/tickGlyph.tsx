// The checklist's glyph vocabulary — lifted from `PhaseItems`' old `TickIcon`,
// extended to the phase level. Colors live in `PLAN_TICK` (`lib/status.ts`),
// not here: this file only maps a phase's status word to one of the five tone
// buckets and renders the `<span aria-hidden>` glyph. `aria-hidden` on the
// glyph; the status word (phase) or `detail`/`sr-only` sibling (item) carries
// the meaning for a screen reader.

import { PLAN_TICK } from '@/shared/lib/status';

import type { ItemTick, PhaseStatusWord } from './types';

export type PhaseTone = 'done' | 'now' | 'blocked' | 'failed' | 'not-started';

// The five words a running phase can carry — the only bucket whose glyph
// AND row title both go accent ("amber means now"). `blocked` and `failed`
// are their own buckets (warning / destructive), never folded into this one.
const NOW_WORDS: ReadonlySet<PhaseStatusWord> = new Set([
  'building',
  'in review',
  'verifying',
  'committing',
  'waiting for you',
]);

export function phaseTone(status: PhaseStatusWord): PhaseTone {
  if (status === 'done') return 'done';
  if (status === 'failed') return 'failed';
  if (status === 'blocked') return 'blocked';
  if (NOW_WORDS.has(status)) return 'now';
  return 'not-started'; // 'not started' | 'cancelled'
}

export function PhaseTickIcon({ status }: { readonly status: PhaseStatusWord }) {
  const glyph = PLAN_TICK.phase[phaseTone(status)];
  return (
    <span aria-hidden="true" className={glyph.dot}>
      {glyph.icon}
    </span>
  );
}

export function ItemTickIcon({ tick }: { readonly tick: ItemTick }) {
  // eslint-disable-next-line security/detect-object-injection -- closed literal map
  const glyph = PLAN_TICK.item[tick];
  return (
    <span aria-hidden="true" className={glyph.dot}>
      {glyph.icon}
    </span>
  );
}

// The word an `sr-only` sibling announces for an item row with no `detail` —
// `detail` (when present) already carries the meaning, so this only fires for
// the rows that have none.
export function itemStatusWord(tick: ItemTick): string {
  if (tick === 'done') return 'done';
  if (tick === 'warning') return 'flagged';
  if (tick === 'started') return 'in progress';
  if (tick === 'skipped') return 'skipped';
  return 'pending';
}
