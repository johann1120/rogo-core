// A deterministic, name-based UUID (_plans/one-citation-reader-and-shared-helpers.md, 6.6): the
// one derivation behind an activity record's id (`change-requests/infrastructure/temporal/
// activity-record-id.ts`, namespace `rogo:activity-record\0`) and a headless step's session key
// (`agent-execution/core/domain/session-key.ts`, namespace `rogo:session-step\0`). Both ids are
// stored, so the bytes never change (byte-identity.spec.ts pins them per namespace).
//
// v5-shaped: SHA-1 of the namespace, then the name; the version nibble set to 5 and the variant
// bits to 10xx, patched in the hex string so there is no buffer-index typing churn. The namespace
// is a plain string, not an RFC 4122 namespace UUID, and there is no `uuid` dependency. Not a
// security digest.

import { createHash } from 'node:crypto';

export function nameBasedUuid(namespace: string, name: string): string {
  // eslint-disable-next-line sonarjs/hashing -- a deterministic id, not a security digest
  const hex = createHash('sha1').update(namespace).update(name).digest('hex');
  const variant = ((Number.parseInt(hex[16] ?? '8', 16) & 0x3) | 0x8).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join('-');
}
