// Where the harness runtimes are on disk — `harness-runtimes/<id>/`
// (harness-runtimes/README.md), found once, from this file's own location.
//
// The root is found by WALKING UP for the `harness-runtimes/` marker, never by
// counting levels: this file sits six directories below the repo root as
// `src/…/harness-root.ts` and seven below `/app` in the image as
// `dist/src/…/harness-root.js` (`apps/api/tsconfig.json` sets `outDir: ./dist`
// with `include` covering `src/`). A count that differs per layout is exactly
// the failure a marker walk exists to prevent.
//
// Two questions, split on purpose:
// - `harnessDir(id)`: the folder. It is tracked, so a miss is a broken
//   checkout, and the composition root may ask at boot.
// - `assertHarnessInstalled(id, bin)`: the install inside it. Asked by the
//   adapter on the SPAWN path, not at wiring — at wiring it would fail every
//   host-run `wireSharedPorts` caller on a checkout that has not run
//   `pnpm harnesses:install`, which a script that never spawns a harness has
//   no reason to have done.
//
// _plans/code-harness-architecture/ (D5, DD6)

import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getLogger } from '../../../logger.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';

const MARKER = 'harness-runtimes';

function isDirectory(p: string): boolean {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path derived from this module's own location.
    return statSync(p).isDirectory();
  } catch (error: unknown) {
    // Not there is the usual answer while walking up; anything else is said.
    if (!isAbsence(error, ['ENOENT', 'ENOTDIR'])) {
      getLogger().warn({ err: error, path: p }, 'harness.root.unreadable');
    }
    return false;
  }
}

// The directory that holds `harness-runtimes/`, walking up from `from`
// (a file URL or a path). Exported for the spec; callers use `harnessRoot()`.
export function findHarnessRoot(from: string): string {
  const start = from.startsWith('file:') ? fileURLToPath(from) : from;
  const tried: string[] = [];
  let dir = path.dirname(start);
  for (;;) {
    tried.push(dir);
    if (isDirectory(path.join(dir, MARKER))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        `no '${MARKER}/' directory above ${start}; tried: ${tried.join(', ')}. ` +
          `The api runs from a checkout (or an image built from one) that carries harness-runtimes/.`,
      );
    }
    dir = parent;
  }
}

let resolved: string | undefined;

export function harnessRoot(): string {
  resolved ??= findHarnessRoot(import.meta.url);
  return resolved;
}

// `<root>/harness-runtimes/<id>`. Throws only when the folder is missing —
// it is tracked, so that is a broken checkout.
export function harnessDir(id: string): string {
  const dir = path.join(harnessRoot(), MARKER, id);
  if (!isDirectory(dir)) {
    throw new Error(
      `harness '${id}' has no runtime folder at ${dir} (root: ${harnessRoot()}, from: ${import.meta.url}).`,
    );
  }
  return dir;
}

// The runtime's binary, or a named failure telling the reader what to run.
export function assertHarnessInstalled(id: string, bin: string): string {
  const file = path.join(harnessDir(id), 'node_modules', '.bin', bin);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a path derived from this module's own location.
  if (!existsSync(file)) {
    throw new Error(
      `harness '${id}' is not installed at ${file} (root: ${harnessRoot()}, from: ${import.meta.url}); ` +
        'run pnpm harnesses:install',
    );
  }
  return file;
}
