// Generic, lossless shape repairs for a submitted payload (pipeline-efficiency
// #1g). A model that means the right value but writes it in the wrong wrapper
// used to be refused and sent back for a full model round-trip — CR-3's design
// triage sent `questions` as `"{\"forDesign\": [...]}"` and was told `expected
// object, received string` for a payload whose every byte was right.
//
// Issue-driven: the schema says what is wrong and where, and only these three
// repairs are ever tried, each on the value at an issue's path:
//
//   - `json_in_string`: a string where an object or array is expected that
//     `JSON.parse`s to exactly that container;
//   - `null_dropped`: `null` at an object key — the key is dropped, which only
//     helps when the key is optional (or has a default);
//   - `string_to_list`: one string where an array is expected → `[string]`.
//
// A repair is KEPT only when re-parsing no longer reports an issue at that path
// (and, for the list of one, the entry's type fits — a string wrapped into a
// list of objects is a guess, not a repair). Anything else is left for the
// schema to refuse with the reason the model needs. Pure and sync; bounded
// passes, so it can never loop.

import { isRecord } from '@rogo/api-schemas/primitives';
import type { ZodType } from 'zod';
import type { $ZodIssue as ZodIssue } from 'zod/v4/core';

export type ShapeRepairKind = 'json_in_string' | 'null_dropped' | 'string_to_list';

export interface ShapeRepair {
  // Dot-joined, as a denial names it (`questions`, `phases.0.beyondCode`).
  path: string;
  kind: ShapeRepairKind;
}

export interface ShapeRepairResult {
  // The payload with every kept repair applied — the input itself when none was.
  payload: Record<string, unknown>;
  repairs: ShapeRepair[];
}

// A repair can reveal another beneath it (a JSON string whose object carries a
// `null` optional), so a second pass is real; a third is only a ceiling.
const MAX_PASSES = 3;
// A ceiling on work, not a policy: a payload with more broken paths than this
// is not one a model meant correctly.
const MAX_ISSUES_PER_PASS = 50;

type Path = readonly PropertyKey[];

interface Candidate {
  kind: ShapeRepairKind;
  apply: (root: Record<string, unknown>) => Record<string, unknown>;
}

export function repairShape(schema: ZodType, raw: Record<string, unknown>): ShapeRepairResult {
  let current = raw;
  const repairs: ShapeRepair[] = [];
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const parsed = schema.safeParse(current);
    if (parsed.success) break;
    const result = repairPass(schema, current, parsed.error.issues);
    if (result.repairs.length === 0) break;
    current = result.payload;
    repairs.push(...result.repairs);
  }
  return { payload: current, repairs };
}

// One pass over the issues a parse reported: at most one repair per path, each
// judged against the payload as the earlier repairs of this pass left it.
function repairPass(
  schema: ZodType,
  start: Record<string, unknown>,
  issues: readonly ZodIssue[],
): ShapeRepairResult {
  let current = start;
  const repairs: ShapeRepair[] = [];
  const seen = new Set<string>();
  for (const issue of issues.slice(0, MAX_ISSUES_PER_PASS)) {
    const key = pathText(issue.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const kept = candidatesFor(issue, current)
      .map((candidate) => ({ kind: candidate.kind, next: candidate.apply(current) }))
      .find(({ kind, next }) => !stillBroken(schema, next, issue.path, kind));
    if (kept === undefined) continue;
    current = kept.next;
    repairs.push({ path: key, kind: kept.kind });
  }
  return { payload: current, repairs };
}

// The repairs worth trying for one issue, most specific first: a JSON array in
// a string is that array, never a list holding the JSON text.
function candidatesFor(issue: ZodIssue, root: Record<string, unknown>): Candidate[] {
  const path = issue.path;
  if (path.length === 0) return [];
  const found = valueAt(root, path);
  const expected = expectedTypes(issue);
  if (!found.exists || expected === null) return [];
  const value = found.value;

  const candidates: Candidate[] = [];
  if (value === null && typeof path.at(-1) === 'string') {
    candidates.push({ kind: 'null_dropped', apply: (r) => withoutKey(r, path) });
  }
  if (typeof value === 'string') {
    const json = jsonContainer(value);
    if (json !== null && expected.has(json.type)) {
      candidates.push({ kind: 'json_in_string', apply: (r) => withValue(r, path, json.value) });
    }
    if (expected.has('array')) {
      candidates.push({ kind: 'string_to_list', apply: (r) => withValue(r, path, [value]) });
    }
  }
  return candidates;
}

// The types the schema expected at the issue's path: the one an `invalid_type`
// names, or every branch's for a union. Null for any other issue — a length, an
// enum value or a refinement is the model's to fix, never a wrapper.
function expectedTypes(issue: ZodIssue): Set<string> | null {
  if (issue.code === 'invalid_type') return new Set([normaliseExpected(issue.expected)]);
  if (issue.code === 'invalid_union') {
    const types = new Set<string>();
    for (const branch of issue.errors) {
      for (const inner of branch) {
        if (inner.code === 'invalid_type' && inner.path.length === 0) {
          types.add(normaliseExpected(inner.expected));
        }
      }
    }
    return types;
  }
  return null;
}

// A record is an object on the wire.
function normaliseExpected(expected: string): string {
  return expected === 'record' ? 'object' : expected;
}

interface JsonContainer {
  type: 'array' | 'object';
  value: unknown;
}

// The object or array a string holds as JSON; null for anything else (prose,
// a JSON scalar, malformed JSON).
function jsonContainer(text: string): JsonContainer | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // silent-catch-ok: parse probe — text that is not JSON has no shape to repair
    return null;
  }
  if (Array.isArray(parsed)) return { type: 'array', value: parsed };
  if (isRecord(parsed)) return { type: 'object', value: parsed };
  return null;
}

// Does the schema still object at this path once the repair is applied? For a
// list of one, a wrong ENTRY type counts too: `["text"]` where objects belong
// clears the array's own issue only by moving the guess one level down.
function stillBroken(
  schema: ZodType,
  candidate: Record<string, unknown>,
  path: Path,
  kind: ShapeRepairKind,
): boolean {
  const parsed = schema.safeParse(candidate);
  if (parsed.success) return false;
  const at = pathText(path);
  const entry = pathText([...path, 0]);
  return parsed.error.issues.some((issue) => {
    const where = pathText(issue.path);
    if (where === at) return true;
    return (
      kind === 'string_to_list' &&
      where === entry &&
      (issue.code === 'invalid_type' || issue.code === 'invalid_union')
    );
  });
}

function pathText(path: Path): string {
  return path.map(String).join('.');
}

// ── Reading and writing at a path ─────────────────────────────────────────────
// By entries rather than by computed index, so a key from the payload is never
// used to reach into an object.

const MISSING = { exists: false, value: undefined } as const;

function valueAt(root: unknown, path: Path): { exists: boolean; value: unknown } {
  let node: unknown = root;
  for (const segment of path) {
    const next = child(node, segment);
    if (!next.exists) return MISSING;
    node = next.value;
  }
  return { exists: true, value: node };
}

function child(node: unknown, segment: PropertyKey): { exists: boolean; value: unknown } {
  if (Array.isArray(node) && typeof segment === 'number') {
    const list: readonly unknown[] = node;
    return segment >= 0 && segment < list.length
      ? { exists: true, value: list.at(segment) }
      : MISSING;
  }
  if (isRecord(node) && typeof segment === 'string') {
    const entry = Object.entries(node).find(([key]) => key === segment);
    return entry === undefined ? MISSING : { exists: true, value: entry[1] };
  }
  return MISSING;
}

// Copy-on-write along the path; everything off the path is shared, and the
// payload the model sent is never mutated.
function withValue(
  root: Record<string, unknown>,
  path: Path,
  value: unknown,
): Record<string, unknown> {
  return rebuilt(root, path, { set: value }) as Record<string, unknown>;
}

function withoutKey(root: Record<string, unknown>, path: Path): Record<string, unknown> {
  return rebuilt(root, path, 'delete') as Record<string, unknown>;
}

function rebuilt(node: unknown, path: Path, change: { set: unknown } | 'delete'): unknown {
  const [head, ...rest] = path;
  const last = rest.length === 0;
  if (Array.isArray(node) && typeof head === 'number') {
    const list: readonly unknown[] = node;
    // Only an object key is ever dropped; an array keeps its length.
    return list.map((entry, index) => {
      if (index !== head) return entry;
      if (!last) return rebuilt(entry, rest, change);
      return change === 'delete' ? entry : change.set;
    });
  }
  if (isRecord(node) && typeof head === 'string') {
    return Object.fromEntries(
      Object.entries(node).flatMap(([key, entry]): [string, unknown][] => {
        if (key !== head) return [[key, entry]];
        if (!last) return [[key, rebuilt(entry, rest, change)]];
        return change === 'delete' ? [] : [[key, change.set]];
      }),
    );
  }
  return node;
}
