// Generic lossless shape repairs (pipeline-efficiency #1g): the pure pass, and
// the submit gate that runs it before judging a payload.
//
// The properties that matter:
//   • each of the three repairs applies where the value converts without a
//     guess, and a JSON array in a string becomes that array, not a list
//     holding its text;
//   • a repair that does not clear the issue at its path is NOT kept — the
//     schema refuses the value as sent, with the reason the model needs;
//   • nested paths and array entries are reached, and the input is never
//     mutated;
//   • through `gateSubmit`, the draft, the gate and the handler all see the
//     repaired payload, and a payload that passes after repairs records no
//     rejection.

import type { SubmitRejection } from '@rogo/api-schemas';
import { submitDesignTriageSchema, submitPlanningTriageSchema } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { SessionToolDefinition } from '../../../src/agent-execution/core/ports/session-tools.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/index.js';
import {
  gateSubmit,
  repairShape,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { getLogger } from '../../../src/logger.js';

const schema = z.object({
  questions: z.object({
    forDesign: z.array(z.object({ id: z.string(), location: z.string().optional() })).default([]),
  }),
  tags: z.array(z.string().max(20)).default([]),
  items: z.array(z.object({ name: z.string(), note: z.string().optional() })).default([]),
  note: z.string().optional(),
  title: z.string(),
});

describe('repairShape — each repair', () => {
  it('parses a JSON object sent as a string where an object is expected', () => {
    const sent = { questions: '{"forDesign": [{"id": "Q1"}]}', title: 't' };
    const result = repairShape(schema, sent);
    expect(result.repairs).toEqual([{ path: 'questions', kind: 'json_in_string' }]);
    expect(result.payload['questions']).toEqual({ forDesign: [{ id: 'Q1' }] });
    expect(schema.safeParse(result.payload).success).toBe(true);
  });

  it('parses a JSON array sent as a string — the array, not a list holding its text', () => {
    const result = repairShape(schema, { questions: {}, tags: '["a", "b"]', title: 't' });
    expect(result.repairs).toEqual([{ path: 'tags', kind: 'json_in_string' }]);
    expect(result.payload['tags']).toEqual(['a', 'b']);
  });

  it('drops null at an optional key', () => {
    const result = repairShape(schema, { questions: {}, note: null, title: 't' });
    expect(result.repairs).toEqual([{ path: 'note', kind: 'null_dropped' }]);
    expect('note' in result.payload).toBe(false);
    expect(schema.safeParse(result.payload).success).toBe(true);
  });

  it('drops null at a key with a default, so the default applies', () => {
    const result = repairShape(schema, { questions: {}, tags: null, title: 't' });
    expect(result.repairs).toEqual([{ path: 'tags', kind: 'null_dropped' }]);
    expect(schema.parse(result.payload).tags).toEqual([]);
  });

  it('wraps one string where a list of strings is expected', () => {
    const result = repairShape(schema, { questions: {}, tags: 'solo', title: 't' });
    expect(result.repairs).toEqual([{ path: 'tags', kind: 'string_to_list' }]);
    expect(result.payload['tags']).toEqual(['solo']);
  });

  it('keeps the list of one when only the entry’s CONTENT is wrong, so the real issue is named', () => {
    const result = repairShape(schema, { questions: {}, tags: 'x'.repeat(30), title: 't' });
    expect(result.repairs).toEqual([{ path: 'tags', kind: 'string_to_list' }]);
    const parsed = schema.safeParse(result.payload);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['tags.0']);
  });

  it('leaves a payload that already parses untouched — the same object back', () => {
    const sent = { questions: {}, title: 't' };
    const result = repairShape(schema, sent);
    expect(result.repairs).toEqual([]);
    expect(result.payload).toBe(sent);
  });
});

describe('repairShape — a repair that does not fix the issue is not applied', () => {
  it('does not drop null at a required key', () => {
    const sent = { questions: {}, title: null };
    const result = repairShape(schema, sent);
    expect(result.repairs).toEqual([]);
    expect(result.payload).toBe(sent);
  });

  it('does not wrap a string into a list of objects', () => {
    const result = repairShape(schema, { questions: {}, items: 'one item', title: 't' });
    expect(result.repairs).toEqual([]);
    expect(result.payload['items']).toBe('one item');
  });

  it('does not parse JSON into the wrong container', () => {
    const result = repairShape(schema, { questions: '[{"id": "Q1"}]', title: 't' });
    expect(result.repairs).toEqual([]);
    expect(result.payload['questions']).toBe('[{"id": "Q1"}]');
  });

  it('does not touch prose where an object is expected', () => {
    const result = repairShape(schema, { questions: 'none for design', title: 't' });
    expect(result.repairs).toEqual([]);
  });

  it('does not coerce a value of another kind (a number where a string is expected)', () => {
    const result = repairShape(schema, { questions: {}, title: 42 });
    expect(result.repairs).toEqual([]);
  });
});

describe('repairShape — nested paths and arrays', () => {
  it('reaches an optional key inside an array entry', () => {
    const sent = {
      questions: {},
      items: [{ name: 'a' }, { name: 'b', note: null }],
      title: 't',
    };
    const result = repairShape(schema, sent);
    expect(result.repairs).toEqual([{ path: 'items.1.note', kind: 'null_dropped' }]);
    expect(result.payload['items']).toEqual([{ name: 'a' }, { name: 'b' }]);
  });

  it('repairs what a first repair reveals, in a second pass', () => {
    const sent = {
      questions: '{"forDesign": [{"id": "Q1", "location": null}]}',
      title: 't',
    };
    const result = repairShape(schema, sent);
    expect(result.repairs).toEqual([
      { path: 'questions', kind: 'json_in_string' },
      { path: 'questions.forDesign.0.location', kind: 'null_dropped' },
    ]);
    expect(schema.safeParse(result.payload).success).toBe(true);
  });

  it('repairs several paths in one pass and never mutates what was sent', () => {
    const sent = { questions: '{}', tags: 'one', note: null, title: 't' };
    const before = structuredClone(sent);
    const result = repairShape(schema, sent);
    const paths = result.repairs.map((r) => r.path).toSorted((a, b) => a.localeCompare(b));
    expect(paths).toEqual(['note', 'questions', 'tags']);
    expect(sent).toEqual(before);
  });

  it('parses a JSON object for a union branch', () => {
    const unionSchema = z.object({
      proposal: z
        .union([z.object({ verb: z.literal('defer'), until: z.string() }), z.array(z.string())])
        .nullish(),
    });
    const result = repairShape(unionSchema, { proposal: '{"verb": "defer", "until": "Q3"}' });
    expect(result.repairs).toEqual([{ path: 'proposal', kind: 'json_in_string' }]);
    expect(unionSchema.safeParse(result.payload).success).toBe(true);
  });
});

describe('repairShape — the refusals it was written from', () => {
  // CR-3's design triage: "questions: Invalid input: expected object, received string".
  it('design triage: questions sent as a JSON string', () => {
    const sent = {
      request: { restated: ['Record a payment against an invoice.'] },
      verdict: {
        depth: 'full',
        confidence: 'high',
        reason: ['A persisted shape moves: payments gain a column.'],
      },
      rigor: { readings: [], judgedWithoutDeclaredClass: true },
      questions:
        '{"forDesign": [{"id": "Q1", "question": "Which table owns the balance?"}], "forRequester": []}',
      scopeProposal: null,
    };
    expect(submitDesignTriageSchema.safeParse(sent).success).toBe(false);
    const result = repairShape(submitDesignTriageSchema, sent);
    expect(result.repairs).toEqual([{ path: 'questions', kind: 'json_in_string' }]);
    expect(submitDesignTriageSchema.safeParse(result.payload).success).toBe(true);
  });

  it('planning triage: one beyondCode item sent as a string', () => {
    const sent = {
      request: { restated: ['Record a payment against an invoice.'] },
      designWasSkipped: false,
      phases: [
        { id: 'P1', goal: 'Payments are recorded.', satisfies: ['R1'], beyondCode: 'Migration' },
      ],
      thinnestSlice: { phaseId: 'P1', why: ['It is the whole path.'] },
    };
    const result = repairShape(submitPlanningTriageSchema, sent);
    expect(result.repairs).toEqual([{ path: 'phases.0.beyondCode', kind: 'string_to_list' }]);
    expect(submitPlanningTriageSchema.safeParse(result.payload).success).toBe(true);
  });
});

// ── Through the submit gate ─────────────────────────────────────────────────

type Payload = z.infer<typeof schema>;

function contract(
  overrides: Partial<StructuredContract<Payload, null>> = {},
): StructuredContract<Payload, null> {
  return {
    id: 'shape_test@1',
    activityType: 'shape_test',
    serverName: 'rogo_shape_test',
    submitTool: 'submit_shape_test',
    schema,
    buildTools: () => {
      throw new Error('not used');
    },
    buildGateContext: () => Promise.resolve(null),
    gate: (payload) => (payload.title === 'refuse' ? 'the title says refuse' : null),
    render: () => [],
    scenarios: ['minimal'],
    nullPayload: () => ({ questions: { forDesign: [] }, tags: [], items: [], title: 't' }),
    toOutput: () => ({
      shape: 'structured',
      summary: '',
      contractId: '',
      payload: {},
      documents: [],
    }),
    allowedTools: [],
    disallowedTools: [],
    ...overrides,
  };
}

function harness(c: StructuredContract<Payload, null>) {
  const received: Record<string, unknown>[] = [];
  const rejections: SubmitRejection[] = [];
  const inner: SessionToolDefinition = {
    name: c.submitTool,
    description: '',
    inputSchema: {},
    handler: (raw) => {
      received.push(raw);
      return Promise.resolve({ submitted: true });
    },
  };
  const tool = gateSubmit(inner, c, null, (rejection) => {
    rejections.push(rejection);
    return Promise.resolve();
  });
  return {
    call: (raw: Record<string, unknown>) => tool.handler(raw, {} as never),
    received,
    rejections,
  };
}

describe('gateSubmit — the repaired payload is what everything sees', () => {
  it('accepts a payload that passes after repairs, hands the handler the repaired one, records no rejection', async () => {
    const info = vi.spyOn(getLogger(), 'info');
    const h = harness(contract());
    await h.call({ questions: '{"forDesign": []}', tags: 'solo', note: null, title: 't' });
    expect(h.rejections).toEqual([]);
    expect(h.received).toEqual([{ questions: { forDesign: [] }, tags: ['solo'], title: 't' }]);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: 'shape_test@1',
        accepted: true,
        repairs: expect.arrayContaining([
          { path: 'questions', kind: 'json_in_string' },
          { path: 'tags', kind: 'string_to_list' },
          { path: 'note', kind: 'null_dropped' },
        ]) as unknown,
      }),
      expect.stringContaining('repaired 3 shape slip(s)'),
    );
    info.mockRestore();
  });

  it('judges the repaired payload with the gate too', async () => {
    const h = harness(contract());
    await expect(h.call({ questions: '{}', title: 'refuse' })).rejects.toThrow(
      'the title says refuse',
    );
    // A contract with no `gateFindings` still records a code: the generic one.
    expect(h.rejections).toEqual([{ kind: 'gate', issues: [], codes: ['gate_refused'] }]);
  });

  it('names what is still wrong after the repairs, at its real path', async () => {
    const h = harness(contract());
    await expect(h.call({ questions: '{}', tags: 'x'.repeat(30), title: 't' })).rejects.toThrow(
      /tags\.0: Too big/,
    );
    expect(h.rejections).toEqual([
      { kind: 'schema', issues: [{ path: 'tags.0', code: 'too_big' }], codes: ['too_big'] },
    ]);
    expect(h.received).toEqual([]);
  });

  it('runs before the contract’s normalise, so normalise reads parsed values', async () => {
    const seen: unknown[] = [];
    const h = harness(
      contract({
        normalise: (raw) => {
          seen.push(raw['questions']);
          return raw;
        },
      }),
    );
    await h.call({ questions: '{"forDesign": [{"id": "Q1"}]}', title: 't' });
    expect(seen).toEqual([{ forDesign: [{ id: 'Q1' }] }]);
    expect(h.rejections).toEqual([]);
  });

  it('repairs again after normalise when the schema still refuses', async () => {
    const h = harness(
      contract({
        // A normalise that leaves a repairable slip behind (it re-introduces a
        // null optional) — the second pass still catches it.
        normalise: (raw) => ({ ...raw, note: null }),
      }),
    );
    await h.call({ questions: {}, title: 't' });
    expect(h.received).toEqual([{ questions: {}, title: 't' }]);
    expect(h.rejections).toEqual([]);
  });
});
