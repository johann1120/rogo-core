import { canonicalJson, sha256 } from '../../../shared/core/domain/content-digest.js';
import { pathExistenceSnapshot } from './worktree-snapshot.js';

const OMIT = new Set(['draft', 'submissionWaivers', 'submissionWaiverBinding']);
function factsValue(value: unknown, seen: Set<object>): unknown {
  if (value === undefined) return { absent: true };
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function') {
      const snapshot = pathExistenceSnapshot(value);
      if (snapshot === undefined) throw new TypeError('Unbound gate facts');
      return { pathSnapshot: factsValue(snapshot, seen) };
    }
    if (typeof value === 'symbol') throw new TypeError('Unbound gate facts');
    return value;
  }
  if (seen.has(value)) throw new TypeError('Cyclic gate facts');
  seen.add(value);
  try {
    if (value instanceof Date) return { date: value.toISOString() };
    if (value instanceof RegExp) return { regexp: value.source, flags: value.flags };
    if (value instanceof Set)
      return {
        set: [...value]
          .map((entry) => factsValue(entry, seen))
          .toSorted((a, b) => canonicalJson(a).localeCompare(canonicalJson(b))),
      };
    if (value instanceof Map)
      return {
        map: [...value]
          .map(([key, entry]) => [factsValue(key, seen), factsValue(entry, seen)])
          .toSorted((a, b) => canonicalJson(a[0]).localeCompare(canonicalJson(b[0]))),
      };
    if (Array.isArray(value)) return value.map((entry) => factsValue(entry, seen));
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !OMIT.has(key))
        .map(([key, entry]) => [key, factsValue(entry, seen)]),
    );
  } finally {
    seen.delete(value);
  }
}

/** Null means some checked fact is hidden in an unbound closure: it cannot be waived. */
export function submissionFactsDigest(context: unknown): string | null {
  try {
    return sha256(canonicalJson(factsValue(context, new Set())));
  } catch {
    // silent-catch-ok: an unrepresentable snapshot deliberately makes the waiver unavailable.
    return null;
  }
}
