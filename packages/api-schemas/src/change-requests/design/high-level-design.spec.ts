// The high-level design schema as the model is shown it (_plans/high-level-design/plan.md, 2.1):
// its JSON schema, which every harness hands the model and which the submit tools advertise.
//
// - No `$ref`: one makes the whole submit tool advertise untyped (`advertised-shape.ts`).
// - The view union publishes `type: 'object'`: a bare `oneOf` has arrived as a JSON string.
// - Every field carries a description: that text is the model's only instruction for it.
// - Views name the parent's components by key, and the key pattern is the one parameter.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  COMPONENT_KINDS,
  componentKindSchema,
  designHighLevelDesignSchema,
  epicHighLevelDesignSchema,
  HIGH_LEVEL_DESIGN_VIEW_KINDS,
  highLevelDesignSchema,
} from './high-level-design.js';

// The parts of a JSON schema node these checks read.
interface Node {
  type?: unknown;
  const?: unknown;
  description?: unknown;
  properties?: Record<string, Node>;
  items?: Node;
  oneOf?: Node[];
  anyOf?: Node[];
}

const SCHEMAS = {
  epicHighLevelDesignSchema,
  designHighLevelDesignSchema,
  highLevelDesignSchema,
};

function published(schema: z.ZodType): Node {
  return z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Node;
}

// Every property schema under every `properties`, with its path.
function properties(node: Node | undefined, path = ''): [string, Node][] {
  if (node === undefined) return [];
  const own = Object.entries(node.properties ?? {});
  const children: [string, Node | undefined][] = [
    ...own.map(([key, value]): [string, Node] => [`${path}.${key}`, value]),
    [`${path}/items`, node.items],
    ...(node.oneOf ?? []).map((n, i): [string, Node] => [`${path}/oneOf[${String(i)}]`, n]),
    ...(node.anyOf ?? []).map((n, i): [string, Node] => [`${path}/anyOf[${String(i)}]`, n]),
  ];
  return [
    ...own.map(([key, value]): [string, Node] => [`${path}.${key}`, value]),
    ...children.flatMap(([at, child]) => properties(child, at)),
  ];
}

function viewsItems(): Node | undefined {
  return published(highLevelDesignSchema).properties?.['views']?.items;
}

function changeMap(key: string): unknown {
  return {
    profile: { shape: 'feature', scale: 'small' },
    headline: 'h',
    views: [
      {
        kind: 'change_map',
        title: 't',
        why: 'w',
        components: [{ key, change: 'new' }],
        links: [],
      },
    ],
  };
}

describe('the high-level design schema', () => {
  it.each(Object.entries(SCHEMAS))('%s publishes no $ref, alone or as a tool field', (_, s) => {
    expect(JSON.stringify(published(s))).not.toContain('$ref');
    expect(JSON.stringify(published(z.object({ highLevel: s })))).not.toContain('$ref');
  });

  it('publishes the view union with type object', () => {
    const items = viewsItems();
    expect(items?.type).toBe('object');
    expect(Array.isArray(items?.oneOf)).toBe(true);
  });

  it('describes every field it publishes', () => {
    const fields = properties(published(highLevelDesignSchema));
    // The walk reaches every view's fields, not just the top level.
    expect(fields.length).toBeGreaterThan(60);
    const silent = fields
      .filter(([, schema]) => typeof schema.description !== 'string')
      .map(([path]) => path);
    expect(silent).toEqual([]);
  });

  it('carries exactly the catalog of view kinds', () => {
    const kinds = (viewsItems()?.oneOf ?? []).map((branch) => branch.properties?.['kind']?.const);
    expect(kinds).toEqual([...HIGH_LEVEL_DESIGN_VIEW_KINDS]);
  });

  it('profiles by shape and scale only', () => {
    const profile = published(highLevelDesignSchema).properties?.['profile'];
    expect(Object.keys(profile?.properties ?? {})).toEqual(['shape', 'scale']);
  });

  it('takes the key pattern as its parameter', () => {
    expect(epicHighLevelDesignSchema.safeParse(changeMap('K1')).success).toBe(true);
    expect(epicHighLevelDesignSchema.safeParse(changeMap('P1')).success).toBe(false);
    expect(designHighLevelDesignSchema.safeParse(changeMap('P1')).success).toBe(true);
    expect(designHighLevelDesignSchema.safeParse(changeMap('K1')).success).toBe(false);
    expect(highLevelDesignSchema.safeParse(changeMap('K1')).success).toBe(true);
    expect(highLevelDesignSchema.safeParse(changeMap('P1')).success).toBe(true);
    expect(highLevelDesignSchema.safeParse(changeMap('C1')).success).toBe(false);
  });

  it('takes no views, and at most three', () => {
    const none = { profile: { shape: 'chore', scale: 'small' }, headline: 'h', views: [] };
    expect(highLevelDesignSchema.safeParse(none).success).toBe(true);
    const one = changeMap('P1') as { views: unknown[] };
    const four = { ...one, views: [...one.views, ...one.views, ...one.views, ...one.views] };
    expect(highLevelDesignSchema.safeParse(four).success).toBe(false);
  });
});

describe('componentKindSchema', () => {
  it('describes each runtime role, and lists the same ones as COMPONENT_KINDS', () => {
    const branches = published(componentKindSchema).anyOf ?? [];
    expect(branches.map((b) => b.const)).toEqual([...COMPONENT_KINDS]);
    for (const branch of branches) expect(typeof branch.description).toBe('string');
  });
});
