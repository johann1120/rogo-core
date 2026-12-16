// A denial has to be repairable from the denial alone.
//
// On 2026-09-21 `solution_architect` was told, seventeen times, `assumptions:
// expected object, received string`. It was never shown the object. The model
// does receive the full JSON schema in its prompt, but by repair time that is
// ~8 KB back and a 27B model re-derives nothing from it — it re-sent the same
// paragraph until a ceiling stopped the run. These pin the repair.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { denialReason } from '../../../src/change-requests/core/structured-contract/build-config.js';
import {
  fieldHints,
  shapeHint,
} from '../../../src/change-requests/core/structured-contract/rejection-hint.js';

// The two fields that actually failed on the rig, in their real shapes.
const assumptions = z.discriminatedUnion('none', [
  z.object({ none: z.literal(false), items: z.array(z.string()).max(8) }),
  z.object({ none: z.literal(true), reason: z.array(z.string()).max(4) }),
]);
const schema = z.object({
  assumptions,
  context: z.array(z.string()).max(8),
  verdict: z.enum(['approve', 'reject']),
  attempts: z.number().int().min(1),
});

function hintFor(field: string): string {
  return fieldHints(schema, [field])[0]?.hint ?? '';
}

describe('fieldHints', () => {
  it('shows an object field as a valid object, not as the word "object"', () => {
    const hint = hintFor('assumptions');
    expect(hint).toContain('assumptions is');
    // The example must be JSON the model can copy, with the discriminator set.
    const example = JSON.parse(hint.slice(hint.indexOf('{'))) as Record<string, unknown>;
    expect(example).toHaveProperty('none');
    expect(assumptions.safeParse(example).success).toBe(true);
  });

  it('shows an array field as an array, and names its ceiling', () => {
    const hint = hintFor('context');
    expect(hint).toContain('an array');
    expect(hint).toContain('at most 8 entries');
    expect(hint).toContain('["string"]');
  });

  it('lists an enum by its members rather than inventing one', () => {
    expect(hintFor('verdict')).toContain('one of "approve" | "reject"');
  });

  it('respects a numeric minimum', () => {
    expect(hintFor('attempts')).toContain('1');
  });

  it('walks into an array element by its index', () => {
    const nested = z.object({ comments: z.array(z.object({ reason: z.string() })) });
    expect(fieldHints(nested, ['comments.1.reason'])[0]?.hint).toContain('comments.1.reason is a');
  });

  it('says nothing about a field it cannot resolve, rather than guessing', () => {
    expect(fieldHints(schema, ['nope', ''])).toEqual([]);
    expect(shapeHint(schema, ['nope'])).toBe('');
  });

  it('caps how many fields it names — a denial nobody reads helps nobody', () => {
    const wide = z.object(
      Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, z.string()])),
    );
    expect(
      fieldHints(
        wide,
        Array.from({ length: 12 }, (_, i) => `f${i}`),
      ),
    ).toHaveLength(4);
  });

  it('deduplicates: a field with three violations is hinted once', () => {
    expect(fieldHints(schema, ['context', 'context', 'context'])).toHaveLength(1);
  });
});

describe('denialReason', () => {
  it('carries the violations AND the shapes, so the model can repair in one round', () => {
    const parsed = schema.safeParse({
      assumptions: 'we assume the api is stable',
      context: 'a paragraph; joined; with semicolons',
      verdict: 'approve',
      attempts: 1,
    });
    if (parsed.success) throw new Error('expected the payload to be refused');

    const message = denialReason('submit_design', parsed.error.issues, schema);
    expect(message).toContain('submit_design schema invalid');
    expect(message).toContain('expected shapes:');
    expect(message).toContain('assumptions is');
    expect(message).toContain('context is an array');
  });

  it('without a schema it is exactly the denial it always was', () => {
    const parsed = schema.safeParse({ context: [], verdict: 'approve', attempts: 1 });
    if (parsed.success) throw new Error('expected the payload to be refused');
    expect(denialReason('submit_design', parsed.error.issues)).not.toContain('expected shapes');
  });
});
