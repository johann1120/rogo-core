// The `default` vitest project runs with `isolate: false`: the files of one worker share their
// module registry. A file that replaces or re-imports modules would leak into the files after it
// (or miss a module they already loaded), so it must be listed in `test/_helpers/isolated-specs.ts`, which
// puts it in the `isolated` project. This spec is that list's guard.

/* eslint-disable security/detect-non-literal-fs-filename -- repo paths under apps/api */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { ISOLATED_SPECS } from '../_helpers/isolated-specs.js';

const API = path.resolve(import.meta.dirname, '../..');
// The unit project's own reach: `test/**` and `src/**`, without the suites of other projects.
const OTHER_PROJECTS = ['test/e2e', 'test/sim', 'test/replay', 'test/live'];
// Built from parts so this file does not match itself.
const MODULE_SWAP = /\bvi\.(mock|doMock|unmock|resetModules)\(/;

function specs(dir: string): string[] {
  return readdirSync(path.join(API, dir), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.spec.ts'))
    .map((entry) => path.relative(API, path.join(entry.parentPath, entry.name)))
    .filter((file) => !file.split(path.sep).includes('node_modules'))
    .filter((file) => !OTHER_PROJECTS.some((other) => file.startsWith(`${other}/`)));
}

describe('isolated specs', () => {
  it('lists every unit spec that replaces or re-imports modules', () => {
    const swapping = [...specs('test'), ...specs('src')].filter((file) =>
      MODULE_SWAP.test(readFileSync(path.join(API, file), 'utf8')),
    );
    expect(swapping.filter((file) => !ISOLATED_SPECS.includes(file))).toEqual([]);
  });

  it('lists only files that exist', () => {
    expect(ISOLATED_SPECS.filter((file) => !existsSync(path.join(API, file)))).toEqual([]);
  });
});
