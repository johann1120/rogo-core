// An obligation's title, wherever the CR page shows one outside the ledger itself
// (obligation-readability Phase 3): the judge's calls, the failed list, the run audit. A record
// stamped since obligations carried a `title` has it; an older one is split from its text the
// same way the extractor stamps it (`splitObligation`). The body is the split's, or the whole text
// where the title is the document's. The ledger itself splits through the same helper.

import {
  type Obligation,
  type ObligationText,
  obligationLedgerSchema,
  splitObligation,
} from '@rogo/api-schemas';

import { doerPartsOf } from '../../lib/delivery';
import type { ActivityRecordRow, CrSnapshot } from '../../lib/snapshotTypes';

/**
 * An obligation's title (its stamped one, else split from its text) and its body. A rule's, or an
 * empty list's `#1`'s, stamped title is its document's, not a cut of its text: its whole text is
 * the body then. A record stamped while long titles were cut with `…` shows the whole sentence.
 */
export function obligationTextOf(obligation: Pick<Obligation, 'text' | 'title'>): ObligationText {
  const split = splitObligation(obligation.text);
  const stamped = obligation.title?.trim() ?? '';
  if (stamped === '' || stamped === split.title || wasCutFrom(stamped, split.title)) return split;
  return { title: stamped, body: obligation.text.trim() };
}

function wasCutFrom(stamped: string, title: string): boolean {
  return stamped.endsWith('…') && title.startsWith(stamped.slice(0, -1).trimEnd());
}

/**
 * The body to fold under a title, or null when there is none worth opening: empty, or only the
 * title again (an unlabelled one-sentence rule is its own title).
 */
export function foldedBody(title: string | null, body: string | null): string | null {
  const trimmed = body?.trim() ?? '';
  if (trimmed === '' || trimmed.replace(/[.!?]$/, '') === title?.replace(/[.!?]$/, '')) {
    return null;
  }
  return trimmed;
}

/** The obligations on a record's ledger; none when it carries no ledger that parses. */
export function ledgerObligationsOf(record: ActivityRecordRow): readonly Obligation[] {
  const parsed = obligationLedgerSchema.safeParse(
    doerPartsOf(record)?.obligations.ledger ?? undefined,
  );
  return parsed.success ? parsed.data.obligations : [];
}

/**
 * Obligation id → title over the ledgers of these records. When two records list the same id, the
 * later one's wording wins — order the records oldest (or least preferred) first.
 */
export function obligationTitlesOf(
  records: readonly ActivityRecordRow[],
): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const record of records) {
    for (const obligation of ledgerObligationsOf(record)) {
      const { title } = obligationTextOf(obligation);
      if (title !== '') titles.set(obligation.id, title);
    }
  }
  return titles;
}

/** Obligation id → title over every ledger of the CR snapshot, the CR's own records first. */
export function snapshotObligationTitles(
  snapshot: Pick<CrSnapshot, 'crActivityRecords' | 'phases'>,
): ReadonlyMap<string, string> {
  return obligationTitlesOf([
    ...snapshot.crActivityRecords,
    ...snapshot.phases.flatMap((phase) => phase.activityRecords),
  ]);
}
