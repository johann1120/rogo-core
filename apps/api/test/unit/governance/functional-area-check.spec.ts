// The CR functional area list against the written map (15-functional-domain-gates, 15.9): every
// phase finding and every before-PR finding over an in-memory pair of maps (the worktree's after
// the commit, the merge base's), a lint finding the base already had refused by nothing, a file a
// central map's root policy governs counted as the root policy's functional area, and Rogo's own
// records, lockfiles and `_rogo/` never judged as code.

import type { CompiledAreaIndex, CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';
import {
  checkFunctionalAreas,
  mapLintOf,
  offListPaths,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-check.js';

const LIST = `functionalAreas:
  - id: shared
    name: Shared
    purpose: Tooling.
    crossCutting: true
  - id: app
    name: App
    purpose: The app.
  - id: arithmetic
    name: Arithmetic
    purpose: Adding.
    parent: app
  - id: reporting
    name: Reporting
    purpose: Reports.
    parent: app
hubs: []
`;

const BASE: Record<string, string> = {
  '_rogo/functional-area-list.yaml': LIST,
  '_rogo/policy.yaml': 'functionalAreas: [shared]\nrigor: full\n',
  'src/_rogo/policy.yaml': 'functionalAreas: [arithmetic]\n',
  'src/report/_rogo/policy.yaml': 'functionalAreas: [reporting]\n',
};

const WITH_ROUNDING: Record<string, string> = {
  ...BASE,
  '_rogo/functional-area-list.yaml': LIST.replace(
    'hubs: []',
    '  - id: rounding\n    name: Rounding\n    purpose: Rounds.\n    parent: arithmetic\nhubs: []',
  ),
  'src/rounding/_rogo/policy.yaml': 'functionalAreas: [rounding]\n',
};

async function compile(files: Record<string, string>): Promise<CompiledAreaIndex> {
  return compileAreaIndexFromFiles(Object.keys(files), (p) =>
    Promise.resolve(new Map(Object.entries(files)).get(p) ?? null),
  );
}

const ARITHMETIC: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'arithmetic',
  role: 'primary',
  reason: 'adds',
};
const SHARED: CrFunctionalAreaEntry = {
  status: 'existing',
  functionalAreaId: 'shared',
  role: 'touched',
  reason: 'the README',
};
const ROUNDING: CrFunctionalAreaEntry = {
  status: 'new',
  functionalAreaId: 'rounding',
  role: 'touched',
  reason: 'rounds',
  name: 'Rounding',
  purpose: 'Rounds.',
  parent: 'arithmetic',
  crossCutting: false,
  dir: 'src/rounding',
};

const NO_LINT = { worktree: { errors: [], warnings: [] }, base: { errors: [], warnings: [] } };

describe('checkFunctionalAreas', () => {
  it('passes a phase that wrote the functional area it creates, and code that stays on the list', async () => {
    const check = checkFunctionalAreas({
      list: [ARITHMETIC, ROUNDING],
      index: await compile(WITH_ROUNDING),
      baseIndex: await compile(BASE),
      changed: [
        'src/add.ts',
        'src/rounding/round.ts',
        '_rogo/functional-area-list.yaml',
        'src/rounding/_rogo/policy.yaml',
        '_rogo/change-requests/CR-1-x/design/design.md',
        'pnpm-lock.yaml',
      ],
      phaseCreates: ['rounding'],
      lint: NO_LINT,
    });
    expect(check).toEqual({ phase: [], beforePr: [], lintWarnings: [] });
  });

  it('planned_functional_area_missing and new_functional_area_not_created: not in the compiled map', async () => {
    const check = checkFunctionalAreas({
      list: [ARITHMETIC, ROUNDING],
      index: await compile(BASE),
      baseIndex: await compile(BASE),
      changed: ['src/add.ts', 'src/rounding/round.ts'],
      phaseCreates: ['rounding'],
      lint: NO_LINT,
    });
    expect(check.phase).toEqual([
      expect.objectContaining({
        rule: 'planned_functional_area_missing',
        items: ['rounding: not defined'],
      }),
    ]);
    expect(check.beforePr.map((f) => f.rule)).toEqual(['new_functional_area_not_created']);
  });

  it('an amendment counts as created once the compiled definition carries its changes', async () => {
    const amend: CrFunctionalAreaEntry = {
      status: 'amend',
      functionalAreaId: 'reporting',
      role: 'touched',
      reason: 'r',
      unusedReason: 'only its purpose changes',
      changes: { purpose: 'Reports, monthly.' },
    };
    const before = checkFunctionalAreas({
      list: [ARITHMETIC, amend],
      index: await compile(BASE),
      baseIndex: await compile(BASE),
      changed: ['src/add.ts'],
      phaseCreates: ['reporting'],
      lint: NO_LINT,
    });
    expect(before.phase[0]?.items).toEqual(['reporting: amendment not applied (purpose)']);
    const after = checkFunctionalAreas({
      list: [ARITHMETIC, amend],
      index: await compile({
        ...BASE,
        '_rogo/functional-area-list.yaml': LIST.replace(
          'purpose: Reports.',
          'purpose: Reports, monthly.',
        ),
      }),
      baseIndex: await compile(BASE),
      changed: ['src/add.ts'],
      phaseCreates: ['reporting'],
      lint: NO_LINT,
    });
    expect(after.phase).toEqual([]);
  });

  it('map_lint_new_findings: only what the worktree adds; new warnings are recorded, not refused', () => {
    const check = checkFunctionalAreas({
      list: [{ ...ARITHMETIC, unusedReason: 'x' }],
      index: {
        format: 'none',
        areas: [],
        definitions: [],
        hubs: [],
        warnings: [],
        errors: [],
        hierarchyErrors: [],
      },
      baseIndex: {
        format: 'none',
        areas: [],
        definitions: [],
        hubs: [],
        warnings: [],
        errors: [],
        hierarchyErrors: [],
      },
      changed: [],
      phaseCreates: [],
      lint: {
        worktree: { errors: ['old debt', 'new error'], warnings: ['coverless rounding'] },
        base: { errors: ['old debt'], warnings: [] },
      },
    });
    expect(check.phase).toEqual([
      expect.objectContaining({ rule: 'map_lint_new_findings', items: ['new error'] }),
    ]);
    expect(check.beforePr.map((f) => f.rule)).toEqual(['map_lint_new_findings']);
    expect(check.lintWarnings).toEqual(['coverless rounding']);
  });

  it('map_amend_lowers_floor: a folder whose floor the written map lowered', async () => {
    const check = checkFunctionalAreas({
      list: [ARITHMETIC],
      index: await compile({ ...BASE, '_rogo/policy.yaml': 'functionalAreas: [shared]\n' }),
      baseIndex: await compile(BASE),
      changed: ['src/add.ts'],
      phaseCreates: [],
      lint: NO_LINT,
    });
    expect(check.phase.map((f) => [f.rule, f.items])).toEqual([
      // Every folder whose compiled floor went down — the root's, and the folders inheriting it.
      [
        'map_amend_lowers_floor',
        [
          'the repository root: rigor full → null',
          'src: rigor full → null',
          'src/report: rigor full → null',
        ],
      ],
    ]);
  });

  it('functional_area_off_list and functional_area_listed_unused', async () => {
    const index = await compile(BASE);
    const check = checkFunctionalAreas({
      list: [ARITHMETIC, { ...SHARED, unusedReason: undefined }],
      index,
      baseIndex: index,
      changed: ['src/add.ts', 'src/report/r.ts'],
      phaseCreates: [],
      lint: NO_LINT,
    });
    expect(check.beforePr).toEqual([
      expect.objectContaining({
        rule: 'functional_area_off_list',
        items: ['src/report/r.ts → reporting'],
      }),
      expect.objectContaining({ rule: 'functional_area_listed_unused', items: ['shared'] }),
    ]);
  });
});

describe('policy edits in listedUnused', () => {
  const reporting: CrFunctionalAreaEntry = {
    ...ARITHMETIC,
    functionalAreaId: 'reporting',
  };

  async function checkPolicies(
    changed: string[],
    list: CrFunctionalAreaEntry[],
    files = BASE,
    baseFiles = BASE,
  ) {
    return checkFunctionalAreas({
      list,
      index: await compile(files),
      baseIndex: await compile(baseFiles),
      changed,
      phaseCreates: [],
      lint: NO_LINT,
    });
  }

  it('counts an area whose only changed file is its own policy, without treating that policy as code', async () => {
    const check = await checkPolicies(['src/_rogo/policy.yaml'], [ARITHMETIC]);
    expect(check).toEqual({ phase: [], beforePr: [], lintWarnings: [] });
    expect(offListPaths(await compile(BASE), [], ['src/_rogo/policy.yaml'])).toEqual([]);
  });

  it('counts a child policy only toward its own area, leaving unchanged parent and root areas unused', async () => {
    const check = await checkPolicies(
      ['src/report/_rogo/policy.yaml'],
      [ARITHMETIC, reporting, SHARED],
    );
    expect(check.beforePr).toEqual([
      expect.objectContaining({
        rule: 'functional_area_listed_unused',
        items: ['arithmetic', 'shared'],
      }),
    ]);
  });

  it('counts a folder default even when its policy does not cover subfolders', async () => {
    const files = {
      ...BASE,
      'src/_rogo/policy.yaml': 'functionalAreas: [arithmetic]\ncoversSubfolders: false\n',
    };
    const check = await checkPolicies(['src/_rogo/policy.yaml'], [ARITHMETIC], files);
    expect(check.beforePr).toEqual([]);
  });

  it('counts the repository root policy toward the root area', async () => {
    const check = await checkPolicies(['_rogo/policy.yaml'], [SHARED]);
    expect(check.beforePr).toEqual([]);
  });

  it('uses the deleted policy’s exact base entry instead of the surviving parent policy', async () => {
    const files = { ...BASE };
    delete files['src/report/_rogo/policy.yaml'];
    const check = await checkPolicies(
      ['src/report/_rogo/policy.yaml'],
      [reporting, ARITHMETIC],
      files,
    );
    expect(check.beforePr).toEqual([
      expect.objectContaining({ rule: 'functional_area_listed_unused', items: ['arithmetic'] }),
    ]);
  });

  it('uses the base root entry when the root policy was deleted', async () => {
    const files = { ...BASE };
    delete files['_rogo/policy.yaml'];
    const check = await checkPolicies(['_rogo/policy.yaml'], [SHARED], files);
    expect(check.beforePr).toEqual([]);
  });

  it('does not fall back to old areas when the current policy explicitly has no default areas', async () => {
    const files = { ...BASE, 'src/report/_rogo/policy.yaml': 'functionalAreas: []\n' };
    const check = await checkPolicies(['src/report/_rogo/policy.yaml'], [reporting], files);
    expect(check.beforePr).toEqual([
      expect.objectContaining({ rule: 'functional_area_listed_unused', items: ['reporting'] }),
    ]);
  });

  it('does not count a policy’s file-specific areas as changed', async () => {
    const files = {
      ...BASE,
      'src/_rogo/policy.yaml':
        'functionalAreas: [arithmetic]\nfiles:\n  report.ts: { functionalAreas: [reporting] }\n',
      'src/report.ts': 'export const report = true;\n',
    };
    const check = await checkPolicies(['src/_rogo/policy.yaml'], [ARITHMETIC, reporting], files);
    expect(check.beforePr).toEqual([
      expect.objectContaining({ rule: 'functional_area_listed_unused', items: ['reporting'] }),
    ]);
  });

  it('does not infer a policy folder from its parent or count other governance files', async () => {
    const check = await checkPolicies(
      ['src/child/_rogo/policy.yaml', 'src/_rogo/README.md', 'src/_rogo/policy.yaml.bak'],
      [ARITHMETIC],
    );
    expect(check.beforePr).toEqual([
      expect.objectContaining({ rule: 'functional_area_listed_unused', items: ['arithmetic'] }),
    ]);
  });

  it('normalizes policy paths and counts every folder-default area', async () => {
    const files = {
      ...BASE,
      'src/_rogo/policy.yaml': 'functionalAreas: [arithmetic, reporting]\n',
    };
    const check = await checkPolicies(
      [String.raw`./src\_rogo\policy.yaml`],
      [ARITHMETIC, reporting],
      files,
    );
    expect(check.beforePr).toEqual([]);
  });
});

describe('offListPaths', () => {
  it('counts a central map’s root-default file as the root policy’s functional area', async () => {
    const index = await compile(BASE);
    expect(offListPaths(index, [ARITHMETIC], ['README.md'])).toEqual(['README.md → shared']);
    expect(offListPaths(index, [ARITHMETIC, SHARED], ['README.md'])).toEqual([]);
  });

  it('meets up and down the tree, takes a new entry’s folder as its own, and ignores records', async () => {
    const index = await compile(BASE);
    const parentOnly: CrFunctionalAreaEntry = { ...ARITHMETIC, functionalAreaId: 'app' };
    expect(
      offListPaths(
        index,
        [parentOnly, ROUNDING],
        [
          'src/add.ts',
          'src/rounding/round.ts',
          '_rogo/change-requests/CR-1-x/plan.yaml',
          'src/_rogo/policy.yaml',
          'yarn.lock',
        ],
      ),
    ).toEqual([]);
  });

  it('a file with no functional area meets only an unmapped entry', async () => {
    const index = await compile({
      'src/_rogo/policy.yaml': 'functionalArea: arithmetic\nname: A\npurpose: A.\n',
    });
    expect(offListPaths(index, [ARITHMETIC], ['docs/guide.md'])).toEqual([
      'docs/guide.md → unmapped',
    ]);
    expect(
      offListPaths(
        index,
        [ARITHMETIC, { ...ARITHMETIC, functionalAreaId: 'unmapped', role: 'touched' }],
        ['docs/guide.md'],
      ),
    ).toEqual([]);
  });
});

describe('mapLintOf', () => {
  it('lints nothing on a repository with no map, and adds the tooling findings as errors', async () => {
    expect(
      mapLintOf(
        {
          format: 'none',
          areas: [],
          definitions: [],
          hubs: [],
          warnings: [],
          errors: [],
          hierarchyErrors: [],
        },
        [],
        [{ tool: 'biome', message: 'x' }],
      ),
    ).toEqual({ errors: [], warnings: [] });
    const lint = mapLintOf(
      await compile(BASE),
      ['lib/loose.ts'],
      [{ tool: 'biome', message: 'biome.json covers _rogo/' }],
    );
    expect(lint.errors).toContain('biome.json covers _rogo/');
  });
});
