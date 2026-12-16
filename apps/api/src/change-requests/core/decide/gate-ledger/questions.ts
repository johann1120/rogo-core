// The ledger's question (_plans/jev/jev-pilots-implementation.md 5.1), at
// `gate_comment_addressed`'s questionVersion 1 — any change to its wording or criteria bumps it in
// purposes.ts, so a report never pools two different questions:
//
//   addressed — a Noul per (item, delivery): does this delivery address this item? Not enough
//               evidence reads as no. Labelled by the gate's own verdict on the round (5.3,
//               source `outcome`): `yes` when the round passed, `no` when its rejection repeats
//               the item.
//
// Each item's question names its own state fields (`item_<key>`, `evidence_<key>`), so many items
// of one delivery share a request (`startDecideBatch`) and every row keeps its own question.

import type { DecisionState, NoulQuestion } from '../types.js';

import type { LedgerItem } from './items.js';

export const ADDRESSED = 'addressed';

export const itemField = (item: Pick<LedgerItem, 'key'>): string => `item_${item.key}`;
export const evidenceField = (item: Pick<LedgerItem, 'key'>): string => `evidence_${item.key}`;

function raisedWords(item: LedgerItem): string {
  const cycles = item.raisedIn.map(String);
  return cycles.length === 1 ? `cycle ${cycles.join('')}` : `cycles ${cycles.join(', ')}`;
}

// The item's own fields: what was asked, where, by whom and when; what the reviewer pointed at.
export function itemState(item: LedgerItem): DecisionState {
  const where = [item.weight === null ? null : `[${item.weight}]`, item.at]
    .filter((part) => part !== null)
    .join(' ');
  const lead = where === '' ? '' : `${where} — `;
  const raised = `raised by ${item.reviewer} in ${raisedWords(item)}`;
  const fields: [string, string][] = [[itemField(item), `${lead}${item.text} (${raised})`]];
  if (item.evidence !== null) fields.push([evidenceField(item), item.evidence]);
  return Object.fromEntries(fields);
}

export function addressedQuestion(item: LedgerItem): NoulQuestion {
  const evidence =
    item.evidence === null ? '' : `, pointing at what is in \`${evidenceField(item)}\``;
  return {
    id: ADDRESSED,
    kind: 'noul',
    instructions:
      `In an earlier cycle of this review gate a reviewer asked for the change in ` +
      `\`${itemField(item)}\`${evidence}. The producer has since delivered the revision in ` +
      '`gate` and the `delivery` fields. Does this revision address that item?',
    criteria: {
      yes:
        'The revision makes the change the item asks for, or answers its question, and the ' +
        'delivery fields show it.',
      no:
        'The revision does not make the change, makes only part of it, or the delivery fields ' +
        'do not show enough to tell — not enough evidence is no. The producer saying the item ' +
        'is done, without the change itself in the delivery, is not enough.',
    },
  };
}
