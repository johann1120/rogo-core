import type { FindingResponse } from '@rogo/api-schemas';
import { responsesIn } from './finding-responses.js';
// The closed rows (verified-review-cycle 5.5, principle 3: "the reviewer sees the diff, confirms
// what was asked"). From round 2 on, a reviewer whose last verdict sent findings back answers each
// of them on the revised work — one row per finding, `closed` with the places that show the work
// now holds what its `toHold` asked, or `not_closed`.
//
//   owed      the reviewer failed entries (`failed-list.ts`, source `reviewer`) THIS reviewer type
//             raised that reached the doer: on the `inputData.failedList` of every doer delivery
//             of the gate after the reviewer's last verdict — the revises that answered it. Each
//             row is the entry's concern (`concern-key.ts`: producer, obligation, target — else the
//             file a per-file entry is for), so two defects under one obligation on two parts are
//             two rows, and an entry repeated (two revises before the reviewer ran again) is one.
//             A doer delivery handed no failed list (a redo's opening) is no revise: the rows
//             before it lapse.
//             None for round 1, for a reviewer that never judged at this gate, and for one whose
//             last verdict sent nothing back.
//   answered  the reviewer payload's `closedRows` (`@rogo/api-schemas` `closedRowsShape`), read
//             through its adapter's `closedRowsOf` — the adapter declaring it is what binds a
//             reviewer to them (the design, detailed design, plan and code reviews; never the
//             final review, whose findings are on the whole change request).
//
// The rule that judges the answer is the review protocol's (`rule.ts`, `closedRowFindings`): every
// owed row answered, no id that is not owed, `closed` with at least one place.
//
// PURE: read from the gate's deliveries (`deliveries.ts`).

import type { ClosedRow } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import { closedRowIdNames } from './closed-row-read.js';

import { concernKeyOfEntry } from './concern-key.js';
import type { GateDelivery, ReviewerRef } from './deliveries.js';
import { roundsOf } from './deliveries.js';
import type { FailedEntry } from './failed-list.js';
import { failedEntryId } from './failed-list.js';
import { validFindingOrigin } from './finding-projection.js';

// One finding the reviewer owes a row for.
export interface OwedClosedRow {
  response?: FindingResponse;
  origin?: Extract<FailedEntry, { source: 'reviewer' }>['origin'];
  // The row's id: the entry's concern key.
  id: string;
  // The failed entry's id, as the doer's `fixes` named it.
  entryId: string;
  producer: string;
  obligationId: string | null;
  // The part of the reviewed delivery its finding targets; else the file a per-file entry is for.
  target: string | null;
  toHold: string | null;
  // The reviewer's reason for the dispute.
  reason: string;
  anchor: string | null;
  // The reviewer delivery that raised it, and its round.
  raisedBy: { recordId: string; round: number };
}

// The reviewer's last verdict at the gate and the doer deliveries since it, as the run sees them.
export interface LastVerdictView<TDelivery extends GateDelivery = GateDelivery> {
  // The reviewer's last delivery in a round before this one.
  last: { delivery: TDelivery; index: number; round: number };
  // The doer delivery it judged; null when none came before it.
  judged: { delivery: TDelivery; index: number; round: number } | null;
  // The doer deliveries after it, in finish order.
  since: { delivery: TDelivery; index: number; round: number }[];
}

/**
 * The reviewer type's last verdict before `round` and the doer deliveries around it; null when it
 * never delivered at this gate before this round.
 */
export function lastVerdictViewOf<TDelivery extends GateDelivery>(
  deliveries: readonly TDelivery[],
  run: ReviewerRef,
  round: number,
): LastVerdictView<TDelivery> | null {
  const rounds = roundsOf(deliveries.map((delivery) => delivery.entry));
  const indexed = deliveries.map((delivery, index) => ({
    delivery,
    index,
    round: rounds.at(index) ?? 1,
  }));
  const last = indexed.findLast(
    (d) =>
      d.delivery.entry.side === 'reviewer' &&
      d.delivery.entry.author.activityType === run.activityType &&
      d.round < round,
  );
  if (last === undefined) return null;
  const doers = indexed.filter((d) => d.delivery.entry.side === 'doer');
  return {
    last,
    judged: doers.findLast((d) => d.index < last.index) ?? null,
    since: doers.filter((d) => d.index > last.index),
  };
}

/**
 * The rows a reviewer owes on this run, in the order the doer was handed the entries; null where
 * none can be owed (round 1, a reviewer that never judged at this gate) — `[]` where its last
 * verdict sent nothing back.
 */
export function owedClosedRowsOf(
  deliveries: readonly GateDelivery[],
  run: ReviewerRef,
  round: number,
): OwedClosedRow[] | null {
  if (round < 2) return null;
  const view = lastVerdictViewOf(deliveries, run, round);
  if (view === null) return null;
  const rows = new Map<string, OwedClosedRow>();
  const sourceOf = reviewSources(deliveries, run, view.last);
  for (const doer of view.since) {
    const entries = handedEntriesOf(doer.delivery.record.inputData);
    if (entries.length === 0) clearLegacyRows(rows);
    const responses = new Map(
      responsesIn(doer.delivery.record.outputData).map((response) => [response.id, response]),
    );
    for (const [index, entry] of entries.entries()) {
      if (!isOwedEntry(entry, run)) continue;
      const id = owedId(entry, rows);
      if (id === null) continue;
      const source = sourceOf(entry, doer.index);
      const row = owedRowOf(entry, failedEntryId(entry, index), id, source);
      const response = responses.get(id);
      rows.set(id, withResponse(row, response));
    }
  }
  return [...rows.values()];
}

function clearLegacyRows(rows: Map<string, OwedClosedRow>): void {
  for (const [id, row] of rows) if (row.origin === undefined) rows.delete(id);
}

function reviewSources(
  deliveries: readonly GateDelivery[],
  run: ReviewerRef,
  legacy: LastVerdictView['last'],
) {
  const rounds = roundsOf(deliveries.map((delivery) => delivery.entry));
  const sources = new Map(
    deliveries.flatMap((delivery, index) =>
      delivery.entry.side === 'reviewer' && delivery.entry.author.activityType === run.activityType
        ? [[delivery.record.id, { delivery, index, round: rounds.at(index) ?? 1 }] as const]
        : [],
    ),
  );
  return (entry: Extract<FailedEntry, { source: 'reviewer' }>, before: number) => {
    if (entry.origin === undefined) return legacy;
    const source = sources.get(entry.origin.recordId);
    if (source === undefined || source.index >= before || !validFindingOrigin(entry))
      throw new Error('Finding handoff has no matching accepted review');
    return source;
  };
}

// The failed list a doer's run was handed (`inputData.failedList`), entry by entry — read here,
// not through `revise-run.ts`, so the adapter's types can name this module's.
function handedEntriesOf(inputData: Readonly<Record<string, unknown>> | null): readonly unknown[] {
  const list: unknown =
    inputData === null
      ? undefined
      : (Object.getOwnPropertyDescriptor(inputData, 'failedList')?.value as unknown);
  return Array.isArray(list) ? list : [];
}

function isReviewerEntry(entry: unknown): entry is Extract<FailedEntry, { source: 'reviewer' }> {
  return (
    isRecord(entry) &&
    entry['source'] === 'reviewer' &&
    typeof entry['reviewer'] === 'string' &&
    typeof entry['producer'] === 'string' &&
    typeof entry['obligationId'] === 'string' &&
    typeof entry['reason'] === 'string'
  );
}

function owedRowOf(
  entry: Extract<FailedEntry, { source: 'reviewer' }>,
  entryId: string,
  id: string,
  last: LastVerdictView['last'],
): OwedClosedRow {
  return {
    id,
    entryId,
    ...(entry.origin !== undefined && { origin: entry.origin }),
    producer: entry.producer,
    obligationId: entry.obligationId,
    target: entry.target ?? entry.file ?? null,
    toHold: entry.toHold,
    reason: entry.problem ?? entry.reason,
    anchor: entry.anchor,
    raisedBy: { recordId: last.delivery.record.id, round: last.round },
  };
}

/**
 * The Null reviewers' rows (the hermetic path): every owed finding `closed`, its evidence the part
 * it targets — the canned reviewer approves from round 2 on, so what it sent back is fixed. `{}`
 * when nothing is owed.
 */
export function cannedClosedRowsOf(protocol: { owedRows?: readonly OwedClosedRow[] } | undefined): {
  closedRows?: (ClosedRow & { status: 'closed' })[];
} {
  const owed = protocol?.owedRows ?? [];
  if (owed.length === 0) return {};
  return {
    closedRows: owed.map((row) => ({
      id: row.id,
      status: 'closed' as const,
      evidence: [row.target ?? row.anchor ?? `${row.producer}:${row.obligationId ?? row.id}`],
    })),
  };
}

// ── the answer ───────────────────────────────────────────────────────────────

// Read off the payload by the bundle-safe reader the workflow's convergence rule shares (8.1).
export { closedRowsIn } from './closed-row-read.js';

/**
 * Whether a row's id names an owed row: exactly, or as its readable form — the concern key with
 * its components decoded (`detailed_design:dd#3@claim k3`), which a model may write back.
 */
export function owedRowFor(id: string, owed: readonly OwedClosedRow[]): OwedClosedRow | undefined {
  const trimmed = id.trim();
  return (
    owed.find((row) => row.id === id) ??
    owed.find((row) => row.origin === undefined && closedRowIdNames(trimmed, row.id))
  );
}

function withResponse(row: OwedClosedRow, response?: FindingResponse) {
  return response === undefined ? row : { ...row, response };
}

function isOwedEntry(
  entry: unknown,
  run: ReviewerRef,
): entry is Extract<FailedEntry, { source: 'reviewer' }> {
  return isReviewerEntry(entry) && entry.reviewer === run.activityType;
}

function owedId(
  entry: Extract<FailedEntry, { source: 'reviewer' }>,
  rows: Map<string, OwedClosedRow>,
) {
  const id = concernKeyOfEntry(entry);
  return id !== null && entry.origin === undefined && rows.has(id) ? null : id;
}
