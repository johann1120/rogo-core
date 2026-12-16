// A level record's parts, as the CR page reads them (plan-review-on-the-shared-doer-reviewer-base
// 2.6): every web reader of a doer's delivery or a reviewer's verdict reads it through the one pure
// reader in `@rogo/api-schemas` (`readDoerDelivery`, `readReviewerVerdict`, `readDelivery`) — the
// delivery layout and every legacy layout alike — never by a key of the stored output.
//
// Each output is read once per way of reading it (by the object, so a snapshot's record is read
// once however many panels ask). Three ways:
//
//   - `levelRecordOf`  the record read as its own side (its identity's, its contract's
//                      declaration, else inferred from a legacy record) — for the parts both
//                      sides have: the envelope, `payload`, `documentConformance`, `delivered`,
//                      `run`, the record's own keys;
//   - `doerPartsOf`    the record read as a doer's delivery — `obligations`, `carriedAnswers`,
//                      `revise`, `forWorkflow`, a doer pair's extension parts;
//   - `verdictPartsOf` the record read as a reviewer's verdict — `decision`, `comments`,
//                      `attestations`, `failedList`, a reviewer pair's extension parts.
//
// A side-forced read of a legacy record moves the keys that side owns, whichever side wrote it:
// a reader asking for a reviewer's attestations reads them off any record that carries them, as
// it read the key before.
//
// The payload chains the web read before the reader (inventory §7.4) are kept by name, so no
// panel's answer changes: `contractPayloadOf` is `payload ?? submitted` (the panels' own chain),
// `reviewPayloadOf` adds the reviewer's legacy `structuredVerdict` copy after them.

import {
  DEVELOPER_DELIVERY,
  type DeliveryExtension,
  type DoerDelivery,
  type ReviewerVerdict,
  readDelivery,
  readDoerDelivery,
  readReviewerVerdict,
} from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

type Json = Record<string, unknown>;

/** Anything that carries a stored output: an activity record, a run, a step's latest record. */
export type WithOutput = { readonly outputData?: Json | null } | null | undefined;

/** A level record read as its own side. */
export type LevelRecordRead = ReturnType<typeof readDelivery>;

const ownSide = new WeakMap<Json, LevelRecordRead>();
const asDoer = new WeakMap<Json, Map<DeliveryExtension | undefined, DoerDelivery>>();
const asReviewer = new WeakMap<Json, Map<DeliveryExtension | undefined, ReviewerVerdict>>();

function outputOf(record: WithOutput): Json | null {
  const output = record?.outputData ?? null;
  return isRecord(output) ? output : null;
}

function cached<T>(
  store: WeakMap<Json, Map<DeliveryExtension | undefined, T>>,
  output: Json,
  extension: DeliveryExtension | undefined,
  read: () => T,
): T {
  let byExtension = store.get(output);
  if (byExtension === undefined) {
    byExtension = new Map();
    store.set(output, byExtension);
  }
  const hit = byExtension.get(extension);
  if (hit !== undefined) return hit;
  const value = read();
  byExtension.set(extension, value);
  return value;
}

/** The record read as its own side; null for a record with no output. */
export function levelRecordOf(record: WithOutput): LevelRecordRead | null {
  const output = outputOf(record);
  if (output === null) return null;
  const hit = ownSide.get(output);
  if (hit !== undefined) return hit;
  const read = readDelivery(output);
  ownSide.set(output, read);
  return read;
}

/**
 * The record read as a doer's delivery, with a pair's extension parts when one is given (else the
 * one its contract registered); null for a record with no output.
 */
export function doerPartsOf<E extends DeliveryExtension = DeliveryExtension>(
  record: WithOutput,
  extension?: E,
): DoerDelivery<Json, E> | null {
  const output = outputOf(record);
  if (output === null) return null;
  return cached(asDoer, output, extension, () =>
    readDoerDelivery(output, extension === undefined ? undefined : { extension }),
  );
}

/**
 * The record read as a reviewer's verdict, with a pair's extension parts when one is given (else
 * the one its contract registered); null for a record with no output.
 */
export function verdictPartsOf<E extends DeliveryExtension = DeliveryExtension>(
  record: WithOutput,
  extension?: E,
): ReviewerVerdict<Json, E> | null {
  const output = outputOf(record);
  if (output === null) return null;
  return cached(asReviewer, output, extension, () =>
    readReviewerVerdict(output, extension === undefined ? undefined : { extension }),
  );
}

function recordOrNull(value: unknown): Json | null {
  return isRecord(value) ? value : null;
}

/**
 * The structured payload of a contract step: the stored `payload`, else the accepted `submitted`
 * of a run whose contract never finalized; null when it has neither.
 */
export function contractPayloadOf(record: WithOutput): Json | null {
  const read = levelRecordOf(record);
  if (read === null) return null;
  return recordOrNull(read.read.payloads.stored) ?? recordOrNull(read.record['submitted']);
}

/**
 * A review's payload as the review panels read it: the contract payload, else a legacy reviewer
 * record's `structuredVerdict` copy (a delivery-layout record has its payload).
 */
export function reviewPayloadOf(record: WithOutput): Json | null {
  return (
    contractPayloadOf(record) ?? recordOrNull(levelRecordOf(record)?.read.payloads.verdictOnly)
  );
}

/** Whether the record stored no payload but carries an accepted `submitted`. */
export function onlySubmitted(record: WithOutput): boolean {
  const read = levelRecordOf(record);
  if (read === null) return false;
  return (
    recordOrNull(read.read.payloads.stored) === null &&
    recordOrNull(read.record['submitted']) !== null
  );
}

/**
 * A developer's changed files as its record delivered them: the stored payload's `fileChanges`
 * (the legacy layout's top-level copy of it), or a prose developer's (`code_change`) own; undefined
 * for a run that stored neither — a draft that only submitted shows no files, as before.
 */
export function deliveredFileChangesOf(record: WithOutput): unknown {
  const read = doerPartsOf(record, DEVELOPER_DELIVERY);
  if (read === null) return undefined;
  const stored = recordOrNull(read.read.payloads.stored);
  if (stored !== null) return stored['fileChanges'];
  return read.shape === 'code_change' ? read.payload['fileChanges'] : undefined;
}
