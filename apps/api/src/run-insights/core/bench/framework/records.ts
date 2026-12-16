// Reading a CR's activity records the way every measurer does (moved from
// `scripts/design-bench/report.ts`, post-deploy-bench 0.1): a record's payload, its newest
// delivery, the length of a list in it. A record's payload is read through the contract reader
// (`@rogo/api-schemas`, plan-review-on-the-shared-doer-reviewer-base 2.6), in either layout.

import { readDelivery } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { BenchRecord } from './domain.js';

/**
 * A record's payload: the stored payload (a structured contract's output; `read.payloads.stored`,
 * no draft or verdict copy in its place), else the output.
 */
export function payloadOf(record: BenchRecord | undefined): Record<string, unknown> | null {
  if (record === undefined || !isRecord(record.outputData)) return null;
  const payload = readDelivery(record.outputData).read.payloads.stored;
  return isRecord(payload) ? payload : record.outputData;
}

export function lengthOf(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

// A record that delivered: `success` as the executor writes it (`completed` on older rows).
const DELIVERED = new Set(['success', 'completed']);

export function isDelivered(record: BenchRecord): boolean {
  return DELIVERED.has(record.status);
}

/** The newest delivered record of an activity: a panel's consolidated delivery lands last. */
export function lastDelivery(
  records: readonly BenchRecord[],
  activity: string,
): BenchRecord | undefined {
  return records
    .filter((record) => record.activityType === activity && isDelivered(record))
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);
}
