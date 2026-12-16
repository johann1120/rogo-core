// Obligation levels (design-review-convergence Phase 7, 7.11; verified-review-cycle 4.5) — still
// one list: every obligation carries a level, defaulting to its document's, and a checklist item,
// convention or constraint may set its own with a tag right after its marker (`1. [must] …`,
// `3. [judgement] …`, `4. [non-blocking] …`). The level is in the item's digest, so re-levelling
// an item is a visible change.
//
//   must          blocking documents                    — a dispute sends the work back
//   judgement     a tag, or frontmatter `level`         — a dispute sends the work back only
//                                                         through a finding with a checkable
//                                                         `toHold`
//   explain       advisory documents; a rule's should   — a dispute needs an answer
//   non-blocking  a tag, or frontmatter `level`         — answered; a dispute is a note
//   guideline     info documents, and every draft one   — listed; nothing owed
//
// What each level means at every gate is `OBLIGATION_LEVELS`' (`@rogo/api-schemas`). A document's
// frontmatter `level` (`judgement` | `non-blocking`) is the level of its untagged items — a rule's
// statement, an empty list's `#1` — in place of the one severity and modality give.
//
// A draft document binds nothing (the safe bootstrap, `effectiveSeverity`), so its items are
// guidelines whatever their tags or its `level` say.

import type { CompiledDocument, ObligationLevel } from '@rogo/api-schemas';
import { OBLIGATION_LEVELS } from '@rogo/api-schemas';

export type LevelSource = Pick<CompiledDocument, 'kind' | 'status' | 'severity' | 'modality'> &
  Partial<Pick<CompiledDocument, 'level'>>;

export function isObligationLevel(value: string): value is ObligationLevel {
  return (OBLIGATION_LEVELS as readonly string[]).includes(value);
}

/** The level an untagged item of this document carries. */
export function documentLevel(doc: LevelSource): ObligationLevel {
  if (doc.status === 'draft') return 'guideline';
  if (doc.level !== undefined) return doc.level;
  if (doc.severity === 'info') return 'guideline';
  // Modality is meaningful on a rule only (the lint warns it is ignored anywhere else).
  if (doc.kind === 'rule' && (doc.modality === 'should' || doc.modality === 'should_not')) {
    return 'explain';
  }
  if (doc.severity === 'blocking') return 'must';
  return 'explain';
}

/** An item's level: its tag where it names a level, else its document's; a draft's always guideline. */
export function itemLevel(doc: LevelSource, tag: string | null): ObligationLevel {
  if (doc.status === 'draft') return 'guideline';
  if (tag !== null && isObligationLevel(tag)) return tag;
  return documentLevel(doc);
}

// One producer's list, as an attestation context carries it.
interface ListedProducer {
  readonly activityType: string;
  readonly ledger?: {
    readonly obligations: readonly { id: string; level: ObligationLevel }[];
  } | null;
}

/**
 * The level of the obligation a finding names, read off the producers' lists a reviewer attests:
 * on the producer it names (`activityType`), else on the one list carrying the id — or on several
 * that agree on its level. Null when no list carries it, or the lists carrying it disagree and the
 * finding names no producer (the ledger rule asks it to name one).
 */
export function obligationLevelOn(
  producers: readonly ListedProducer[],
  obligationId: string,
  activityType?: string,
): ObligationLevel | null {
  const levels = new Set<ObligationLevel>();
  for (const producer of producers) {
    if (activityType !== undefined && producer.activityType !== activityType) continue;
    const found = producer.ledger?.obligations.find((obligation) => obligation.id === obligationId);
    if (found !== undefined) levels.add(found.level);
  }
  const [only] = levels;
  return levels.size === 1 && only !== undefined ? only : null;
}
