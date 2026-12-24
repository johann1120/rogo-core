// The submit tool advertises its contract's shape and enforces none of it.
//
// Both halves matter and they pull against each other, so both are pinned
// here. If the advertising drifts, the model is shown a different shape than
// the one it is held to. If the enforcement comes back, every rejection goes
// back to being an unexplained `-32602` from the host SDK that Rogo never
// sees, never records and never corrects — the failure this whole change
// exists to end.

import { designAssumptionsSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as z4mini from 'zod/v4-mini';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { advertisedSubmitShape } from '../../../src/change-requests/core/structured-contract/advertised-shape.js';
import { outputSchemaSection } from '../../../src/change-requests/core/structured-contract/index.js';
import { listStructuredContracts } from '../../../src/change-requests/core/structured-contract/registry.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

// Exactly what the MCP SDK publishes in `tools/list` for a raw shape
// (`toJsonSchemaCompat` → zod-mini's `toJSONSchema`, draft-7, input side).
function published(shape: z.ZodRawShape): unknown {
  return z4mini.toJSONSchema(z.object(shape), { target: 'draft-7', io: 'input' });
}

// The object shape a contract's schema exposes, unwrapping the one wrapper
// that appears in the registry (a `.refine()`d object keeps `.shape` in zod 4).
function objectShape(schema: unknown): z.ZodRawShape | undefined {
  const s = schema as { shape?: z.ZodRawShape; def?: { innerType?: unknown } };
  if (s.shape !== undefined) return s.shape;
  return s.def?.innerType === undefined ? undefined : objectShape(s.def.innerType);
}

describe('advertisedSubmitShape', () => {
  const strict = {
    assumptions: z
      .object({ none: z.boolean(), items: z.array(z.string()).max(8) })
      .describe('what you assume'),
    context: z.array(z.string()).max(8),
    summary: z.string().min(1),
  };

  it('publishes the same JSON schema as the strict shape, required included', () => {
    const before = published(strict) as { required?: string[] };
    expect(published(advertisedSubmitShape(strict))).toEqual(before);
    expect(before.required).toEqual(['assumptions', 'context', 'summary']);
  });

  it('accepts what the strict shape refuses — the engine does the judging', () => {
    const loose = z.object(advertisedSubmitShape(strict));
    const paragraph = {
      assumptions: 'a paragraph instead of an object',
      context: 'prose; joined; with semicolons',
      summary: 'x',
    };
    expect(loose.safeParse(paragraph).success).toBe(true);
    expect(z.object(strict).safeParse(paragraph).success).toBe(false);
  });

  it('hands the raw value through untouched, so the gate judges what was sent', () => {
    const loose = z.object(advertisedSubmitShape({ a: z.string() }));
    expect(loose.parse({ a: { nested: [1, 2] } })).toEqual({ a: { nested: [1, 2] } });
  });
});

// A field whose published schema names no `type` arrives as a JSON STRING. On
// the rig (cr:test, 2026-09-24) `submit_design`'s `assumptions` — a bare
// `oneOf` — carried a valid object as text on all ten submits, `{}` included,
// while every typed sibling arrived as an object; each was refused `expected
// object, received string` and the step failed.
describe('solution_design: what the model is shown names every field’s type', () => {
  registerActivityContracts();

  it('publishes a type for every submit_design field, assumptions included', () => {
    const contract = listStructuredContracts().find((c) => c.id === 'solution_design@1');
    const config = contract?.buildTools({
      worktreePath: '/work/tree',
      crDocsDir: '/work/tree/_rogo/change-requests/CR-1-x',
      activityRecordId: 'ar-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      planPhaseId: null,
      persister: new FakeArtifactPersister(createInMemoryStore()),
      priorOutputs: {},
    });
    const submit = config?.sessionTools.tools.find((t) => t.name === contract?.submitTool);
    expect(submit).toBeDefined();

    interface PublishedProperty {
      type?: unknown;
      oneOf?: unknown[];
    }
    const doc = published(submit?.inputSchema ?? {}) as {
      properties: { assumptions?: PublishedProperty } & Record<string, PublishedProperty>;
    };
    const untyped = Object.entries(doc.properties)
      .filter(([, property]) => property.type === undefined)
      .map(([key]) => key);
    expect(untyped).toEqual([]);
    expect(doc.properties.assumptions?.type).toBe('object');
    expect(doc.properties.assumptions?.oneOf).toHaveLength(2);
  });

  it('changes nothing the schema accepts or refuses', () => {
    expect(designAssumptionsSchema.safeParse('a paragraph instead of an object').success).toBe(
      false,
    );
    expect(designAssumptionsSchema.safeParse({}).success).toBe(false);
    expect(
      designAssumptionsSchema.safeParse({ none: false, items: [{ assumption: 'x' }] }).success,
    ).toBe(true);
    expect(
      designAssumptionsSchema.safeParse({ none: true, reason: ['nothing assumed'] }).success,
    ).toBe(true);
  });
});

describe('every registered contract', () => {
  registerActivityContracts();
  const contracts = listStructuredContracts();

  it('registers at least one contract (guards against a vacuous sweep)', () => {
    expect(contracts.length).toBeGreaterThan(0);
  });

  for (const contract of contracts) {
    it(`${contract.id}: advertises its schema unchanged`, () => {
      const shape = objectShape(contract.schema);
      // A schema with no object shape advertises nothing per-field; the
      // key-coverage sweep in contract-advertised-shape.spec.ts covers it.
      if (shape === undefined) return;
      expect(published(advertisedSubmitShape(shape))).toEqual(published(shape));
    });
  }
});

// Caps the model is held to must be caps the model can SEE (pipeline-efficiency
// #1c) — in the submit tool's published schema and in the prompt's output-schema
// section alike. A per-field `max` shows as `maxLength`. A cap on ALL of a
// list's entries together is a `superRefine` beside the schema, which JSON
// schema cannot express, so it rides in the field's description.
type JsonNode = Record<string, unknown>;

function publishedFor(contractId: string): JsonNode {
  const contract = listStructuredContracts().find((c) => c.id === contractId);
  if (contract === undefined) throw new Error(`no contract ${contractId}`);
  const config = contract.buildTools({
    worktreePath: '/work/tree',
    crDocsDir: '/work/tree/_rogo/change-requests/CR-1-x',
    activityRecordId: 'ar-1',
    changeRequestId: 'cr-1',
    phaseId: null,
    planPhaseId: null,
    persister: new FakeArtifactPersister(createInMemoryStore()),
    priorOutputs: {},
  });
  const submit = config.sessionTools.tools.find((t) => t.name === contract.submitTool);
  return published(submit?.inputSchema ?? {}) as JsonNode;
}

function promptSection(contractId: string): string {
  const contract = listStructuredContracts().find((c) => c.id === contractId);
  if (contract === undefined) throw new Error(`no contract ${contractId}`);
  return outputSchemaSection(contract);
}

// Every schema node published under a property of this name, however deep.
function propertiesNamed(node: unknown, name: string): JsonNode[] {
  if (node === null || typeof node !== 'object') return [];
  const record = node as JsonNode;
  const properties = Object.entries((record['properties'] ?? {}) as Record<string, JsonNode>);
  const own = properties.filter(([key]) => key === name).map(([, value]) => value);
  return [...own, ...Object.values(record).flatMap((value) => propertiesNamed(value, name))];
}

function descriptions(nodes: JsonNode[]): string[] {
  return nodes.map((node) => {
    const description = node['description'];
    return typeof description === 'string' ? description : '';
  });
}

describe('caps are visible where the model reads the schema', () => {
  registerActivityContracts();

  const totals: { contract: string; field: string; total: number }[] = [
    { contract: 'developer@1', field: 'summary', total: 4000 },
    { contract: 'code_review@1', field: 'summary', total: 4000 },
    { contract: 'code_review@1', field: 'finding', total: 2000 },
    { contract: 'code_review@1', field: 'evidence', total: 1000 },
    { contract: 'cr_review@1', field: 'comments', total: 4000 },
    { contract: 'cr_review@1', field: 'description', total: 2000 },
  ];

  for (const { contract, field, total } of totals) {
    it(`${contract}: ${field} states its ${String(total)}-character total`, () => {
      const note = `At most ${String(total)} characters across all entries together.`;
      const nodes = propertiesNamed(publishedFor(contract), field);
      expect(descriptions(nodes).some((d) => d.includes(note))).toBe(true);
      expect(promptSection(contract)).toContain(note);
    });
  }

  it('developer@1: each file summary states its 1000-character total', () => {
    const note = 'At most 1000 characters across all entries together.';
    const fileChanges = propertiesNamed(publishedFor('developer@1'), 'fileChanges');
    const perFile = fileChanges.flatMap((node) => propertiesNamed(node, 'summary'));
    expect(descriptions(perFile).some((d) => d.includes(note))).toBe(true);
  });

  // The structural caps — fields a gate or a later step reads — keep refusing,
  // so each has to be on the published schema as `maxLength`.
  const structural: { contract: string; field: string; max: number; list?: true }[] = [
    { contract: 'planning_triage@1', field: 'beyondCode', max: 200, list: true },
    { contract: 'release_plan@1', field: 'beyondCode', max: 200, list: true },
    { contract: 'release_plan@1', field: 'reason', max: 500 },
    { contract: 'solution_design@1', field: 'where', max: 200 },
    // An interface or data-model change's text: the detailed design's since the design split
    // (_plans/mvp-rework/07-design-split.md).
    { contract: 'detailed_design@1', field: 'change', max: 400 },
  ];

  for (const { contract, field, max, list } of structural) {
    it(`${contract}: ${field} publishes maxLength ${String(max)}`, () => {
      // Every free-text node of that name (an enum that shares the name, like a
      // component's `change` kind, is not prose and carries no length).
      const texts = propertiesNamed(publishedFor(contract), field)
        .map((node) => (list === true ? (node['items'] as JsonNode | undefined) : node))
        .filter((node) => node?.['type'] === 'string' && node['enum'] === undefined);
      expect(texts.length).toBeGreaterThan(0);
      for (const node of texts) {
        expect(node?.['maxLength'], `${contract} ${field}`).toBe(max);
      }
    });
  }
});
