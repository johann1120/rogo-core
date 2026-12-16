// The api's one sha256 and canonical JSON (_plans/one-citation-reader-and-shared-helpers.md, 2.3
// and 6.3). Every one-shot `createHash('sha256').update(x).digest('hex')[.slice(0, n)]` under
// apps/api/src is `sha256(x)` / `shortDigest(x, n)`: the same bytes, so a stored or compared digest
// is unchanged (test/unit/shared/byte-identity.spec.ts pins every one).
//
// `createHash` that stays outside this file, and why:
// - `change-requests/infrastructure/seeds/SourceFingerprints.ts` `hashPaths`: one running sha256
//   fed each file's bytes as it is read; `sha256` takes one whole input, and the tree is not
//   gathered into memory to make one.
// - `run-insights/core/bot-hooks/secrets.ts` `SecretBox`: the raw 32-byte digest is the AES key,
//   not a hex digest.
// - `platform/features/mcp/editor/{token,file-store}.ts`: the editor bridge imports only its own
//   folder, `@rogo/api-schemas`, the MCP SDK and node built-ins (.dependency-cruiser.cjs,
//   `editor-bridge-is-a-client`), so not this file.
// - sha1 and md5, not sha256: the deterministic UUIDs (`name-based-uuid.ts`, behind
//   `activity-record-id.ts` and `session-key.ts`; 6.6), git's blob id (`prompt-resolver.ts` `gitBlobSha`) and the legacy evidence id
//   (`pipeline/in-flight/projected-designs.ts` `archiveEvidenceId`). Their bytes are stored.
//
// Canonical JSON copies that stay: none writes the bytes `canonicalJson` writes
// (test/unit/shared/byte-identity.spec.ts), so none moves; most feed a
// digest or id that is stored or compared across runs.
// - `change-requests/core/state/projection.ts` `canonicalJson`: keys by `localeCompare`, a Date as
//   ISO; control-input ids and budget-continuation digests are stored over it.
// - `change-requests/core/domain/functional-area-list.ts` `stableJson`: the same bytes as
//   projection's; which list entries changed, compared in memory.
// - `platform/core/agent-approvals/executors.ts` `canonicalJson`: keys by `localeCompare(_, 'en')`,
//   Dates as ISO; approval dedupe keys.
// - `platform/infrastructure/observability/crCapsule.ts` `canonicalize`: locale order, printed
//   with two-space indent; the capsule's files are hashed as written.
// - `run-insights/core/bot-hooks/BotHooks.ts` `canonical`: keeps `undefined` members as `null`, a
//   Date as `{}`; derived event ids.
// - `payloadCanonical` below (moved here from `review-protocol/revise-run.ts`,
//   plan-review-on-the-shared-doer-reviewer-base 3.3): keys by code unit as text (`"10"` before
//   `"9"`), a Date as `{}`; `payloadDigest` over it is stored on revise records, correction
//   references and a doer delivery's `delivered.payloadDigest`.
// - `change-requests/core/domain/check-fingerprint.ts` and `definition-snapshot.ts` `canonical`:
//   locale order, an `undefined` array item as a hole, a Date as `{}`; check fingerprints and
//   definition hashes are stored.
// - `models/core/domain/providers/changes.ts` `canonical`: a sorted value, not text, a Date as
//   `{}`; `sameJson` compares two in memory.
// - `change-requests/core/cr-intake/proposal-diff.ts` `canonical`: locale order, `undefined` as
//   the word; proposal parts compared in memory.
// - `platform/features/invariants/invariantMonitor.ts` `violationKey`: one level sorted, an
//   in-memory key of a violation, not a JSON of the value.

import { createHash } from 'node:crypto';

// Digests cover the uncompressed bytes; canonical JSON is independent of host locale.
export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

// The first `hexChars` hex characters of `sha256` — byte for byte the copies'
// `createHash('sha256').update(text).digest('hex').slice(0, n)` (a string hashed as UTF-8)
// (_plans/one-citation-reader-and-shared-helpers.md, 2.3 and 6.3). `hexChars` is a whole number
// from 1 to 64; anything else is a RangeError, never a silently empty or full-length digest.
export function shortDigest(text: Uint8Array | string, hexChars: number): string {
  if (!Number.isInteger(hexChars) || hexChars < 1 || hexChars > 64) {
    throw new RangeError(
      `shortDigest: hexChars must be a whole number from 1 to 64, got ${String(hexChars)}`,
    );
  }
  return sha256(text).slice(0, hexChars);
}

// JSON with every object's keys sorted, so equal values are equal bytes. Dates are ISO strings,
// `undefined` is dropped, as `JSON.stringify` does.
export function canonicalJson(value: unknown): string {
  // Through JSON first, so a Date is its ISO string and `undefined` is gone.
  const plain = JSON.stringify(value ?? null);
  return JSON.stringify(sortKeys(JSON.parse(plain) as unknown));
}

// By UTF-16 code unit, never by locale: a digest must not depend on the machine.
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => sortKeys(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => byCodeUnit(a, b))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
}

/**
 * A stable digest of a payload: its canonical JSON (`payloadCanonical`: keys sorted by code unit,
 * `undefined` dropped), sha256, the first 16 hex characters. The payload fingerprint of a level
 * delivery (`delivered.payloadDigest`), of a revise base and of a correction reference — one
 * function, so a saved fingerprint and one a reader computes from the same value are the same.
 */
export function payloadDigest(payload: unknown): string {
  return shortDigest(payloadCanonical(payload), 16);
}

// The canonical JSON `payloadDigest` is taken over. Its bytes are stored; it is not
// `canonicalJson` (a Date is `{}` here, an ISO string there).
function payloadCanonical(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((item: unknown) => payloadCanonical(item ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, field]) => field !== undefined)
      .toSorted(([a], [b]) => byCodeUnit(a, b))
      .map(([key, field]) => `${JSON.stringify(key)}:${payloadCanonical(field)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}
