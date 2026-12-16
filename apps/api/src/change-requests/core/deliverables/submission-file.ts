// What a committed `result.json` holds (plan-review-on-the-shared-doer-reviewer-base 2.5, C31):
// the BARE SUBMISSION — the contract's stored payload, the bytes a person, a `user_session` or
// the editor writes and finalize re-runs the engine from. Nothing writes the delivery (the level
// record: `shape`/`contractId`/`identity`, `forWorkflow`, `delivered`, … around a `payload`) into
// git; that record lives in the database alone.
//
// Every committed-file reader still accepts a delivery-shaped file, as a defensive measure: a
// person who pasted the record they saw on the page, or a tool that wrote one, is read as the
// payload it carries instead of failing its schema or reading as an empty submission. One
// detector and one unwrapper, here, for every reader and every writer of the file.
//
// Pure. A record is told and read through the shared reader (`@rogo/api-schemas`
// `governance/delivery.ts`, 2.6): the delivery layout by its `identity`, either layout's payload
// as stored.

import { isDeliveryLayout, readDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

// The payload a record stores, read through the shared reader; undefined when it stores none.
function storedPayloadOf(value: Record<string, unknown>): unknown {
  return readDelivery(value).read.payloads.stored ?? undefined;
}

// A file that is the delivery rather than the submission: an object whose `payload` is an object
// and which carries the record's envelope — `shape` or `contractId` at the top, or the reader's
// `identity` part. No contract's submit schema has a top-level `payload` beside any of those, so
// a bare submission is never mistaken for one.
export function isDeliveryShaped(
  value: unknown,
): value is Record<string, unknown> & { payload: Record<string, unknown> } {
  if (!isRecord(value) || !isRecord(storedPayloadOf(value))) return false;
  const layout: boolean = isDeliveryLayout(value);
  return (
    layout ||
    typeof value['shape'] === 'string' ||
    typeof value['contractId'] === 'string' ||
    isRecord(value['identity'])
  );
}

// The bare submission a committed file (or a payload about to be written as one) holds: a
// delivery-shaped value unwrapped to its `payload`, anything else as it is. Unwraps one level; a
// bare submission comes back unchanged, so a reader behind another reader unwraps nothing twice.
export function bareSubmission(value: Record<string, unknown>): Record<string, unknown>;
export function bareSubmission(value: unknown): unknown;
export function bareSubmission(value: unknown): unknown {
  return isDeliveryShaped(value) ? storedPayloadOf(value) : value;
}

// A committed `result.json`'s text as the submission object it holds: parsed and unwrapped (a
// delivery-shaped file reads as its `payload`); null when it is not JSON or not an object. For a
// reader that skips an unreadable file rather than reporting it.
export function readSubmissionFile(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // silent-catch-ok: parse probe — an unreadable file is no submission, and the caller says so
    return null;
  }
  const value = bareSubmission(parsed);
  return isRecord(value) ? value : null;
}
