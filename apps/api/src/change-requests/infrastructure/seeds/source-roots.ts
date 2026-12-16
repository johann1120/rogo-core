// Where THIS api's own source lives — the two roots the seed fingerprints
// read (`SourceFingerprints`) and the roots the scenario files are found
// under (`readScenario`).
//
// Found by WALKING UP for a marker, never by counting levels. The api runs
// from two layouts: a checkout, where this file is
// `apps/api/src/change-requests/infrastructure/seeds/source-roots.ts`, and the image, where
// it is `apps/api/dist/src/change-requests/infrastructure/seeds/source-roots.js`
// (`apps/api/tsconfig.json` sets `outDir: ./dist`). A fixed `../..` count
// resolves to `apps/api` under the first and `apps/api/dist` under the
// second — and `dist/` carries a `prisma/` and a `scripts/` of its own, so
// the wrong root does not fail loudly: `readScenario` just returns null for
// every scenario ("scenario file X is gone") and the fingerprints hash the
// COMPILED output instead of the source, which no seed captured anywhere
// else can ever match. That is the failure this walk exists to prevent, the
// same one `infrastructure/agents/harness-root.ts` documents.
//
// The markers are chosen to be absent from `dist/`:
//   apiRoot   `prisma/schema.prisma` — dist/prisma holds only compiled seed/verify JS
//   repoRoot  `pnpm-workspace.yaml`  — the workspace root, one per checkout

import { statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { absentOn } from '../../../shared/core/domain/absent-on.js';

export const API_ROOT_MARKER = path.join('prisma', 'schema.prisma');
export const REPO_ROOT_MARKER = 'pnpm-workspace.yaml';

function exists(p: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path derived from this module's own location.
    statSync(p);
    return true;
  } catch (error) {
    // Not here: the walk goes on up. Any other failure is thrown, never read as absent.
    absentOn(error, ['ENOENT', 'ENOTDIR']);
    return false;
  }
}

// The nearest ancestor of `from` (a file URL or a path) that carries
// `marker`, or null when there is none.
export function findUp(from: string, marker: string): string | null {
  const start = from.startsWith('file:') ? fileURLToPath(from) : from;
  let dir = path.dirname(start);
  for (;;) {
    if (exists(path.join(dir, marker))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export interface SourceRoots {
  // `apps/api` — scenario files and the fingerprints' `SHARED_PATHS` hang off it.
  apiRoot: string;
  // The workspace checkout, for HEAD/dirty; null when the api does not run from one.
  repoRoot: string | null;
}

// Both roots, from this module's own location by default.
export function findSourceRoots(from: string = import.meta.url): SourceRoots {
  const apiRoot = findUp(from, API_ROOT_MARKER);
  if (apiRoot === null) {
    throw new Error(
      `no '${API_ROOT_MARKER}' above ${from}: the api runs from a checkout, or an image built from one, ` +
        'that carries apps/api/prisma/schema.prisma.',
    );
  }
  return { apiRoot, repoRoot: findUp(from, REPO_ROOT_MARKER) };
}
