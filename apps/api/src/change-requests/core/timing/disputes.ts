// Disputes per step for `pnpm cr:timing` (design-review-convergence 7.9): what each review's
// stored output attested — how many obligations it attested, which it disputed — and how many of
// its submits the gate refused for a blocking finding off the list. Read from the record's
// `outputData` (its attestations, `upstreamConformance`, through the contract reader, in either
// layout) and `submitRejections` (`codes`); pure. A record that attests nothing has none (null),
// so a doer's row prints nothing.

import { readReviewerVerdict } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

export interface StepDisputes {
  attested: number;
  // The obligation ids it disputed (the document id on an attestation from before the ledger).
  disputed: string[];
  // Submits refused with `blocking_finding_off_list` or `blocking_finding_not_disputed`.
  offListRefusals: number;
}

const OFF_LIST_CODES = new Set(['blocking_finding_off_list', 'blocking_finding_not_disputed']);

function textAt(row: Record<string, unknown>, key: string): string | null {
  const value = new Map(Object.entries(row)).get(key);
  return typeof value === 'string' && value !== '' ? value : null;
}

function offListRefusalsOf(submitRejections: unknown): number {
  if (!Array.isArray(submitRejections)) return 0;
  return submitRejections.filter((rejection) => {
    if (!isRecord(rejection)) return false;
    const codes = rejection['codes'];
    return Array.isArray(codes) && codes.some((code) => OFF_LIST_CODES.has(code as string));
  }).length;
}

/** A review's attestations and refused off-list findings; null for a record that attests nothing. */
export function stepDisputesOf(
  outputData: unknown,
  submitRejections: unknown,
): StepDisputes | null {
  const offListRefusals = offListRefusalsOf(submitRejections);
  // The rows the gate stamped; the reader's fallback to the payload's own is not an attestation.
  const verdict = readReviewerVerdict(outputData);
  const rows =
    verdict.read.upstreamConformanceSource === 'stamped'
      ? verdict.attestations.upstreamConformance
      : undefined;
  if (rows === undefined) {
    return offListRefusals === 0 ? null : { attested: 0, disputed: [], offListRefusals };
  }
  const attestations = rows.filter(isRecord);
  const disputed = attestations
    .filter((row) => row.assessment === 'disputed')
    .flatMap((row) => {
      const id = textAt(row, 'obligationId') ?? textAt(row, 'documentId');
      return id === null ? [] : [id];
    });
  return { attested: attestations.length, disputed: [...new Set(disputed)], offListRefusals };
}

interface DisputedRow {
  disputes?: StepDisputes | null;
  seeded: boolean;
}

/**
 * The `DISPUTES` block: one line per review that attested, its label from the caller. Empty when
 * no step attested anything.
 */
export function disputeLines<T extends DisputedRow>(
  rows: readonly T[],
  labelOf: (row: T) => string,
): string[] {
  const reviewing = rows.flatMap((row) =>
    row.disputes === null || row.disputes === undefined || row.seeded
      ? []
      : [{ row, disputes: row.disputes }],
  );
  if (reviewing.length === 0) return [];
  const width = Math.max(30, ...reviewing.map(({ row }) => labelOf(row).length + 2));
  const total = reviewing.reduce((n, { disputes }) => n + disputes.disputed.length, 0);
  return [
    '',
    `DISPUTES (attested · disputed · refused off-list) — ${String(total)} disputed across ${String(reviewing.length)} review steps`,
    ...reviewing.map(({ row, disputes }) => {
      const ids = disputes.disputed.length === 0 ? '' : `  ${disputes.disputed.join(', ')}`;
      return (
        `  ${labelOf(row).padEnd(width)}` +
        `${String(disputes.attested).padStart(4)} ${String(disputes.disputed.length).padStart(4)} ` +
        `${String(disputes.offListRefusals).padStart(4)}${ids}`
      );
    }),
  ];
}
