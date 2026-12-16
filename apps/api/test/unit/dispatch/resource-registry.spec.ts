import { describe, expect, it } from 'vitest';
import {
  collisionFloor,
  plannedDatabaseKeysFrom,
  plannedDatabaseKeysOf,
} from '../../../src/dispatch/core/overlap-score/floor.js';
import { resourceFact } from '../../../src/dispatch/core/overlap-score/resources/facts.js';
import {
  defaultOverlapResources,
  ResourceRegistry,
} from '../../../src/dispatch/core/overlap-score/resources/index.js';
import { workflowVersionCollision } from '../../../src/dispatch/core/overlap-score/resources/rules.js';
import type {
  CollisionRule,
  ResourceExtractor,
  ResourceInput,
} from '../../../src/dispatch/core/overlap-score/resources/types.js';

const unsupported: ResourceInput = {
  changes: [{ path: 'schema.graphql', before: null, after: 'type Payment { id: ID! }' }],
};

describe('registered resource extraction and collision rules', () => {
  it('retains unknowns for malformed, unsupported and unavailable sources', () => {
    expect(defaultOverlapResources.extract(unsupported).unknown).toMatchObject([
      { path: 'schema.graphql', reason: 'unsupported_source' },
    ]);
    const broken = defaultOverlapResources.extract({
      changes: [{ path: 'schema.prisma', before: null, after: 'model Payment {\n id String @id' }],
    });
    expect(broken.facts).toEqual([]);
    expect(broken.unknown).toMatchObject([{ reason: 'malformed_source' }]);
    const comment = defaultOverlapResources.extract({
      changes: [
        {
          path: 'bad.sql',
          before: null,
          after: '/* ALTER TABLE payments ADD COLUMN paid BOOLEAN;',
        },
      ],
    });
    expect(comment.facts).toEqual([]);
    expect(comment.unknown).toMatchObject([{ reason: 'malformed_source' }]);
  });
  it('keeps comment delimiters inside quoted values and line comments from hiding known SQL targets', () => {
    for (const text of [
      "ALTER TABLE payments ADD COLUMN note TEXT DEFAULT '/*';",
      '-- /*\nALTER TABLE payments ADD COLUMN paid BOOLEAN;',
    ]) {
      const read = defaultOverlapResources.extract({
        changes: [{ path: 'valid.sql', before: null, after: text }],
      });
      expect(read.facts.map((fact) => fact.key)).toEqual(['table:["public","payments"]']);
      expect(read.unknown).toEqual([]);
    }
  });
  it('keeps nested unclosed block comments unknown even after a stray terminator', () => {
    for (const text of [
      '/* outer /* nested */ ALTER TABLE payments ADD COLUMN paid BOOLEAN;',
      '*/ /* ALTER TABLE payments ADD COLUMN paid BOOLEAN;',
    ]) {
      const read = defaultOverlapResources.extract({
        changes: [{ path: 'bad.sql', before: null, after: text }],
      });
      expect(read.facts).toEqual([]);
      expect(read.unknown).toMatchObject([{ reason: 'malformed_source' }]);
    }
  });
  it('adds a new format and pure collision rule only by registration', () => {
    const reader: ResourceExtractor = {
      id: 'graphql-contract',
      version: '1',
      description: 'Reads a GraphQL contract.',
      extract: (input) => ({
        facts: input.changes
          .filter((change) => change.path.endsWith('.graphql'))
          .map((change, i) =>
            resourceFact('graphql-contract', 'graphql', 'Payment', change.path, 'committed', i),
          ),
        unknown: [],
        handledPaths: input.changes
          .filter((change) => change.path.endsWith('.graphql'))
          .map((change) => change.path),
        handledTargets: [],
      }),
    };
    const rule: CollisionRule = {
      id: 'same-graphql-contract',
      version: '1',
      condition: 'Both sides change Payment.',
      description: 'Both sides change the same GraphQL contract.',
      evaluate: ({ left, right }) =>
        left.facts.some((fact) => fact.kind === 'graphql') &&
        right.facts.some((fact) => fact.kind === 'graphql')
          ? 'Shared GraphQL contract.'
          : null,
    };
    const extended = defaultOverlapResources.with({ extractors: [reader], rules: [rule] });
    expect(extended.policyIdentity()).not.toBe(defaultOverlapResources.policyIdentity());
    expect(extended.guidance().join('\n')).toContain(rule.description);
    expect(extended.extract(unsupported).unknown).toEqual([]);
    expect(collisionFloor({ left: unsupported, right: unsupported }, extended)).toBe(
      'Shared GraphQL contract.',
    );
    expect(collisionFloor({ left: unsupported, right: unsupported })).toBeNull();
    const stale = defaultOverlapResources.extract(unsupported);
    expect(extended.collision({ left: stale, right: stale })).toBeNull();
  });
  it('projects only planned database identities from one combined extraction', () => {
    const targets = [
      { kind: 'prisma_model' as const, path: 'schema.prisma', model: 'Payment' },
      { kind: 'sql_table' as const, schema: 'ledger', table: 'payments' },
    ];
    const sources = new Map([
      [
        'schema.prisma',
        'model Payment {\n id String @id\n @@map("payments")\n @@schema("ledger")\n}\n',
      ],
    ]);
    const captured = defaultOverlapResources.extract({
      changes: [
        {
          path: 'change.sql',
          before: null,
          after: 'ALTER TABLE unrelated ADD COLUMN flag BOOLEAN;',
        },
      ],
      plannedTargets: targets,
      sources,
      databaseKeys: ['table:["legacy","retained"]'],
    });
    expect(plannedDatabaseKeysFrom(captured)).toEqual(plannedDatabaseKeysOf(targets, sources));
    expect(plannedDatabaseKeysFrom(captured)).toEqual([
      'model:schema.prisma:Payment',
      'table:["ledger","payments"]',
    ]);
  });
  it('derives policy changes from a rule version without changing a consumer constant', () => {
    expect(
      defaultOverlapResources
        .with({ rules: [{ ...workflowVersionCollision, version: '2' }] })
        .policyIdentity(),
    ).not.toBe(defaultOverlapResources.policyIdentity());
  });
  it('copies registration state before binding reader and rule callbacks', () => {
    const reader = {
      id: 'retained',
      version: '1',
      description: 'Retained config.',
      selected: 'old',
      extract(this: { selected: string }) {
        return {
          facts: [resourceFact('retained', 'extension', this.selected, 'one.ext', 'committed', 0)],
          unknown: [],
          handledPaths: ['one.ext'],
          handledTargets: [],
        };
      },
    };
    const rule = {
      id: 'retained-rule',
      version: '1',
      condition: 'Retained condition.',
      description: 'Retained comparison.',
      answer: 'old',
      evaluate(this: { answer: string }) {
        return this.answer;
      },
    };
    const registry = new ResourceRegistry([reader], [rule]);
    const policy = registry.policyIdentity();
    reader.selected = 'new';
    reader.version = '2';
    rule.answer = 'new';
    const extracted = registry.extract({ changes: [] });
    expect(extracted.facts[0]?.key).toBe('old');
    expect(registry.collision({ left: extracted, right: extracted })).toBe('old');
    expect(registry.policyIdentity()).toBe(policy);
  });
});
