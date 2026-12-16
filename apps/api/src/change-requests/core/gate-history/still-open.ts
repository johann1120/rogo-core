// The "Still open from earlier rounds" block (_plans/jev/jev-pilots-implementation.md 7.3): the
// items of a gate's earlier rejections that the gate comment ledger judged NOT addressed by the
// delivery a reviewer is about to review, each above the threshold its answering model holds. Put
// in front of a reviewer from round 2 on, and only once `gate_comment_addressed` acts — built and
// left off, so with the switch off no run ever sees it and the section is today's.
//
// It lists only what was judged: an item not listed was not judged still open, which is not the
// same as judged addressed — the reviewer still checks every item. Pure.

import { andMore, oneLine } from '@rogo/api-schemas/primitives';

export interface StillOpenItem {
  // The ask, in the reviewer's words.
  readonly text: string;
  // Where it points, as the reviewer wrote it.
  readonly at: string | null;
  readonly weight: string | null;
  readonly reviewer: string;
  // Every round it was raised in, oldest first.
  readonly raisedIn: readonly number[];
  // P(not addressed), as the ledger answered it.
  readonly pOpen: number;
}

// At most this many items are listed, each cut to this many characters: the block is a closing
// block, which the section's cap never cuts.
export const STILL_OPEN_MAX_ITEMS = 20;
export const STILL_OPEN_ITEM_CHARS = 400;

function raised(item: StillOpenItem): string {
  const cycles = item.raisedIn.map(String);
  return cycles.length === 1 ? `cycle ${cycles.join('')}` : `cycles ${cycles.join(', ')}`;
}

function itemLine(item: StillOpenItem): string {
  const where = [item.weight === null ? null : `[${item.weight}]`, item.at]
    .filter((part) => part !== null)
    .join(' ');
  const lead = where === '' ? '' : `${where} — `;
  return `- ${lead}${oneLine(item.text, STILL_OPEN_ITEM_CHARS)} (raised by ${item.reviewer} in ${raised(item)}; judged still open, ${item.pOpen.toFixed(2)})`;
}

// Null with nothing to list.
export function renderStillOpen(items: readonly StillOpenItem[]): string | null {
  if (items.length === 0) return null;
  return [
    '### Still open from earlier rounds',
    'A decision model judged each item below, asked for in an earlier round, as not addressed by ' +
      'the delivery you are reviewing, with the probability it gave. It is a pointer, not a ' +
      'verdict: confirm each one in the delivery. An item not listed here was not judged still ' +
      'open, which is not the same as judged addressed — check every earlier item as usual.',
    ...andMore(
      items.map((item) => itemLine(item)),
      STILL_OPEN_MAX_ITEMS,
    ),
  ].join('\n');
}
