// Every `facts()` list opens with its summary (_plans/reason-lists-headline-first.md),
// and the only place a model is asked for it is the field's description — the
// JSON schema every harness hands the model. `facts()` appends `SUMMARY` to
// whatever description a field passes; this holds every exported schema to
// it, on the JSON schema the model is actually shown (the input side, as the
// submit tools advertise it), so a field that slipped the rule — a facts list
// built some other way, or re-described after `facts()` — shows up here.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as exported from '../index.js';
import { isFactsSchema, SUMMARY } from './common.js';

interface FactsNode {
  readonly schema: unknown;
  readonly path: string;
  readonly description: string | undefined;
}

// Every `facts()` node in one schema's JSON schema, with its description.
function factsNodes(schema: z.ZodType): FactsNode[] {
  const found: FactsNode[] = [];
  z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    override: (ctx) => {
      if (!isFactsSchema(ctx.zodSchema)) return;
      found.push({
        schema: ctx.zodSchema,
        path: ctx.path.join('.'),
        description: ctx.jsonSchema.description,
      });
    },
  });
  return found;
}

// Every zod schema the package exports, by its export name.
const schemas: [string, z.ZodType][] = [];
for (const [name, value] of Object.entries(exported)) {
  if (value instanceof z.ZodType) schemas.push([name, value]);
}

// The schemas a model submits through a `submit_*` tool. Each carries at
// least one facts list.
const SUBMIT_SCHEMAS = [
  'submitAssessmentSchema',
  'submitCodeReviewSchema',
  'submitDesignSchema',
  'submitDetailedDesignSchema',
  'submitDesignTriageSchema',
  'submitFileChangesSchema',
  'submitPlanReviewSchema',
  'submitPlanningTriageSchema',
  'submitRefutationSchema',
  'submitReleasePlanSchema',
  'submitReviewSchema',
  'designReviewVerdictSchema',
  'proposalSchema',
  // `submit_merge_resolution` (_plans/merge-conflict-with-main.md 2.2).
  'submitMergeResolutionSchema',
] as const;

// The `facts()` fields declared today, counted once each. A floor, not an
// exact count: a new facts field passes; one that stops being a `facts()`
// list (or stops being reachable from an export) trips it.
const FACTS_FIELDS = 40;

describe('the summary rule', () => {
  it('is carried on every facts() field of every exported schema', () => {
    const missing = schemas.flatMap(([name, schema]) =>
      factsNodes(schema)
        .filter((node) => node.description?.includes(SUMMARY) !== true)
        .map((node) => `${name}: ${node.path}`),
    );
    expect(missing).toEqual([]);
  });

  it('reaches every facts() field declared', () => {
    const distinct = new Set(
      schemas.flatMap(([, schema]) => factsNodes(schema)).map((n) => n.schema),
    );
    expect(distinct.size).toBeGreaterThanOrEqual(FACTS_FIELDS);
  });

  it.each(SUBMIT_SCHEMAS)('%s asks for it on every facts list it carries', (name) => {
    const schema = new Map(schemas).get(name);
    expect(schema).toBeDefined();
    const nodes = schema === undefined ? [] : factsNodes(schema);
    expect(nodes.length).toBeGreaterThan(0);
    for (const node of nodes) expect(node.description).toContain(SUMMARY);
  });

  it('comes after the field’s own words and before its total', () => {
    const description = factsNodes(
      z.object({ f: exported.facts({ describe: 'Own words.', total: 90 }) }),
    )[0]?.description;
    expect(description).toBe(`Own words. ${SUMMARY} ${exported.factsTotalNote(90)}`);
  });
});
