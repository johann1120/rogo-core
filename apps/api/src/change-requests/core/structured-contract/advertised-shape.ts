// Why a submit tool advertises its shape but does not enforce it
// (agent-submit-reliability-and-diagnosis, "the engine's rejection path is
// unreachable").
//
// `buildSubmitTool` used to register the contract's full zod shape as the MCP
// `inputSchema`. Both hosts hand that shape straight to an SDK that validates
// EVERY call against it before the handler runs — the MCP server answers
// `-32602 Invalid arguments for tool submit_design: …`, and the Claude SDK
// does the same. So for a shape violation:
//
//   - the handler's own `contract.schema.safeParse(raw)` never ran;
//   - the engine's `payload fails its schema — …` message never formed;
//   - `recordDecision(decision: 'deny', denyKind: 'schema')` never fired.
//
// The same schema was checked twice and the outer check won every time. On
// 2026-09-21 `solution_architect` was refused 17 times in one run and 4 in
// another, every one of them at that outer check, and not one was audited,
// counted or explained. A complete rejection path — audit decision, message
// format, one place to add a shape and an example — already existed and could
// not be reached.
//
// So the submit tool now advertises the shape and validates nothing. Each
// field becomes `z.unknown()` carrying the ORIGINAL field's JSON schema as
// metadata, optional exactly where the contract's field is optional, which
// means:
//
//   - `tools/list` is byte-for-byte what it was — same properties, same types,
//     same descriptions, same `required`. The model loses no hint. The unit
//     spec compares the two published documents for every contract, so this
//     is checked rather than asserted.
//   - every call reaches `gateSubmit`, whose denial names the field, the
//     expectation and the violation, records a `SubmitRejection` on the draft,
//     and emits the audit decision.
//
// One residue: a REQUIRED key missing entirely is still refused by the host
// SDK, because a shape cannot say "required, but accept undefined" — every zod
// type that accepts `undefined` also drops out of `required`, and lying about
// requiredness in the advertised schema would be worse than the split. That
// case keeps its own emitter at the tool host (`submit.rejected`, layer
// `host`), so the rejection rate is still one number across both layers.

import type { ZodRawShape, ZodType } from 'zod';
import { z } from 'zod';

import { getLogger } from '../../../logger.js';

interface ObjectJsonSchema {
  properties?: Record<string, Record<string, unknown>>;
  required?: string[];
}

// The document the host SDK publishes for this shape. Converted as ONE object
// rather than field by field, because that is the only way `required` and any
// shared `$defs` come out the way the SDK will produce them.
// `{ err }` when the conversion threw, `null` when it held a `$ref`.
function publishedSchema(shape: ZodRawShape): ObjectJsonSchema | { err: unknown } | null {
  try {
    const schema = z.toJSONSchema(z.object(shape), {
      io: 'input',
      unrepresentable: 'any',
    }) as unknown as ObjectJsonSchema & Record<string, unknown>;
    // A `$ref` resolves against the DOCUMENT root, and the root here is the
    // whole tool input. Lifting one property out of a document that carries
    // `$defs` would advertise a dangling pointer, so the whole shape is
    // advertised untyped instead. No contract hits this today; the guard is
    // so a future one fails visibly rather than silently.
    if (JSON.stringify(schema).includes('"$ref"')) return null;
    return schema;
  } catch (error) {
    return { err: error };
  }
}

// One field: `z.unknown()` that PRESENTS as the original type. `optional`
// decides whether the key stays in the published `required` list.
function advertised(property: Record<string, unknown> | undefined, optional: boolean): ZodType {
  const base = property === undefined ? z.unknown() : z.unknown().meta(property);
  return optional ? base.optional() : base;
}

// The shape a submit tool is REGISTERED with: identical to the contract's when
// advertised, permissive when validated.
export function advertisedSubmitShape(shape: ZodRawShape): ZodRawShape {
  const schema = publishedSchema(shape);
  if (schema === null || 'err' in schema) {
    // The submit tool is advertised untyped; the gate still checks the full shape.
    getLogger().warn(
      {
        fields: Object.keys(shape),
        ...(schema === null ? { reason: 'ref' } : { reason: 'threw', err: schema.err }),
      },
      'contract_submit.advertised_shape.unrepresentable',
    );
    return Object.fromEntries(Object.keys(shape).map((key) => [key, z.unknown()]));
  }
  const required = new Set<string>(schema.required);
  const properties = new Map(Object.entries(schema.properties ?? {}));
  return Object.fromEntries(
    Object.keys(shape).map((key) => [key, advertised(properties.get(key), !required.has(key))]),
  );
}
