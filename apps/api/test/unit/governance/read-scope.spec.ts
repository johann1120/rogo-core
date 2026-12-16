// Read scope (code-map plan, Phase 6). Advisory and wide by construction —
// these tests pin the two decisions that are easy to get backwards: an
// unclassified CR gets the WHOLE repo (not nothing), and the scope is a
// starting point rather than a boundary, so nothing here asserts enforcement.

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { CrAreas } from '../../../src/change-requests/core/domain/cr-areas.js';
import { resolveCrReadScope } from '../../../src/governance/core/code-map-driven-governance/cr-read-scope.js';
import {
  narrowToPrefix,
  resolveReadScope,
} from '../../../src/governance/core/code-map-driven-governance/read-scope.js';

function policyPath(dir: string): string {
  return dir === '' ? '_rogo/policy.yaml' : `${dir}/_rogo/policy.yaml`;
}

function area(dir: string, id: string | null): CompiledArea {
  return {
    dir,
    areas: id === null ? [] : [id],
    area: id,
    coversSubfolders: true,
    name: id ?? 'unclaimed',
    purpose: 'fixture',
    features: [],
    sensitivity: 'normal',
    rigor: null,
    maturity: null,
    contractSurface: false,
    risk: null,
    parent: null,
    crossCutting: false,
    depth: 0,
    sourceFile: policyPath(dir),
  };
}

function index(areas: CompiledArea[]): CompiledAreaIndex {
  return {
    format: areas.length > 0 ? 'folders' : 'none',
    areas,
    definitions: [],
    hubs: [],
    warnings: [],
    errors: [],
    hierarchyErrors: [],
  };
}

const REPO = [
  'apps/api/src/engine/run.ts',
  'apps/api/src/engine/util.ts',
  'apps/api/test/engine.spec.ts',
  'apps/web/src/page.tsx',
  'docs/guide.md',
  'apps/web/dist/bundle.js',
  'node_modules/left-pad/index.js',
  'pnpm-lock.yaml',
];

const MAP = index([
  area('', null),
  area('apps/api', 'engine'),
  area('apps/web', 'web'),
  area('docs', 'docs'),
]);

describe('resolveReadScope', () => {
  it('is the union of the primary and touched areas', () => {
    const scope = resolveReadScope(MAP, { primary: 'engine', touched: ['web'] }, REPO);
    expect(scope.files).toEqual([
      'apps/api/src/engine/run.ts',
      'apps/api/src/engine/util.ts',
      'apps/api/test/engine.spec.ts',
      'apps/web/src/page.tsx',
    ]);
    expect(scope.unscoped).toBe(false);
  });

  it('drops build output and vendored code, and counts what it dropped', () => {
    const scope = resolveReadScope(MAP, { primary: 'web', touched: [] }, REPO);
    expect(scope.files).toEqual(['apps/web/src/page.tsx']);
    expect(scope.excluded.generated).toBe(1);
  });

  // The decision most likely to be got backwards. An unclassified CR must not
  // get an EMPTY scope: read scope is advisory, and "read nothing" is a worse
  // answer than "read everything" when we do not know which area this is.
  it('an unclassified CR gets the whole repo, flagged unscoped — never nothing', () => {
    const scope = resolveReadScope(MAP, null, REPO);
    expect(scope.unscoped).toBe(true);
    expect(scope.files).toContain('docs/guide.md');
    expect(scope.files).toContain('apps/api/src/engine/run.ts');
    expect(scope.files).not.toContain('pnpm-lock.yaml');
  });

  it('an area that covers nothing yields an empty scope, not the repo', () => {
    const scope = resolveReadScope(MAP, { primary: 'gone', touched: [] }, REPO);
    expect(scope.files).toEqual([]);
    expect(scope.unscoped).toBe(false);
  });
});

describe('narrowToPrefix', () => {
  const scope = resolveReadScope(MAP, { primary: 'engine', touched: ['web'] }, REPO);

  it('narrows the scope, it does not re-widen it', () => {
    expect(narrowToPrefix(scope, 'apps/web')).toEqual(['apps/web/src/page.tsx']);
    // `docs/` is outside the scope, so a prefix naming it matches nothing.
    expect(narrowToPrefix(scope, 'docs')).toEqual([]);
  });

  it('an empty or "." prefix means the whole scope', () => {
    expect(narrowToPrefix(scope, '')).toEqual(scope.files);
    expect(narrowToPrefix(scope, '.')).toEqual(scope.files);
  });

  it('tolerates a "./"-prefixed or trailing-slash prefix', () => {
    expect(narrowToPrefix(scope, './apps/web/')).toEqual(['apps/web/src/page.tsx']);
  });
});

describe('resolveCrReadScope — one resolution, whatever the host', () => {
  const POLICY_FILES = new Map([
    ['_rogo/policy.yaml', 'functionalArea: engine\nname: Engine\npurpose: The engine.\n'],
    ['apps/web/_rogo/policy.yaml', 'functionalArea: web\nname: Web\npurpose: The web app.\n'],
  ]);
  const source = {
    allPaths: [...REPO, ...POLICY_FILES.keys()],
    read: (relPath: string): Promise<string | null> =>
      Promise.resolve(POLICY_FILES.get(relPath) ?? null),
  };

  it('compiles the map out of the listing and scopes to the CR areas', async () => {
    const areas: CrAreas = { primary: 'engine', touched: [] };
    const scope = await resolveCrReadScope(source, areas, []);
    expect(scope.files).toEqual([
      '_rogo/policy.yaml',
      'apps/api/src/engine/run.ts',
      'apps/api/src/engine/util.ts',
      'apps/api/test/engine.spec.ts',
      'docs/guide.md',
    ]);
    expect(scope.unscoped).toBe(false);
    expect(scope.truncated).toBe(false);
  });

  it('unions several declared prefixes rather than letting the last one win', async () => {
    const scope = await resolveCrReadScope(source, { primary: 'engine', touched: ['web'] }, [
      'apps/api/test',
      'apps/web/src',
    ]);
    expect(scope.files).toEqual(['apps/api/test/engine.spec.ts', 'apps/web/src/page.tsx']);
  });

  it('no declared prefix means the whole scope', async () => {
    const withPrefix = await resolveCrReadScope(source, { primary: 'web', touched: [] }, ['.']);
    const without = await resolveCrReadScope(source, { primary: 'web', touched: [] }, []);
    expect(without.files).toEqual(withPrefix.files);
  });

  it('an unclassified CR is unscoped, and says so', async () => {
    const scope = await resolveCrReadScope(source, null, []);
    expect(scope.unscoped).toBe(true);
    expect(scope.files.length).toBeGreaterThan(0);
  });
});

// Functional-area-hierarchy 2.2 / 2.4 (and decision 1.11): a parent's scope is its whole coverage,
// a former id resolves, and specs and tests stay in what the agent is shown.
describe('resolveCrReadScope — on the hierarchy', () => {
  const FILES = new Map([
    [
      '_rogo/functional-area-list.yaml',
      [
        'functionalAreas:',
        '  - id: shared',
        '    name: Shared',
        '    purpose: Every functional area leans on it.',
        '    crossCutting: true',
        '  - id: billing',
        '    name: Billing',
        '    purpose: Money in.',
        '    formerly: [money]',
        '  - id: invoicing',
        '    name: Invoicing',
        '    purpose: Raising invoices.',
        '    parent: billing',
        '  - id: payments',
        '    name: Payments',
        '    purpose: Taking payment.',
        '    parent: billing',
        '',
      ].join('\n'),
    ],
    ['_rogo/policy.yaml', 'functionalArea: shared\n'],
    ['server/invoicing/_rogo/policy.yaml', 'functionalArea: invoicing\n'],
    ['server/payments/_rogo/policy.yaml', 'functionalArea: payments\n'],
  ]);
  const CODE = [
    'server/invoicing/raise.ts',
    'server/invoicing/raise.spec.ts',
    'server/payments/take.ts',
    'server/payments/test/take.test.ts',
    'docs/guide.md',
  ];
  const source = {
    allPaths: [...CODE, ...FILES.keys()],
    read: (relPath: string): Promise<string | null> => Promise.resolve(FILES.get(relPath) ?? null),
  };

  it('a parent with no folder of its own is the sum of its children, specs and tests kept', async () => {
    const scope = await resolveCrReadScope(source, { primary: 'billing', touched: [] }, []);
    expect(scope.files).toEqual([
      'server/invoicing/_rogo/policy.yaml',
      'server/invoicing/raise.spec.ts',
      'server/invoicing/raise.ts',
      'server/payments/_rogo/policy.yaml',
      'server/payments/take.ts',
      'server/payments/test/take.test.ts',
    ]);
  });

  it('a former id the CR still names reads what it became', async () => {
    const byFormer = await resolveCrReadScope(source, { primary: 'money', touched: [] }, []);
    const byCurrent = await resolveCrReadScope(source, { primary: 'billing', touched: [] }, []);
    expect(byFormer.files).toEqual(byCurrent.files);
  });
});
