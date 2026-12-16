// compileAreaIndexFromFiles — the branch-listing source behind the area-map
// endpoint (no worktree exists at compose time).

import { describe, expect, it } from 'vitest';

import { compileAreaIndexFromFiles } from '../../../src/governance/core/code-map-driven-governance/area-map.js';

function source(files: Record<string, string>) {
  const map = new Map(Object.entries(files));
  return {
    paths: [...map.keys()],
    read: (p: string) => Promise.resolve(map.get(p) ?? null),
  };
}

describe('compileAreaIndexFromFiles', () => {
  it('empty listing → empty index', async () => {
    const { paths, read } = source({});
    expect(await compileAreaIndexFromFiles(paths, read)).toEqual({
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    });
  });

  it('compiles nested folders from a branch listing, with inheritance', async () => {
    const { paths, read } = source({
      '_rogo/policy.yaml': 'functionalArea: app\nname: App\npurpose: Root.\nrisk: low\n',
      'src/_rogo/policy.yaml': 'functionalArea: engine\nname: Engine\npurpose: The engine.\n',
      'src/main.ts': 'code',
    });
    const index = await compileAreaIndexFromFiles(paths, read);
    expect(index.warnings).toEqual([]);
    expect(index.areas.map((entry) => entry.area)).toEqual(['app', 'engine']);
    expect(index.areas[1]).toMatchObject({ dir: 'src', risk: 'low' });
  });

  it('agrees with the worktree compiler on which files are policy files', async () => {
    const { paths, read } = source({
      'policy.yaml': 'functionalArea: loose\nname: L\npurpose: Not in a _rogo dir.\n',
      'docs/_rogo/notes.md': 'irrelevant',
      'docs/_rogo/policy.yaml': 'functionalArea: docs\nname: Docs\npurpose: The docs.\n',
    });
    const index = await compileAreaIndexFromFiles(paths, read);
    expect(index.areas.map((entry) => entry.area)).toEqual(['docs']);
  });

  // Was `format: 'none'` with no warning: a listed policy file that cannot be read is a map
  // with a broken file, never the permissive no-map state (decision 1.14, "States").
  it('a file the reader cannot produce is skipped with a warning, not thrown — and is no `none`', async () => {
    const index = await compileAreaIndexFromFiles(['src/_rogo/policy.yaml'], () =>
      Promise.resolve(null),
    );
    expect(index).toEqual({
      format: 'folders',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: ['src/_rogo/policy.yaml: could not be read — ignored'],
      errors: [],
      hierarchyErrors: [],
    });
  });
});
