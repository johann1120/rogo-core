// The code-map baseline's fixture (_plans/functional-areas/functional-area-hierarchy.md, 0.1):
// where it lives and how a repository path maps into it. Shared by the spec that compiles it
// (test/unit/governance/code-map-baseline.spec.ts) and the script that captures it
// (scripts/code-map-baseline.ts), so the two cannot disagree about the layout.
//
// The central list `_rogo/functional-area-list.yaml`, when the captured commit has one, is stored
// as `functional-area-list.yaml` beside `files.txt` (domain-refactor 0.3: the list is read from the
// same revision as the policies, or a compile of the fixture would mix two commits).
//
// A policy file is stored under `policies/` at its repository path with the `_rogo/` segment
// dropped: `apps/api/_rogo/policy.yaml` is `policies/apps/api/policy.yaml`, the root's
// `_rogo/policy.yaml` is `policies/policy.yaml`. Never under a folder named `_rogo`: the
// compiler, `pnpm code-map:lint` and the area store would read the copies as part of Rogo's own
// map.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the fixture folder */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  FUNCTIONAL_AREA_LIST_PATH,
  POLICY_FILE,
  ROGO_DIR,
} from '../../src/governance/core/code-map-driven-governance/area-map.js';

export const BASELINE_DIR = fileURLToPath(
  new URL('../fixtures/code-map-baseline/', import.meta.url),
);
// `rogo-per-folder` is Rogo's map as it was before the central list (captured 2026-10-10 at
// `49155d9b`), frozen: the per-folder format at scale — maturity, contract surfaces, high risk and
// a folder joining an area defined elsewhere — which the rig does not exercise. Never recaptured.
export const BASELINE_REPOS = ['rogo', 'rig', 'rogo-per-folder'] as const;
export type BaselineRepo = (typeof BASELINE_REPOS)[number];
// The repositories `scripts/code-map-baseline.ts` captures; the frozen fixtures are not among them.
export const CAPTURED_REPOS = ['rogo', 'rig'] as const satisfies readonly BaselineRepo[];
export type CapturedRepo = (typeof CAPTURED_REPOS)[number];

export const FILES_LIST = 'files.txt';
export const POLICIES_DIR = 'policies';
// The central list's copy, at the repo's fixture root — never under a folder named `_rogo`.
export const LIST_FIXTURE = 'functional-area-list.yaml';

// The compiler's own test for a policy file (`compileAreaIndexFromFiles`).
export function isPolicyFile(repoPath: string): boolean {
  const own = `${ROGO_DIR}/${POLICY_FILE}`;
  return repoPath === own || repoPath.endsWith(`/${own}`);
}

// Whether a repository path is the central list.
export function isListFile(repoPath: string): boolean {
  return repoPath === FUNCTIONAL_AREA_LIST_PATH;
}

// `<dir>/_rogo/policy.yaml` → `policies/<dir>/policy.yaml`, relative to the repo's fixture folder.
export function policyFixturePath(repoPath: string): string {
  const dir = path.posix.dirname(path.posix.dirname(repoPath));
  return path.posix.join(POLICIES_DIR, dir === '.' ? '' : dir, POLICY_FILE);
}

// Code-unit order: the same on every machine, unlike `localeCompare`, and git's own order for
// the ASCII paths these repositories hold.
export function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export interface BaselineInputs {
  // The repository's tracked files at the captured commit, in git's order.
  files: string[];
  // A policy file's or the central list's text by its repository path. A file the listing names
  // but the fixture lacks is a broken capture: it rejects, it never reads as "no file".
  read: (repoPath: string) => Promise<string>;
  // Every policy copy on disk, fixture-relative (`policies/...`), sorted.
  copies: string[];
  // Whether the fixture holds a copy of the central list.
  hasList: boolean;
}

// `baseDir` is the fixture folder; a spec capturing into a scratch folder passes its own.
export async function readBaselineInputs(
  repo: BaselineRepo,
  baseDir: string = BASELINE_DIR,
): Promise<BaselineInputs> {
  const root = path.join(baseDir, repo);
  const listing = await readFile(path.join(root, FILES_LIST), 'utf8');
  const entries = await readdir(path.join(root, POLICIES_DIR), {
    recursive: true,
    withFileTypes: true,
  });
  const copies = entries
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
    )
    .toSorted(byCodeUnit);
  const hasList = await readFile(path.join(root, LIST_FIXTURE), 'utf8').then(
    () => true,
    () => false,
  );
  return {
    files: listing.split('\n').filter((line) => line !== ''),
    read: (repoPath) =>
      readFile(
        path.join(root, isListFile(repoPath) ? LIST_FIXTURE : policyFixturePath(repoPath)),
        'utf8',
      ),
    copies,
    hasList,
  };
}
