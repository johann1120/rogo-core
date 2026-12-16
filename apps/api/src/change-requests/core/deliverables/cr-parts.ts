// One part of a change request's record, read by its owner (model-step-tools 5.1): what the
// operator's `cr_record` and a step's `cr_record` both answer, in place of a model's `cat` over
// Rogo's files. The registry: each part is registered with the reader that owns it — no switch over
// parts. The built-in readers are `cr-part-readers.ts`, registered by the composition root.
//
// A run reads only its own upstream by accepted id and its own earlier attempts
// (`PartAllowance`); any other record is refused. The operator reads any record of the change
// request it names.

export { CR_PARTS, type CrPart } from './cr-part-names.js';

import type { UpstreamReads } from '../domain/prior-output.js';
import type { CrPart } from './cr-part-names.js';
import { CR_PARTS } from './cr-part-names.js';

// What a run may read: the records its upstream names and its own attempts, and, by activity
// type, the accepted delivery its upstream reads for that type.
export interface PartAllowance {
  readonly recordIds: ReadonlySet<string>;
  readonly deliveries: ReadonlyMap<string, string>;
  // The run's exact accepted inputs, including its captured amendment context. Never replace
  // these with the operator's current amendments when answering an effective plan read.
  readonly upstream?: UpstreamReads;
}

export interface CrPartQuery {
  readonly changeRequestId: string;
  readonly part: CrPart;
  readonly id?: string;
  // Absent: the operator, who reads every record of the change request.
  readonly allowance?: PartAllowance;
}

export class CrPartRefused extends Error {
  override readonly name = 'CrPartRefused';
}

export interface PartReader {
  readonly part: CrPart;
  read(query: CrPartQuery): Promise<unknown>;
}

const readers = new Map<CrPart, PartReader>();

/** Whether a part has its reader (the composition root registers the built-in ones). */
export function hasCrPart(part: CrPart): boolean {
  return readers.has(part);
}

/** A part's reader. A part registered twice stops the boot. */
export function registerCrPart(reader: PartReader): void {
  if (readers.has(reader.part)) throw new Error(`CR part "${reader.part}" is registered twice`);
  readers.set(reader.part, reader);
}

/** One part of a change request's record, read by its owner. */
export async function readCrPart(query: CrPartQuery): Promise<unknown> {
  const reader = readers.get(query.part);
  if (reader === undefined)
    throw new CrPartRefused(`"${query.part}" is not a part: one of ${CR_PARTS.join(', ')}.`);
  return await reader.read(query);
}
