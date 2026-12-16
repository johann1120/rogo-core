// A panel's members against its consolidator, per obligation (in-session-doer-validation 11.6) —
// the data behind the comparison in `<PanelSection>`, read from the runs' stored attestations,
// never fetched.
//
// Each run's word on a producer's obligation is its `upstreamConformance` row, read the way the
// obligation ledger reads a reviewer's (`reviewerOf`). A member's dispute the consolidator
// confirmed is an overrule: the consolidator owes a disposition entry for it, with its reason
// (`kind: 'attestation'`, keyed by member, producer and obligation — `PanelRun.overruledDisputes`).
// A record stored before that entry existed has none, and the comparison says so.

import type { PanelDispositionAttestationEntry, UpstreamConformance } from '@rogo/api-schemas';

import { type PanelRun, panelMemberKey } from '../../lib/panel';
import type { ActivityRecordRow } from '../../lib/snapshotTypes';
import { type LedgerVerdict, producersAttestedBy, reviewerOf } from './obligationLedgerModel';

/** The chip a word wears (`attestationChip`): a confirm with no reason is told apart. */
export type AttestationState = 'confirmed' | 'confirmed_no_reason' | 'disputed';

export function attestationStateOf(verdict: LedgerVerdict): AttestationState {
  if (verdict.assessment === 'disputed') return 'disputed';
  return verdict.reason === undefined || verdict.reason.trim() === ''
    ? 'confirmed_no_reason'
    : 'confirmed';
}

const STATE_LABEL = new Map<AttestationState, string>([
  ['confirmed', 'confirmed'],
  ['confirmed_no_reason', 'confirmed, no reason'],
  ['disputed', 'disputed'],
]);

export function attestationStateLabel(state: AttestationState): string {
  return STATE_LABEL.get(state) ?? state;
}

export interface MemberWord {
  // The member's key (`m1`, …).
  readonly key: string;
  // Null: the member filed no row on this obligation.
  readonly verdict: LedgerVerdict | null;
}

// A member's dispute the consolidator confirmed, with the entry that accounts for it — null when
// the consolidator filed none (a record stored before the attestation entry).
export interface Overrule {
  readonly member: string;
  readonly entry: PanelDispositionAttestationEntry | null;
}

export interface ComparisonRow {
  // The obligation id (`<documentId>#<n>`), or the document id for a row stored before the ledger.
  readonly id: string;
  readonly members: readonly MemberWord[];
  // Null: the consolidator filed no row on it, or has not run.
  readonly consolidator: LedgerVerdict | null;
  readonly overrules: readonly Overrule[];
  // Some run — a member or the consolidator — disputed it.
  readonly disputed: boolean;
}

export interface ProducerComparison {
  // The activity type whose obligation list the rows are on.
  readonly producer: string;
  // Overruled member disputes first, then the other disputed rows, then the rest; each group in
  // the order the consolidator (then the members) wrote them.
  readonly rows: readonly ComparisonRow[];
}

// A row's key, as the disposition keys an attestation entry: the obligation, or the document of a
// row stored before the ledger.
function rowIdOf(row: UpstreamConformance): string {
  return row.obligationId ?? row.documentId;
}

function verdictsById(rows: readonly UpstreamConformance[]): Map<string, LedgerVerdict> {
  const verdicts = new Map<string, LedgerVerdict>();
  // The last row on an obligation is the run's word on it, as on the ledger.
  for (const row of rows) {
    verdicts.set(rowIdOf(row), { assessment: row.assessment, reason: row.reason });
  }
  return verdicts;
}

function rowsOf(record: ActivityRecordRow, producer: string): UpstreamConformance[] {
  return [...reviewerOf(record, producer, '').attestations];
}

function entryFor(
  entries: readonly PanelDispositionAttestationEntry[],
  member: string,
  producer: string,
  id: string,
): PanelDispositionAttestationEntry | null {
  return (
    entries.find((e) => e.member === member && e.producer === producer && e.obligationId === id) ??
    null
  );
}

function comparisonOf(run: PanelRun, producer: string): ProducerComparison {
  const consolidatorRows = run.consolidator === null ? [] : rowsOf(run.consolidator, producer);
  const consolidator = verdictsById(consolidatorRows);
  const members = run.members.map((record) => {
    const rows = rowsOf(record, producer);
    return { key: panelMemberKey(record) ?? 'member', rows, verdicts: verdictsById(rows) };
  });
  const ids = [
    ...new Set([...consolidatorRows, ...members.flatMap((m) => m.rows)].map((r) => rowIdOf(r))),
  ];
  const rows = ids.map((id): ComparisonRow => {
    const own = consolidator.get(id) ?? null;
    const words = members.map((m) => ({ key: m.key, verdict: m.verdicts.get(id) ?? null }));
    const overrules =
      own?.assessment === 'confirmed'
        ? words
            .filter((w) => w.verdict?.assessment === 'disputed')
            .map((w) => ({
              member: w.key,
              entry: entryFor(run.overruledDisputes, w.key, producer, id),
            }))
        : [];
    const disputed =
      own?.assessment === 'disputed' || words.some((w) => w.verdict?.assessment === 'disputed');
    return { id, members: words, consolidator: own, overrules, disputed };
  });
  const overruled = rows.filter((r) => r.overrules.length > 0);
  const otherDisputed = rows.filter((r) => r.overrules.length === 0 && r.disputed);
  const rest = rows.filter((r) => !r.disputed);
  return { producer, rows: [...overruled, ...otherDisputed, ...rest] };
}

/**
 * Every producer list the panel's runs attested — the consolidator's first, then any only a
 * member attested — each with one row per obligation any run wrote a word on. Empty when no run
 * attested anything (a contract that attests nothing, or runs stored before the ledger's rows).
 */
export function panelComparison(run: PanelRun): ProducerComparison[] {
  const runs = run.consolidator === null ? run.members : [run.consolidator, ...run.members];
  const producers = [...new Set(runs.flatMap((record) => producersAttestedBy(record)))];
  return producers
    .map((producer) => comparisonOf(run, producer))
    .filter((comparison) => comparison.rows.length > 0);
}
