// `listRepoFiles` lists what the repo would TRACK, not what is on disk.
//
// Every case here is a shape rogo-mvp's own `.gitignore` files use, because
// the reason this exists is that the walk was reporting 3,623 files for a
// repo that tracks 1,619 — the gap being worktree copies and local caches.

/* eslint-disable security/detect-non-literal-fs-filename -- temp-dir fixtures */

import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  compileAreaIndex,
  listRepoFiles,
} from '../../../src/governance/core/code-map-driven-governance/area-map.js';

async function repo(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'gitignore-'));
  for (const [rel, contents] of Object.entries(files)) {
    await mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await writeFile(path.join(root, rel), contents, 'utf8');
  }
  return root;
}

describe('listRepoFiles honours .gitignore', () => {
  it('no .gitignore → every file, exactly as before', async () => {
    const root = await repo({ 'src/a.ts': '', 'logs/run.log': '', 'deep/nested/b.ts': '' });
    expect(await listRepoFiles(root)).toEqual(['deep/nested/b.ts', 'logs/run.log', 'src/a.ts']);
  });

  it('a directory rule prunes the whole tree under it', async () => {
    const root = await repo({
      '.gitignore': '.claude/worktrees/\n',
      'src/a.ts': '',
      '.claude/worktrees/copy/apps/api/src/b.ts': '',
      '.claude/settings.json': '',
    });
    expect(await listRepoFiles(root)).toEqual(['.claude/settings.json', '.gitignore', 'src/a.ts']);
  });

  it('a bare name matches at any depth; a suffix rule matches by name', async () => {
    const root = await repo({
      '.gitignore': 'coverage/\n*.tsbuildinfo\n',
      'apps/api/coverage/lcov.info': '',
      'apps/api/tsconfig.tsbuildinfo': '',
      'apps/api/src/a.ts': '',
    });
    expect(await listRepoFiles(root)).toEqual(['.gitignore', 'apps/api/src/a.ts']);
  });

  it('a rule with a slash is anchored to its own .gitignore, not to any depth', async () => {
    const root = await repo({
      '.gitignore': 'playwright/.cache/\n',
      'playwright/.cache/x': '',
      'apps/web/playwright/.cache/y': '',
    });
    expect(await listRepoFiles(root)).toEqual(['.gitignore', 'apps/web/playwright/.cache/y']);
  });

  it('a later negation re-includes — `sessions-rogo/*` plus `!sessions-rogo/.gitkeep`', async () => {
    const root = await repo({
      'dsh-config/.gitignore': 'sessions-rogo/*\n!sessions-rogo/.gitkeep\n',
      'dsh-config/sessions-rogo/.gitkeep': '',
      'dsh-config/sessions-rogo/abc/state.json': '',
      'dsh-config/profiles/p.yaml': '',
    });
    expect(await listRepoFiles(root)).toEqual([
      'dsh-config/.gitignore',
      'dsh-config/profiles/p.yaml',
      'dsh-config/sessions-rogo/.gitkeep',
    ]);
  });

  it('a nested .gitignore governs only its own subtree', async () => {
    const root = await repo({
      'apps/api/.gitignore': 'generated/\n',
      'apps/api/generated/client.ts': '',
      'apps/web/generated/client.ts': '',
    });
    expect(await listRepoFiles(root)).toEqual([
      'apps/api/.gitignore',
      'apps/web/generated/client.ts',
    ]);
  });

  it('a negation cannot re-include a file whose parent directory is excluded', async () => {
    const root = await repo({
      '.gitignore': 'build/\n!build/keep.txt\n',
      'build/keep.txt': '',
      'src/a.ts': '',
    });
    expect(await listRepoFiles(root)).toEqual(['.gitignore', 'src/a.ts']);
  });

  it('`**` spans segments; `*` does not', async () => {
    const root = await repo({
      '.gitignore': 'docs/**/draft.md\n/top-*.txt\n',
      'docs/draft.md': '',
      'docs/a/b/draft.md': '',
      'docs/a/final.md': '',
      'top-one.txt': '',
      'nested/top-two.txt': '',
    });
    expect(await listRepoFiles(root)).toEqual([
      '.gitignore',
      'docs/a/final.md',
      'nested/top-two.txt',
    ]);
  });

  it('comments and blank lines state nothing', async () => {
    const root = await repo({
      '.gitignore': '# Build output\n\n   \ndist-local/\n',
      'dist-local/x': '',
      'src/a.ts': '',
    });
    expect(await listRepoFiles(root)).toEqual(['.gitignore', 'src/a.ts']);
  });
});

// The policy search agrees with the listing: a staging copy of a map under a
// gitignored folder (the hierarchy plan's Phase 3 generator wrote one under
// `_plans/`) must not join the map it copies.
describe('compileAreaIndex honours .gitignore', () => {
  it('skips policy files under an ignored folder', async () => {
    const root = await repo({
      '.gitignore': '_plans/\n',
      'src/_rogo/policy.yaml': 'functionalArea: billing\nname: Billing\n',
      '_plans/staged/src/_rogo/policy.yaml': 'functionalArea: staged-copy\nname: Staged\n',
    });
    const index = await compileAreaIndex(root);
    expect(index.areas.map((entry) => entry.dir)).toEqual(['src']);
    expect(index.warnings).toEqual([]);
  });

  it('skips an ignored policy file itself', async () => {
    const root = await repo({
      '.gitignore': 'scratch/_rogo/\n',
      'src/_rogo/policy.yaml': 'functionalArea: billing\nname: Billing\n',
      'scratch/_rogo/policy.yaml': 'functionalArea: scratch\nname: Scratch\n',
    });
    const index = await compileAreaIndex(root);
    expect(index.areas.map((entry) => entry.area)).toEqual(['billing']);
  });
});
