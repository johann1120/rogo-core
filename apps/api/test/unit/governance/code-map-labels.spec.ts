// The code map's consumer API (code-map plan, Phase 2.4–2.5). The whole point
// of `ResolvedLabels` is that every consumer gets the SAME answer — a
// per-caller difference here is a bug nobody would notice until a reviewer is
// shown the wrong evidence.
//
// Inheritance is NOT tested here: the compiler folds every ancestor's value
// into each entry before these ever run (see `area-map.spec.ts`). What these
// pin is the lookup — which folder governs a path, and what "unclaimed" means.

import type { CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  declaredAreas,
  filesForAreas,
  resolveLabels,
  unclaimedFiles,
} from '../../../src/governance/core/code-map-driven-governance/labels.js';

function policyPath(dir: string): string {
  return dir === '' ? '_rogo/policy.yaml' : `${dir}/_rogo/policy.yaml`;
}

function area(over: Partial<CompiledArea> & Pick<CompiledArea, 'dir'>): CompiledArea {
  return {
    areas: [],
    area: over.dir === '' ? 'root' : (over.dir.split('/').at(-1) ?? 'root'),
    coversSubfolders: true,
    name: 'fixture',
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
    sourceFile: policyPath(over.dir),
    ...over,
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

describe('resolveLabels — which folder governs a path', () => {
  const map = index([
    area({ dir: '', area: 'app', sensitivity: 'normal' }),
    area({ dir: 'src/engine', area: 'engine', rigor: 'full' }),
    area({ dir: 'src/engine/auth', area: 'auth', sensitivity: 'critical', rigor: 'full' }),
  ]);

  it('the DEEPEST policy folder containing the file wins', () => {
    expect(resolveLabels(map, 'src/engine/auth/login.ts')).toMatchObject({
      area: 'auth',
      sensitivity: 'critical',
      rigor: 'full',
    });
  });

  it('a file under a shallower folder gets that folder, not the deeper sibling', () => {
    expect(resolveLabels(map, 'src/engine/run.ts')).toMatchObject({
      area: 'engine',
      sensitivity: 'normal',
      rigor: 'full',
    });
  });

  it('the repo root governs everything no deeper folder claims', () => {
    expect(resolveLabels(map, 'docs/guide.md')).toMatchObject({ area: 'app', unclaimed: false });
  });

  it('normalises a "./"-prefixed or backslashed path rather than silently missing', () => {
    expect(resolveLabels(map, './src/engine/run.ts').area).toBe('engine');
    expect(resolveLabels(map, String.raw`src\engine\run.ts`).area).toBe('engine');
  });

  // A prefix match must be on a path SEGMENT. Otherwise `src/engine-legacy/`
  // silently inherits `src/engine/`'s critical floor, or misses its own.
  it('matches whole path segments, never a bare string prefix', () => {
    expect(resolveLabels(map, 'src/engine-legacy/run.ts').area).toBe('app');
  });
});

describe('resolveLabels — unclaimed', () => {
  it('a folder that declares no functionalArea leaves its files unclaimed', () => {
    const map = index([area({ dir: '', area: null })]);
    const labels = resolveLabels(map, 'src/run.ts');
    expect(labels.area).toBeNull();
    expect(labels.unclaimed).toBe(true);
  });

  it('a repo with no policy file anywhere is unclaimed at its floors bottom', () => {
    expect(resolveLabels(index([]), 'src/run.ts')).toEqual({
      areas: [],
      area: null,
      sensitivity: 'normal',
      rigor: null,
      maturity: null,
      contractSurface: false,
      risk: null,
      unclaimed: true,
    });
  });
});

describe('declaredAreas', () => {
  it('is one entry per area, shallowest first — not one per policy folder', () => {
    const map = index([
      area({ dir: '', area: 'app' }),
      area({ dir: 'src', area: 'app' }),
      area({ dir: 'src/engine', area: 'engine' }),
      area({ dir: 'src/engine/deep', area: 'engine' }),
    ]);
    expect(declaredAreas(map).map((entry) => entry.area)).toEqual(['app', 'engine']);
  });

  it('skips folders that claim no area at all', () => {
    const map = index([area({ dir: '', area: null }), area({ dir: 'src', area: 'engine' })]);
    expect(declaredAreas(map).map((entry) => entry.area)).toEqual(['engine']);
  });
});

describe('filesForAreas', () => {
  const map = index([
    area({ dir: '', area: null }),
    area({ dir: 'src/engine', area: 'engine' }),
    area({ dir: 'apps/web', area: 'web' }),
  ]);
  const allPaths = [
    'src/engine/run.ts',
    'src/engine/deep/util.ts',
    'apps/web/page.tsx',
    'docs/guide.md',
  ];

  it('returns the union of the named areas', () => {
    expect(filesForAreas(map, ['engine', 'web'], allPaths)).toEqual([
      'src/engine/run.ts',
      'src/engine/deep/util.ts',
      'apps/web/page.tsx',
    ]);
  });

  it('returns nothing for an unknown area id — a stale id must not widen scope', () => {
    expect(filesForAreas(map, ['gone'], allPaths)).toEqual([]);
  });

  it('returns nothing for an empty area list', () => {
    expect(filesForAreas(map, [], allPaths)).toEqual([]);
  });
});

describe('unclaimedFiles', () => {
  const map = index([area({ dir: '', area: null }), area({ dir: 'src', area: 'engine' })]);

  it('lists what no area covers', () => {
    expect(unclaimedFiles(map, ['src/run.ts', 'docs/guide.md', 'README.md'])).toEqual([
      'docs/guide.md',
      'README.md',
    ]);
  });

  it('drops lockfiles and build output — the report is unread otherwise', () => {
    const noise = [
      'pnpm-lock.yaml',
      'node_modules/left-pad/index.js',
      'apps/web/dist/bundle.js',
      'coverage/lcov.info',
      'docs/guide.md',
    ];
    expect(unclaimedFiles(map, noise)).toEqual(['docs/guide.md']);
  });

  it('drops Rogo’s own records (`isRogoRecord`): `_rogo/` at any depth, and the root `_adf/`', () => {
    const records = [
      '_rogo/rules/a.md',
      '_rogo/functional-area-list.yaml',
      'docs/_rogo/policy.yaml',
      // 7.4: `_adf/` was listed unclaimed before; it is Rogo's legacy record folder.
      '_adf/plan.md',
      'docs/guide.md',
    ];
    expect(unclaimedFiles(map, records)).toEqual(['docs/guide.md']);
  });

  it('is empty for a repo whose root policy claims everything', () => {
    const whole = index([area({ dir: '', area: 'app' })]);
    expect(unclaimedFiles(whole, ['src/run.ts', 'docs/guide.md'])).toEqual([]);
  });
});
