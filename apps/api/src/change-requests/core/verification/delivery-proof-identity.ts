// Execution proof binds the saved payload bytes as well as the producer's immutable stamp.
import { payloadDigest } from '../../../shared/core/domain/content-digest.js';
import { readDoerDelivery } from '../doer-reviewer/delivery.js';

export function deliveryProofMatches(
  output: unknown,
  expected: string | null | undefined,
): boolean {
  if (expected == null) return false;
  const read = readDoerDelivery(output);
  return read.delivered.payloadDigest === expected && payloadDigest(read.payload) === expected;
}
