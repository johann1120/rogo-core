// The workflow's progress as the changes of one decision (_plans/one-cr-store.md, 8.3): what moved
// between the progress the store last returned and the one the workflow decided on, as a list of
// ops on the JSON tree — so a checkpoint carries what changed, never the whole state again
// (the 8.1 budget). Pure and JSON-only: it runs in the workflow sandbox (the diff) and in both
// adapters' rule (the apply), which therefore cannot disagree.
//
// An op names a path of object keys from the root. With `value` it sets that key (an array or a
// scalar is set whole); without it, it removes the key. Keys are visited in code-point order, so
// the same two trees always give the same ops — a retried activity carries the same change.

import { isRecord } from '@rogo/api-schemas/primitives';

export interface ProgressOp {
  readonly path: readonly string[];
  readonly value?: unknown;
}

function own(object: Record<string, unknown>, key: string): unknown {
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

function clone<T>(value: T): T {
  // eslint-disable-next-line unicorn/prefer-structured-clone -- Temporal's sandbox has JSON, not the host structuredClone global.
  return JSON.parse(JSON.stringify(value)) as T;
}

// Code-point order: the same in every runtime, unlike a locale's.
function byCodePoint(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// The keys of either tree, each with what it holds on each side (undefined: absent or undefined).
function keysOf(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): { key: string; had: unknown; has: unknown }[] {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted(byCodePoint);
  return keys.map((key) => ({ key, had: own(before, key), has: own(after, key) }));
}

function diffInto(before: unknown, after: unknown, path: string[], ops: ProgressOp[]): void {
  if (!isRecord(before) || !isRecord(after)) {
    if (JSON.stringify(before) !== JSON.stringify(after)) ops.push({ path, value: clone(after) });
    return;
  }
  for (const { key, had, has } of keysOf(before, after)) {
    const at = [...path, key];
    if (has === undefined) {
      if (had !== undefined) ops.push({ path: at });
    } else if (had === undefined) ops.push({ path: at, value: clone(has) });
    else diffInto(had, has, at, ops);
  }
}

// The ops that turn `before` into `after` (both JSON values); none when they are equal.
export function progressOps(before: unknown, after: unknown): ProgressOp[] {
  const ops: ProgressOp[] = [];
  diffInto(clone(before), clone(after), [], ops);
  return ops;
}

// The object an op's last key is set or removed in; throws when the path does not lead to one.
function parentOf(root: unknown, path: readonly string[]): Record<string, unknown> {
  let parent: unknown = root;
  for (const key of path.slice(0, -1)) {
    if (!isRecord(parent)) break;
    parent = own(parent, key);
  }
  if (!isRecord(parent)) throw new TypeError(`progress op path ${path.join('.')} is not an object`);
  return parent;
}

// `base` with the ops applied, as a new tree. Throws on an op whose parent is not an object.
export function applyProgressOps(base: unknown, ops: readonly ProgressOp[]): unknown {
  let root: unknown = clone(base);
  for (const op of ops) {
    if (op.path.length === 0) {
      root = op.value === undefined ? null : clone(op.value);
      continue;
    }
    const parent = parentOf(root, op.path);
    const key = op.path.at(-1) ?? '';
    if (op.value === undefined) Reflect.deleteProperty(parent, key);
    else Reflect.set(parent, key, clone(op.value));
  }
  return root;
}
