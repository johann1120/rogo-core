import { describe, expect, it } from 'vitest';
import {
  resourceFact,
  unknownResource,
} from '../../src/dispatch/core/overlap-score/resources/facts.js';
import type {
  ResourceExtractor,
  ResourceInput,
  ResourceRead,
} from '../../src/dispatch/core/overlap-score/resources/types.js';

export interface ResourceExtractorCase {
  name: string;
  input: ResourceInput;
  expected: ResourceRead;
}
const prismaInput: ResourceInput = {
  changes: [
    {
      path: 'schema.prisma',
      before: null,
      after: 'model Payment {\n id String @id\n @@map("payments")\n @@schema("ledger")\n}\n',
    },
  ],
};
const missingInput: ResourceInput = {
  changes: [],
  plannedTargets: [{ kind: 'citation', path: 'schema.prisma', symbol: 'Payment' }],
  sources: new Map(),
};
export const PRISMA_RESOURCE_CASES: readonly ResourceExtractorCase[] = [
  {
    name: 'mapped model and table provenance',
    input: prismaInput,
    expected: {
      facts: [
        resourceFact(
          'prisma-models',
          'database',
          'model:schema.prisma:Payment',
          'schema.prisma',
          'committed',
          0,
        ),
        resourceFact(
          'prisma-models',
          'database',
          'table:["ledger","payments"]',
          'schema.prisma',
          'committed',
          0,
        ),
      ],
      unknown: [],
      handledPaths: ['schema.prisma'],
      handledTargets: [],
    },
  },
  {
    name: 'missing legacy source is unknown',
    input: missingInput,
    expected: {
      facts: [],
      unknown: [unknownResource('prisma-models', 'schema.prisma', 'planned', 'source_unavailable')],
      handledPaths: [],
      handledTargets: [0],
    },
  },
];
export const SQL_RESOURCE_CASES: readonly ResourceExtractorCase[] = [
  {
    name: 'write target excludes referenced table',
    input: {
      changes: [
        {
          path: 'one.sql',
          before: null,
          after: 'CREATE TABLE refunds (payment INT REFERENCES payments(id));',
        },
      ],
    },
    expected: {
      facts: [
        resourceFact(
          'sql-targets',
          'database',
          'table:["public","refunds"]',
          'one.sql',
          'committed',
          0,
        ),
      ],
      unknown: [],
      handledPaths: ['one.sql'],
      handledTargets: [],
    },
  },
  {
    name: 'unclosed comment cannot prove a write',
    input: {
      changes: [
        {
          path: 'bad.sql',
          before: null,
          after: '/* ALTER TABLE payments ADD COLUMN paid BOOLEAN;',
        },
      ],
    },
    expected: {
      facts: [],
      unknown: [unknownResource('sql-targets', 'bad.sql', 'committed', 'malformed_source')],
      handledPaths: ['bad.sql'],
      handledTargets: [],
    },
  },
];
export const WORKFLOW_RESOURCE_CASES: readonly ResourceExtractorCase[] = [
  {
    name: 'numeric workflow version increase',
    input: {
      changes: [
        { path: 'version.ts', before: 'WORKFLOW_VERSION = 4', after: 'WORKFLOW_VERSION = 5' },
      ],
    },
    expected: {
      facts: [
        resourceFact(
          'workflow-version',
          'workflow_version',
          'WORKFLOW_VERSION',
          'version.ts',
          'committed',
          0,
        ),
      ],
      unknown: [],
      handledPaths: ['version.ts'],
      handledTargets: [],
    },
  },
  {
    name: 'non-numeric version remains unknown',
    input: {
      changes: [
        { path: 'version.ts', before: 'WORKFLOW_VERSION = old', after: 'WORKFLOW_VERSION = next' },
      ],
    },
    expected: {
      facts: [],
      unknown: [
        unknownResource('workflow-version', 'version.ts', 'committed', 'unsupported_source'),
      ],
      handledPaths: ['version.ts'],
      handledTargets: [],
    },
  },
];

export function resourceExtractorContract(
  name: string,
  reader: ResourceExtractor,
  cases: readonly ResourceExtractorCase[],
): void {
  describe(`Resource extractor — ${name}`, () => {
    for (const fixture of cases)
      it(fixture.name, () => {
        const first = reader.extract(fixture.input);
        expect(first).toEqual(fixture.expected);
        const fact = first.facts[0];
        if (fact !== undefined) Reflect.set(fact, 'key', 'changed by a caller');
        expect(reader.extract(fixture.input)).toEqual(fixture.expected);
      });
  });
}
