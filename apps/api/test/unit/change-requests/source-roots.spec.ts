// repo-managment Phase 2c — the seed roots are found by a marker walk, so
// `src/…` in a checkout and `dist/src/…` in the image resolve to the SAME
// `apps/api`. The regression this guards: `dist/` carries a `prisma/` and a
// `scripts/` of its own, so a fixed `../..` count lands on `apps/api/dist`
// in the image, `readScenario` returns null for every scenario ("scenario
// file X is gone") and the fingerprints hash the compiled output.

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  findSourceRoots,
  findUp,
} from '../../../src/change-requests/infrastructure/seeds/source-roots.js';

let repo: string;
let api: string;

/* eslint-disable security/detect-non-literal-fs-filename -- every path is under a directory this spec just mkdtemp'd. */
beforeAll(async () => {
  repo = await mkdtemp(path.join(tmpdir(), 'source-roots-'));
  api = path.join(repo, 'apps', 'api');
  await writeFile(path.join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
  // The real checkout's shape, and the image's: `dist/` mirrors `prisma/`
  // and `scripts/` but carries neither `schema.prisma` nor `scenarios/`.
  await mkdir(path.join(api, 'prisma'), { recursive: true });
  await writeFile(path.join(api, 'prisma', 'schema.prisma'), '// schema\n');
  await mkdir(path.join(api, 'scripts', 'scenarios'), { recursive: true });
  await mkdir(path.join(api, 'src', 'change-requests', 'infrastructure', 'seeds'), {
    recursive: true,
  });
  await mkdir(path.join(api, 'dist', 'prisma'), { recursive: true });
  await mkdir(path.join(api, 'dist', 'scripts'), { recursive: true });
  await mkdir(path.join(api, 'dist', 'src', 'change-requests', 'infrastructure', 'seeds'), {
    recursive: true,
  });
});

afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('findSourceRoots', () => {
  it('resolves the same apiRoot from src/ and from dist/src/ (two levels deeper)', () => {
    const fromSrc = path.join(api, 'src/change-requests/infrastructure/seeds/source-roots.ts');
    const fromDist = path.join(
      api,
      'dist/src/change-requests/infrastructure/seeds/source-roots.js',
    );
    expect(findSourceRoots(fromSrc).apiRoot).toBe(api);
    expect(findSourceRoots(fromDist).apiRoot).toBe(api);
  });

  it('resolves repoRoot to the workspace root from either layout', () => {
    const fromSrc = path.join(api, 'src/change-requests/infrastructure/seeds/source-roots.ts');
    const fromDist = path.join(
      api,
      'dist/src/change-requests/infrastructure/seeds/source-roots.js',
    );
    expect(findSourceRoots(fromSrc).repoRoot).toBe(repo);
    expect(findSourceRoots(fromDist).repoRoot).toBe(repo);
  });

  it('accepts a file URL, which is what import.meta.url is', () => {
    const url = pathToFileURL(
      path.join(api, 'dist/src/change-requests/infrastructure/seeds/source-roots.js'),
    ).toString();
    expect(findSourceRoots(url).apiRoot).toBe(api);
  });

  it('finds the scenarios folder under the resolved apiRoot from either layout', () => {
    const fromDist = path.join(
      api,
      'dist/src/change-requests/infrastructure/seeds/source-roots.js',
    );
    const { apiRoot } = findSourceRoots(fromDist);
    expect(findUp(path.join(apiRoot, 'scripts', 'scenarios', 'x'), 'scenarios')).toBe(
      path.join(apiRoot, 'scripts'),
    );
  });

  it('reports repoRoot as null outside a workspace, rather than guessing', () => {
    const lone = path.join(repo, 'apps', 'api', 'prisma', 'schema.prisma');
    expect(findUp(lone, 'nothing-by-this-name')).toBeNull();
  });

  it('names the marker it could not find', () => {
    expect(() => findSourceRoots(path.join(tmpdir(), 'no-such-tree', 'x.js'))).toThrow(
      /prisma.schema\.prisma/,
    );
  });
});
