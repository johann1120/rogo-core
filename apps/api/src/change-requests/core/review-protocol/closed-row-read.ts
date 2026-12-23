// Reading a reviewer's closed rows (verified-review-cycle 5.5) off a stored payload, and telling
// which concern a row's id names. Its own module so the gate cycle in the Temporal workflow can
// read them (8.1's convergence rule, `convergence.ts`) without `closed-rows.ts`'s delivery reader
// and the definitions it pulls in; `closed-rows.ts` re-exports and uses both.
//
// PURE and bundle-safe: wire values and the primitives' `isRecord` only.

import type { ClosedRow } from '@rogo/api-schemas';
import { CLOSED_ROW_STATUSES } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

/**
 * The `closedRows` a reviewer payload carries, read loosely row by row (a stored payload, a web
 * reader): a row without a string id or a known status is left out; `evidence` keeps its strings.
 */
export function closedRowsIn(payload: unknown): ClosedRow[] {
  if (!isRecord(payload)) return [];
  const rows = Object.getOwnPropertyDescriptor(payload, 'closedRows')?.value as unknown;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown): ClosedRow[] => {
    if (!isRecord(row)) return [];
    const { id, status, evidence, note } = row;
    if (typeof id !== 'string' || !isStatus(status)) return [];
    return [
      {
        id,
        status,
        evidence: Array.isArray(evidence)
          ? evidence.filter((place): place is string => typeof place === 'string')
          : [],
        ...(typeof note === 'string' && { note }),
      },
    ];
  });
}

function isStatus(value: unknown): value is ClosedRow['status'] {
  return (
    value === 'accepted_dispute' || (CLOSED_ROW_STATUSES as readonly unknown[]).includes(value)
  );
}

/**
 * Whether a closed row's id names the concern key `key`: exactly, or as its readable form — the
 * key with its components decoded (`detailed_design:dd#3@claim k3`), which a model may write back.
 */
export function closedRowIdNames(id: string, key: string): boolean {
  const trimmed = id.trim();
  return trimmed === key || trimmed === readableIdOf(key);
}

// A concern key with each component decoded; the key itself when one does not decode.
function readableIdOf(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    // silent-catch-ok: a key whose components do not decode has no readable form but itself.
    return id;
  }
}
