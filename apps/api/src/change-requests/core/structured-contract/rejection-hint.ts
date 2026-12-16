// Show the model the shape it missed
// (agent-submit-reliability-and-diagnosis 2a).
//
// A denial used to say `assumptions: Invalid input: expected object, received
// string`. The model is told what it got wrong and never shown what right
// looks like. It DOES receive the full JSON schema in its prompt — but by the
// time it is repairing a submission that schema is ~8 KB back, and a 27B model
// asked to re-derive one field's shape from it will usually send the same
// paragraph again. That is the loop that burned 17 round-trips on 2026-09-21.
//
// So a denial now repeats the offending fragment: the expected shape of THAT
// field and one minimal valid value for it, at the moment of rejection. This
// costs no quality — nothing is loosened and nothing is coerced (the decision
// is recorded in the plan's 2c) — it only stops the model guessing.
//
// A zod schema and some issue paths in, strings out; a schema that cannot be rendered is a debug
// line and no hint.

import type { ZodType } from 'zod';
import { z } from 'zod';

import { getLogger } from '../../../logger.js';

interface JsonSchema {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  minimum?: number;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  description?: string;
}

// How deep an example is rendered before it becomes noise rather than help.
const MAX_DEPTH = 4;
// How many fields get a hint. Past this the denial is long enough that the
// model reads none of it; the ones named first are the ones to fix first.
const MAX_HINTED_FIELDS = 4;
const PLACEHOLDER = 'string';

function jsonSchemaOf(schema: ZodType): JsonSchema | null {
  try {
    const converted = z.toJSONSchema(schema, {
      io: 'input',
      unrepresentable: 'any',
    }) as unknown as JsonSchema;
    // A `$ref` needs the document root to resolve, and a fragment lifted out
    // of it would render as a dangling pointer. No contract emits one today.
    return JSON.stringify(converted).includes('"$ref"') ? null : converted;
  } catch (error) {
    // The denial goes without its shape hint; what is checked is unchanged — debug.
    getLogger().debug({ err: error }, 'contract.schema_render_failed');
    return null;
  }
}

function branches(schema: JsonSchema): JsonSchema[] | null {
  const union = schema.anyOf ?? schema.oneOf;
  return union === undefined || union.length === 0 ? null : union;
}

// Walk a dotted issue path (`comments.2.reason`) down to the subschema that
// governs it. A numeric segment steps into an array's items.
function at(schema: JsonSchema | null, path: readonly string[]): JsonSchema | null {
  if (schema === null) return null;
  const [head, ...rest] = path;
  if (head === undefined) return schema;

  const union = branches(schema);
  if (union !== null) {
    for (const branch of union) {
      const found = at(branch, path);
      if (found !== null) return found;
    }
    return null;
  }
  if (/^\d+$/.test(head)) return schema.items === undefined ? null : at(schema.items, rest);
  const next = new Map(Object.entries(schema.properties ?? {})).get(head);
  return next === undefined ? null : at(next, rest);
}

// The smallest value that satisfies a schema. Used as the "e.g." — a model
// that cannot infer the shape from a type name can copy this and adapt it.
function minimalExample(schema: JsonSchema, depth = 0): unknown {
  if (depth > MAX_DEPTH) return null;
  if (schema.const !== undefined) return schema.const;
  if (schema.enum !== undefined && schema.enum.length > 0) return schema.enum[0];

  const union = branches(schema);
  // The FIRST branch, deliberately: a discriminated union's branches are
  // written most-common-first, and showing all of them is the 8 KB schema
  // again.
  if (union?.[0] !== undefined) return minimalExample(union[0], depth + 1);
  if (schema.allOf?.[0] !== undefined) return minimalExample(schema.allOf[0], depth + 1);

  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case 'object': {
      const properties = new Map(Object.entries(schema.properties ?? {}));
      return Object.fromEntries(
        (schema.required ?? []).map((key) => {
          const property = properties.get(key);
          return [key, property === undefined ? null : minimalExample(property, depth + 1)];
        }),
      );
    }
    case 'array': {
      const count = Math.max(schema.minItems ?? 1, 1);
      const items = schema.items;
      if (items === undefined) return [];
      return Array.from({ length: Math.min(count, 2) }, () => minimalExample(items, depth + 1));
    }
    case 'string': {
      return PLACEHOLDER;
    }
    case 'integer':
    case 'number': {
      return schema.minimum ?? 0;
    }
    case 'boolean': {
      return false;
    }
    case 'null': {
      return null;
    }
    default: {
      return null;
    }
  }
}

// A one-line sketch of what the field IS, ahead of the example — "an array of
// objects", "one of 'approve' | 'reject'". The example alone reads as the only
// legal value; the sketch says it is one of a kind.
function sketch(schema: JsonSchema): string {
  if (schema.const !== undefined) return `exactly ${JSON.stringify(schema.const)}`;
  if (schema.enum !== undefined) {
    return `one of ${schema.enum.map((value) => JSON.stringify(value)).join(' | ')}`;
  }
  const union = branches(schema);
  if (union !== null) return `one of ${String(union.length)} shapes, e.g.`;
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'array') {
    const bound =
      schema.maxItems === undefined ? '' : ` (at most ${String(schema.maxItems)} entries)`;
    return `an array${bound}, e.g.`;
  }
  if (type === 'object') return 'an object, e.g.';
  return `a ${type ?? 'value'}, e.g.`;
}

export interface FieldHint {
  path: string;
  hint: string;
}

// One hint per offending field, deduplicated and capped. The paths come from
// the zod issues, so a field with three violations is hinted once.
export function fieldHints(schema: ZodType, issuePaths: readonly string[]): FieldHint[] {
  const root = jsonSchemaOf(schema);
  if (root === null) return [];
  const out: FieldHint[] = [];
  const seen = new Set<string>();
  for (const path of issuePaths) {
    if (path === '' || seen.has(path)) continue;
    seen.add(path);
    const target = at(root, path.split('.'));
    if (target === null) continue;
    // `minimalExample` returns JSON-representable values only, so this always
    // stringifies — no dead `undefined` branch to guard.
    const example = JSON.stringify(minimalExample(target));
    out.push({ path, hint: `${path} is ${sketch(target)} ${example}` });
    if (out.length >= MAX_HINTED_FIELDS) break;
  }
  return out;
}

// The block appended to a schema denial. Empty when nothing could be rendered
// — a denial without hints is the old denial, never a broken one.
export function shapeHint(schema: ZodType, issuePaths: readonly string[]): string {
  const hints = fieldHints(schema, issuePaths);
  if (hints.length === 0) return '';
  return ` — expected shapes: ${hints.map((entry) => entry.hint).join('; ')}`;
}
