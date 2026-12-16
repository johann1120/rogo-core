// The record guard shared by the api, the web and the editor bridge
// (_plans/one-citation-reader-and-shared-helpers.md, Phase 2). Zod-free (eslint.config.js).

/**
 * Whether `value` is a record: any object that is not null and not an array. Class instances,
 * `Object.create(null)` objects, dates and maps are records too; only `null`, arrays, functions and
 * primitives are not. Its keys are not checked.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether two JSON values are equal: the same primitive (`Object.is`, so `NaN` equals itself), or
 * arrays of equal items in the same order, or records with the same own keys holding equal values —
 * key order does not count, as it does not in a stored JSON column. A key holding `undefined` is a
 * key: `{ a: undefined }` is not `{}`. Values JSON cannot hold compare by identity.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => jsonEqual(item, b.at(index)));
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const entries = Object.entries(a);
  if (entries.length !== Object.keys(b).length) return false;
  return entries.every(([key, value]) => {
    const other = Object.getOwnPropertyDescriptor(b, key);
    return other !== undefined && jsonEqual(value, other.value);
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
