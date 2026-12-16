// One answer to "is this file under a document's `paths`" (one-citation-reader-and-shared-helpers
// 7.3): the gate's selector (`select.ts` `crAxesAdmit`), the run audit's `scopeHasPath` and the
// coverage report's catalog read (`coveringNow`, through `coverageReport`) all ask `isUnder`, so
// the audit counts a file reached by exactly the documents the gate selected for it — over the
// same document `paths` / `excludePaths`, written any way an author writes a prefix.

import type { CompiledDocument } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  crAxesAdmit,
  type DocumentCrFacts,
} from '../../../src/governance/core/document-driven-governance/select.js';
import {
  isScoped,
  scopeHasPath,
} from '../../../src/run-insights/core/run-audit/checks/obligation-reads.js';
import {
  type CoverageInput,
  coverageReport,
} from '../../../src/run-insights/core/run-audit/coverage-report.js';

interface Scope {
  readonly paths: string[];
  readonly excludePaths: string[];
}

// Document scopes as authors write them: a folder, its trailing `/`, a `./` prefix, a doubled `/`,
// the repository root (`.`, `''`), one file, an exclusion inside a folder, a sibling sharing a
// prefix, several prefixes.
const SCOPES: readonly Scope[] = [
  { paths: ['src'], excludePaths: [] },
  { paths: ['src/'], excludePaths: [] },
  { paths: ['./src'], excludePaths: [] },
  { paths: ['src//'], excludePaths: [] },
  { paths: ['.'], excludePaths: [] },
  { paths: [''], excludePaths: [] },
  { paths: ['src/a.ts'], excludePaths: [] },
  { paths: ['src'], excludePaths: ['src/gen/'] },
  { paths: ['./'], excludePaths: ['src/gen', 'docs'] },
  { paths: ['src/api'], excludePaths: [] },
  { paths: ['docs', 'src/api/'], excludePaths: ['src/api/legacy'] },
];

// Changed files as git names them.
const FILES: readonly string[] = [
  'src/a.ts',
  'src/api/routes.ts',
  'src/api-v2/routes.ts',
  'src/api/legacy/old.ts',
  'src/gen/types.ts',
  'srcx/a.ts',
  'docs/guide.md',
  'README.md',
  '..x/a.ts',
];

const BLANK_CR: DocumentCrFacts = {
  areas: null,
  changedPaths: null,
  requestKind: null,
  rigor: null,
};

// A path-scoped document: nothing but its paths can keep it from a change.
function documentWith(scope: Scope): CompiledDocument {
  return {
    id: 'rule.scoped',
    title: 'A scoped rule',
    description: 'A scoped rule.',
    kind: 'rule',
    status: 'active',
    concerns: ['logging'],
    activities: { coder: 'Follow it.' },
    excludeActivities: [],
    functionalAreas: [],
    paths: scope.paths,
    excludePaths: scope.excludePaths,
    requestKinds: [],
    severity: 'blocking',
    evidence: 'cite_file',
    delivery: 'inline',
    replaces: [],
    supersededBy: null,
    sourceFile: '_rogo/rules/scoped.md',
    body: '## Statement\n\nIt holds.',
    bodySections: [{ heading: 'Statement', content: 'It holds.' }],
    statement: 'It holds.',
    digest: '00000000',
  };
}

// The gate: does the document reach a change of just this file?
function gateSelects(scope: Scope, file: string): boolean {
  return crAxesAdmit(documentWith(scope), { ...BLANK_CR, changedPaths: [file] });
}

// The run audit: does the delivered document's scope name this file?
function auditCounts(scope: Scope, file: string): boolean {
  return scopeHasPath({ functionalAreas: [], ...scope }, file);
}

// The coverage report: does the catalog's obligation of that document reach the file now?
function coverageCounts(scope: Scope, file: string): boolean {
  const row: CoverageInput = {
    changeRequestId: 'cr-1',
    crNumber: 1,
    kind: 'path',
    key: file,
    activityType: 'developer',
    area: null,
    concern: null,
    weight: null,
    detail: null,
    uncovered: true,
  };
  const report = coverageReport({
    coverage: [row],
    stats: [],
    catalog: {
      obligations: [
        {
          id: 'rule.scoped#1',
          documentId: 'rule.scoped',
          level: 'must',
          functionalAreas: [],
          ...scope,
        },
      ],
      meets: () => [],
    },
  });
  return report.uncovered.at(0)?.coveredNowBy?.includes('rule.scoped') ?? false;
}

describe('run-audit document selection (7.3)', () => {
  for (const scope of SCOPES) {
    it(`paths ${JSON.stringify(scope.paths)} less ${JSON.stringify(scope.excludePaths)}: the audit selects what the gate selects`, () => {
      const gate = FILES.filter((file) => gateSelects(scope, file));
      expect(FILES.filter((file) => auditCounts(scope, file))).toEqual(gate);
      expect(FILES.filter((file) => coverageCounts(scope, file))).toEqual(gate);
    });
  }

  it('reads a prefix as the gate does: a trailing or doubled `/` and a `./` change nothing', () => {
    const plain = FILES.filter((file) => auditCounts({ paths: ['src'], excludePaths: [] }, file));
    expect(plain).toEqual([
      'src/a.ts',
      'src/api/routes.ts',
      'src/api-v2/routes.ts',
      'src/api/legacy/old.ts',
      'src/gen/types.ts',
    ]);
    for (const written of ['src/', './src', 'src//']) {
      expect(
        FILES.filter((file) => auditCounts({ paths: [written], excludePaths: [] }, file)),
      ).toEqual(plain);
    }
  });

  it('counts a document scoped to one file for that file, as the gate selects it', () => {
    const scope = { paths: ['src/a.ts'], excludePaths: [] };
    expect(gateSelects(scope, 'src/a.ts')).toBe(true);
    expect(auditCounts(scope, 'src/a.ts')).toBe(true);
  });

  it('leaves a document with no `paths` to the generic count: it is not path-scoped', () => {
    expect(isScoped({ functionalAreas: [], paths: [], excludePaths: ['docs'] })).toBe(false);
  });
});
