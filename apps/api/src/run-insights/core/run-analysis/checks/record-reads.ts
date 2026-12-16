// The record view's pure readers (moved from `run-audit/checks/reads.ts`, model-step-tools 10.5): what
// the run audit's checks and run analysis's record facts both read, so the two report the same numbers.
// What the audit checks read off a RecordView (_plans/cr-retro/run-audit-service.md, "The
// checks"): typed reads of the record's JSON rows — an activity record's attempts, its document
// delivery and conformance rows, its sessions and tickets, durations between two ISO moments.
// Pure: no clock, no I/O; parsing a timestamp the record holds is not reading the clock.
//
// A level record's parts are read through the contract reader (`@rogo/api-schemas`
// `readDoerDelivery` / `readReviewerVerdict`, plan-review-on-the-shared-doer-reviewer-base 2.6),
// never by key: `doerDeliveryOf` / `reviewerVerdictOf` read an attempt's output as either side, in
// either layout, and every check reads its parts off them. Read afresh on every call: an output
// is plain JSON, and a cache keyed on it would outlive a change to it.

import {
  type DoerDelivery,
  deliveryExtensionOf,
  deliverySideOf,
  isDeliveryLayout,
  type ReviewerVerdict,
  type RunPart,
  readDoerDelivery,
  readReviewerVerdict,
  renderSavedCompletion,
  savedCompletionOf,
} from '@rogo/api-schemas';
import { isRecord, oneLine } from '@rogo/api-schemas/primitives';

import type { AttemptView, RecordView } from './record-view.js';

// A row of the record's JSON, as the view keeps it.
export type Row = RecordView['events'][number];

export function rowOf(value: unknown): Row | null {
  return isRecord(value) ? value : null;
}

export function rowsOf(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const row = rowOf(item);
    return row === null ? [] : [row];
  });
}

function fieldOf(row: Row | null, key: string): unknown {
  return row === null ? undefined : new Map(Object.entries(row)).get(key);
}

export function textOf(row: Row | null, key: string): string | null {
  const value = fieldOf(row, key);
  return typeof value === 'string' ? value : null;
}

export function numberOf(row: Row | null, key: string): number | null {
  const value = fieldOf(row, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// A decimal column (`api_cost_usd`) travels as a string; a number is taken as it is.
export function decimalOf(row: Row | null, key: string): number | null {
  const value = fieldOf(row, key);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function childOf(row: Row | null, key: string): Row | null {
  return rowOf(fieldOf(row, key));
}

export function childrenOf(row: Row | null, key: string): Row[] {
  return rowsOf(fieldOf(row, key));
}

export function hasArray(row: Row | null, key: string): boolean {
  return Array.isArray(fieldOf(row, key));
}

// Milliseconds since the epoch of an ISO moment the record holds; null when absent or unreadable.
export function instantOf(iso: string | null): number | null {
  if (iso === null) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : at;
}

// From one ISO moment to another, never negative; null when either is missing.
export function spanMs(from: string | null, to: string | null): number | null {
  const start = instantOf(from);
  const end = instantOf(to);
  return start === null || end === null ? null : Math.max(0, end - start);
}

export function sum(values: readonly (number | null)[]): number {
  let total = 0;
  for (const value of values) total += value ?? 0;
  return total;
}

// ── a level record's parts ────────────────────────────────────────────────

/**
 * An attempt's output read as a doer's delivery. The parts both sides keep (`documentConformance`,
 * `run`) are read off it for any attempt: either side's read gives them alike.
 */
export function doerDeliveryOf(attempt: AttemptView): DoerDelivery {
  return readDoerDelivery(attempt.outputData);
}

/**
 * An attempt's output read as a reviewer's verdict. On a legacy record its payload is the stored
 * payload, else the verdict copy, else the draft's submission — the chain every review read here
 * takes, on any record.
 */
export function reviewerVerdictOf(attempt: AttemptView): ReviewerVerdict {
  return readReviewerVerdict(attempt.outputData);
}

// The rows of a part as the gate stamped them on the record; null when it stamped none. The
// reader falls back to the payload's own rows (`read.*Source: 'payload'`); the audit reads the
// stamped rows only, as it always has.
function stampedRows(
  rows: readonly unknown[],
  source: 'stamped' | 'payload' | 'none',
): Row[] | null {
  return source === 'stamped' ? rowsOf(rows) : null;
}

/** The `documentConformance` rows the gate stamped on an attempt's output; null for none. */
export function stampedConformanceOf(attempt: AttemptView): Row[] | null {
  const delivery = doerDeliveryOf(attempt);
  return stampedRows(delivery.documentConformance, delivery.read.documentConformanceSource);
}

/** The attestation rows (`upstreamConformance`) stamped on an attempt's output; null for none. */
export function stampedAttestationsOf(attempt: AttemptView): Row[] | null {
  const verdict = reviewerVerdictOf(attempt);
  return stampedRows(
    verdict.attestations.upstreamConformance,
    verdict.read.upstreamConformanceSource,
  );
}

/**
 * The payload an attempt's output carries: the contract's, else a person's structured verdict,
 * else an interactive session's submission (the reviewer read's chain, which every audit read of a
 * payload takes, a doer's too); `{}` when it carries none.
 */
export function payloadOf(attempt: AttemptView): Row {
  return reviewerVerdictOf(attempt).payload;
}

/**
 * Whether an attempt's output is a level reviewer's (inventory §7.5: the side the identity carries,
 * from the declaration): the stored identity's side, else the side its registered contract
 * declares. A record of no registered contract is a reviewer's only by the attestation rows it
 * stamped — what the audit always took as the sign; never by the side the reader would infer off a
 * legacy record, which counts a validator's `system_result` (`local_verification`'s decision) as a
 * reviewer and would move the audit's review rounds.
 */
export function isReviewerRecord(attempt: AttemptView): boolean {
  const output = attempt.outputData;
  const contractId = output?.['contractId'];
  if (isDeliveryLayout(output)) return deliverySideOf(output) === 'reviewer';
  const declared = deliveryExtensionOf(contractId)?.side;
  return declared === undefined ? stampedAttestationsOf(attempt) !== null : declared === 'reviewer';
}

/** The run's system state on an attempt's output (`run`: validation, validation record, …). */
export function runPartOf(attempt: AttemptView): RunPart {
  return doerDeliveryOf(attempt).run;
}

// ── activity records ──────────────────────────────────────────────────────

// One activity record and its attempts (a Temporal retry runs the same record again), judged
// by its last attempt, as rogo-admin judged a record.
export interface ActivityRun {
  activityRecordId: string;
  activityType: string;
  // By attempt number.
  attempts: AttemptView[];
  last: AttemptView;
}

// In the order each record first started.
export function activityRuns(view: RecordView): ActivityRun[] {
  const byRecord = new Map<string, AttemptView[]>();
  for (const attempt of view.attempts) {
    const list = byRecord.get(attempt.activityRecordId) ?? [];
    list.push(attempt);
    byRecord.set(attempt.activityRecordId, list);
  }
  return [...byRecord.entries()].flatMap(([activityRecordId, list]) => {
    const attempts = list.toSorted((a, b) => a.attemptNumber - b.attemptNumber);
    const last = attempts.at(-1);
    return last === undefined
      ? []
      : [{ activityRecordId, activityType: last.activityType, attempts, last }];
  });
}

// The attempt's submit was accepted: it ended `success`, which only an allowed submit gives a
// step that has one.
export function allowed(attempt: AttemptView): boolean {
  return attempt.status === 'success';
}

// When the attempt's work was decided: its end, else its start.
export function decidedAt(attempt: AttemptView): string | null {
  return attempt.completedAt ?? attempt.startedAt;
}

// ── documents ─────────────────────────────────────────────────────────────

export interface DeliveredDocument {
  id: string;
  severity: string | null;
}

export interface ProducerClaim {
  activityType: string;
  documentId: string;
}

// `activity_records.documents_delivered`: what one resolution gave the attempt.
export interface Delivery {
  mode: string | null;
  fallbackReason: string | null;
  delivered: DeliveredDocument[];
  truncated: string[];
  claimsNotDelivered: ProducerClaim[];
}

export function deliveryOf(attempt: AttemptView): Delivery | null {
  const row = attempt.documentsDelivered;
  if (row === null) return null;
  return {
    mode: textOf(row, 'mode'),
    fallbackReason: textOf(row, 'fallbackReason'),
    delivered: childrenOf(row, 'delivered').flatMap((doc) => {
      const id = textOf(doc, 'id');
      return id === null ? [] : [{ id, severity: textOf(doc, 'severity') }];
    }),
    truncated: stringsOf(fieldOf(row, 'truncated')),
    claimsNotDelivered: claimsOf(childrenOf(row, 'claimsNotDelivered')),
  };
}

// The delivery a record was judged on: its last attempt's, else the latest an attempt kept.
export function lastDelivery(run: ActivityRun): Delivery | null {
  for (const attempt of run.attempts.toReversed()) {
    const delivery = deliveryOf(attempt);
    if (delivery !== null) return delivery;
  }
  return null;
}

export function blockingIds(delivery: Delivery | null): string[] {
  return (delivery?.delivered ?? []).filter((d) => d.severity === 'blocking').map((d) => d.id);
}

// One `documentConformance` row as the gate stamped it.
export interface ConformanceRow {
  documentId: string;
  status: string | null;
  verified: string | null;
  severity: string | null;
}

// The rows an attempt's output filed; null when its output files none (its contract owes none).
export function conformanceOf(attempt: AttemptView): ConformanceRow[] | null {
  const rows = stampedConformanceOf(attempt);
  if (rows === null) return null;
  return rows.flatMap((row) => {
    const documentId = textOf(row, 'documentId');
    return documentId === null
      ? []
      : [
          {
            documentId,
            status: textOf(row, 'status'),
            verified: textOf(row, 'verified'),
            severity: textOf(row, 'severity'),
          },
        ];
  });
}

// A reviewer's attestation of one producer row (`upstreamConformance`).
export interface AttestationRow {
  activityType: string;
  documentId: string;
  assessment: string | null;
  reason: string | null;
}

// The attestations an attempt's output filed; null when it attests nothing (it is no reviewer).
export function attestationsOf(attempt: AttemptView): AttestationRow[] | null {
  const rows = stampedAttestationsOf(attempt);
  if (rows === null) return null;
  return rows.flatMap((row) => {
    const activityType = textOf(row, 'activityType');
    const documentId = textOf(row, 'documentId');
    return activityType === null || documentId === null
      ? []
      : [
          {
            activityType,
            documentId,
            assessment: textOf(row, 'assessment'),
            reason: textOf(row, 'reason'),
          },
        ];
  });
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function claimsOf(rows: readonly Row[]): ProducerClaim[] {
  return rows.flatMap((row) => {
    const activityType = textOf(row, 'activityType');
    const documentId = textOf(row, 'documentId');
    return activityType === null || documentId === null ? [] : [{ activityType, documentId }];
  });
}

// ── sessions and tickets ──────────────────────────────────────────────────

// How a session's model was reached: a provider route billed per call (`api_key`), a
// harness's own login on a plan (`subscription`), or no model at all (`none`).
export type SessionRoute = 'api_key' | 'subscription' | 'none';

export interface SessionFacts {
  id: string | null;
  model: string | null;
  harness: string | null;
  provider: string | null;
  route: SessionRoute;
  // The subscription it ran on (the link's harness); null off a subscription.
  subscription: string | null;
  costUsd: number | null;
  tokensIn: number;
  tokensOut: number;
  startedAt: string | null;
  endedAt: string | null;
  // `metadata.subscription.failedOverFrom`, when this run took over from a link that failed.
  failedOverFrom: Row | null;
}

export function sessionFacts(row: Row): SessionFacts {
  const link = childOf(childOf(row, 'metadata'), 'subscription');
  const model = textOf(row, 'answeredModel') ?? textOf(row, 'model');
  const harness = textOf(row, 'harness');
  const provider = textOf(row, 'provider');
  let route: SessionRoute = 'none';
  if (link !== null) route = 'subscription';
  else if (provider !== null) route = 'api_key';
  else if (model !== null) route = 'subscription';
  return {
    id: textOf(row, 'id'),
    model,
    harness: textOf(link, 'harness') ?? harness,
    provider,
    route,
    subscription: route === 'subscription' ? (textOf(link, 'harness') ?? harness) : null,
    costUsd: decimalOf(row, 'apiCostUsd'),
    tokensIn: numberOf(row, 'tokensInput') ?? 0,
    tokensOut: numberOf(row, 'tokensOutput') ?? 0,
    startedAt: textOf(row, 'startedAt'),
    endedAt: textOf(row, 'endedAt'),
    failedOverFrom: childOf(link, 'failedOverFrom'),
  };
}

// The session the attempt's work finished on: the last one started.
export function finalSession(attempt: AttemptView): SessionFacts | null {
  const sessions = attempt.sessions
    .map((row) => sessionFacts(row))
    .toSorted((a, b) => (a.startedAt ?? '').localeCompare(b.startedAt ?? ''));
  return sessions.at(-1) ?? null;
}

// Cached input tokens per session, from the model requests that carry them.
export function cachedTokensBySession(attempt: AttemptView): Map<string, number> {
  const bySession = new Map<string, number>();
  for (const request of attempt.modelRequests) {
    const session = textOf(request, 'agentSessionId');
    if (session === null) continue;
    bySession.set(
      session,
      (bySession.get(session) ?? 0) + (numberOf(request, 'tokensCachedInput') ?? 0),
    );
  }
  return bySession;
}

export interface TicketFacts {
  id: string | null;
  kind: string | null;
  activityType: string | null;
  createdAt: string | null;
  resolvedAt: string | null;
}

export function ticketFacts(ticket: AttemptView['tickets'][number]): TicketFacts {
  return {
    id: textOf(ticket.row, 'id'),
    kind: textOf(ticket.row, 'kind'),
    activityType: textOf(ticket.row, 'activityType'),
    createdAt: textOf(ticket.row, 'createdAt'),
    resolvedAt: textOf(ticket.row, 'resolvedAt'),
  };
}

// How long a ticket waited on a person: until it was resolved, or until `end` (the attempt's
// end, or the record's moment) when it never was.
export function ticketWaitMs(ticket: TicketFacts, end: string | null): number | null {
  return spanMs(ticket.createdAt, ticket.resolvedAt ?? end);
}

// The time an attempt's tickets waited on a person.
export function attemptTicketWaitMs(attempt: AttemptView, asOf: string): number {
  return sum(attempt.tickets.map((t) => ticketWaitMs(ticketFacts(t), attempt.completedAt ?? asOf)));
}

// The attempt's wall time, start to end; null while it never ended.
export function attemptWallMs(attempt: AttemptView): number | null {
  return spanMs(attempt.startedAt, attempt.completedAt);
}

// Why the attempt ran (`first`, `send_back`, `resume`, `redo`), from its trigger.
export function triggerOf(attempt: AttemptView): string | null {
  return textOf(attempt.trigger, 'trigger');
}

// The most of a text a title's tail carries, on one line.
const TITLE_TAIL_CHARS = 200;

// `<separator><text on one line>`, or nothing when there is no text: the optional tail of a title.
export function tailOf(separator: string, text: string | null): string {
  return text === null ? '' : `${separator}${oneLine(text, TITLE_TAIL_CHARS)}`;
}

// `attempts/<key>`, the part the evidence points at.
export function attemptEvidence(attempt: AttemptView, note?: string) {
  const completion = renderSavedCompletion(
    savedCompletionOf(attempt.outputData, attempt.completionReferences),
  );
  const evidenceNote = [note, completion]
    .filter((part) => part !== undefined && part !== '')
    .join('\n\n');
  return {
    role: `attempts/${attempt.key}`,
    attempt: attempt.key,
    ...(evidenceNote !== '' && { note: evidenceNote }),
  };
}
