/* eslint-disable security/detect-non-literal-fs-filename -- temp folders this spec creates */
// The typed listing (_plans/one-citation-reader-and-shared-helpers.md, 3.7), over real folders:
// `snapshotWorktree` tells a file from a directory, a symlink and anything else, lists a skipped
// directory without walking it, and gives up past its entry cap; `snapshotWorktreeFiles` stays its
// key set; a directory read keeps `not_a_file` and carries its sorted entries; and `lookup` answers
// over both as the gate and the judge will (an empty directory, a file, a symlink out of the tree).

import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  MAX_DIRECTORY_ENTRIES,
  readWorktreeFiles,
} from '../../../../src/change-requests/core/structured-contract/worktree-read.js';
import {
  snapshotWorktree,
  snapshotWorktreeFiles,
} from '../../../../src/change-requests/core/structured-contract/worktree-snapshot.js';
import { parseLocator } from '../../../../src/shared/core/domain/citation/locator.js';
import { lookup, sourceEntryOf } from '../../../../src/shared/core/domain/citation/sources.js';
import type { Listing } from '../../../../src/shared/core/domain/citation/types.js';

let root: string;
let outside: string;
let listing: Listing;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-listing-'));
  outside = await mkdtemp(path.join(tmpdir(), 'rogo-listing-outside-'));
  await mkdir(path.join(root, 'src', 'lib'), { recursive: true });
  await mkdir(path.join(root, 'empty'));
  await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(path.join(root, 'src', 'lib', 'b.ts'), 'export const b = 2;\n');
  await writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
  await writeFile(path.join(outside, 'secret.txt'), 'secret\n');
  await symlink(path.join(outside, 'secret.txt'), path.join(root, 'src', 'escape.txt'));
  await symlink(path.join(root, 'src', 'lib'), path.join(root, 'linked'));
  const taken = await snapshotWorktree(root);
  if (taken === null) throw new Error('the fixture worktree could not be listed');
  listing = taken;
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

describe('snapshotWorktree — every path with its kind', () => {
  it('a file, a directory, an empty directory, a symlink out of the tree and one to a directory in it', () => {
    expect(
      Object.fromEntries([...listing.entries].toSorted(([a], [b]) => (a < b ? -1 : 1))),
    ).toEqual({
      empty: 'directory',
      linked: 'symlink',
      node_modules: 'directory',
      src: 'directory',
      'src/a.ts': 'file',
      'src/escape.txt': 'symlink',
      'src/lib': 'directory',
      'src/lib/b.ts': 'file',
    });
  });

  it('a skipped directory is listed and not walked: it is unwalked, and nothing under it is listed', () => {
    expect([...listing.unwalked]).toEqual(['node_modules']);
    expect(listing.entries.has('node_modules/pkg')).toBe(false);
  });

  it('`snapshotWorktreeFiles` is its key set, as before', async () => {
    expect(await snapshotWorktreeFiles(root)).toEqual(new Set(listing.entries.keys()));
  });

  it('past the entry cap the listing is discarded, not half-trusted; at the cap it holds', async () => {
    expect(await snapshotWorktree(root, { maxEntries: 7 })).toBeNull();
    expect((await snapshotWorktree(root, { maxEntries: 8 }))?.entries.size).toBe(8);
  });

  it('an empty or absent worktree is null — "we could not look"', async () => {
    const bare = await mkdtemp(path.join(tmpdir(), 'rogo-listing-bare-'));
    try {
      expect(await snapshotWorktree(bare)).toBeNull();
      expect(await snapshotWorktree(path.join(bare, 'gone'))).toBeNull();
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    'a directory that cannot be read is unwalked, so what is under it is not known',
    async () => {
      const locked = await mkdtemp(path.join(tmpdir(), 'rogo-listing-locked-'));
      await mkdir(path.join(locked, 'shut'));
      await writeFile(path.join(locked, 'shut', 'a.ts'), 'x\n');
      await writeFile(path.join(locked, 'open.ts'), 'x\n');
      await chmod(path.join(locked, 'shut'), 0o000);
      try {
        const taken = await snapshotWorktree(locked);
        expect(taken?.unwalked).toEqual(new Set(['shut']));
        expect(lookup(parseLocator('shut/a.ts'), { listing: taken }, { need: 'path' })).toEqual({
          found: null,
          why: 'no_snapshot',
          path: 'shut/a.ts',
        });
      } finally {
        await chmod(path.join(locked, 'shut'), 0o755);
        await rm(locked, { recursive: true, force: true });
      }
    },
  );
});

describe('readWorktreeFiles — a directory carries its entries', () => {
  it('still `not_a_file`, with its entries sorted and a subdirectory’s ending in `/`', async () => {
    const [src, empty] = await readWorktreeFiles(root, ['src', 'empty']);
    expect(src).toEqual({
      path: 'src',
      content: null,
      notChecked: 'not_a_file',
      entries: ['a.ts', 'escape.txt', 'lib/'],
    });
    expect(empty).toEqual({ path: 'empty', content: null, notChecked: 'not_a_file', entries: [] });
  });

  it('capped, with the total, past MAX_DIRECTORY_ENTRIES', async () => {
    const many = await mkdtemp(path.join(tmpdir(), 'rogo-listing-many-'));
    try {
      await mkdir(path.join(many, 'big'));
      const count = MAX_DIRECTORY_ENTRIES + 5;
      await Promise.all(
        Array.from({ length: count }, (_, index) =>
          writeFile(path.join(many, 'big', `f${String(index).padStart(4, '0')}.ts`), ''),
        ),
      );
      const [big] = await readWorktreeFiles(many, ['big']);
      expect(big?.entries).toHaveLength(MAX_DIRECTORY_ENTRIES);
      expect(big?.entries?.[0]).toBe('f0000.ts');
      expect(big?.total).toBe(count);
    } finally {
      await rm(many, { recursive: true, force: true });
    }
  });

  it('the containment checks stay: a symlink out of the tree is outside it, entries or not', async () => {
    const [escaping, linked] = await readWorktreeFiles(root, ['src/escape.txt', 'linked']);
    expect(escaping).toEqual({
      path: 'src/escape.txt',
      content: null,
      notChecked: 'outside_worktree',
    });
    // A link to a directory inside the tree is read as that directory.
    expect(linked).toMatchObject({ notChecked: 'not_a_file', entries: ['b.ts'] });
  });
});

describe('lookup over the typed listing and the reads', () => {
  it('an empty directory is found, with no entries', async () => {
    expect(lookup(parseLocator('empty/'), { listing }, { need: 'excerpt' })).toEqual({
      found: true,
      kind: 'directory',
      path: 'empty',
      via: 'listing',
      entries: [],
    });
    const reads = await readWorktreeFiles(root, ['empty']);
    const contents = new Map(reads.map((read) => [read.path, sourceEntryOf(read)]));
    expect(lookup(parseLocator('empty'), { contents }, { need: 'excerpt' })).toEqual({
      found: true,
      kind: 'directory',
      path: 'empty',
      via: 'contents',
      entries: [],
    });
  });

  it('a file is found on the listing, and its line once read', async () => {
    expect(lookup(parseLocator('src/a.ts'), { listing }, { need: 'path' })).toMatchObject({
      found: true,
      kind: 'file',
      via: 'listing',
    });
    const reads = await readWorktreeFiles(root, ['src/a.ts']);
    const contents = new Map(reads.map((read) => [read.path, sourceEntryOf(read)]));
    expect(
      lookup(parseLocator('src/a.ts:1'), { listing, contents }, { need: 'place' }),
    ).toMatchObject({
      found: true,
      via: 'contents',
      place: { how: 'line', line: 1 },
    });
    expect(
      lookup(parseLocator('src/a.ts:2'), { listing, contents }, { need: 'place' }),
    ).toMatchObject({
      found: false,
      why: 'line_past_end',
    });
  });

  it('a symlink out of the tree: there by the listing, not checked once read (decision 2)', async () => {
    expect(lookup(parseLocator('src/escape.txt'), { listing }, { need: 'path' })).toMatchObject({
      found: true,
    });
    expect(lookup(parseLocator('src/escape.txt:1'), { listing }, { need: 'place' })).toEqual({
      found: null,
      why: 'not_read',
      path: 'src/escape.txt',
    });
    const reads = await readWorktreeFiles(root, ['src/escape.txt']);
    const contents = new Map(reads.map((read) => [read.path, sourceEntryOf(read)]));
    expect(
      lookup(parseLocator('src/escape.txt:1'), { listing, contents }, { need: 'place' }),
    ).toEqual({
      found: null,
      why: 'outside_worktree',
      path: 'src/escape.txt',
    });
  });

  it('a path under a skipped directory is not checked, never "not there" (decision 7)', () => {
    expect(
      lookup(parseLocator('node_modules/pkg/index.js'), { listing }, { need: 'path' }),
    ).toEqual({
      found: null,
      why: 'no_snapshot',
      path: 'node_modules/pkg/index.js',
    });
    expect(lookup(parseLocator('src/missing.ts'), { listing }, { need: 'path' })).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/missing.ts',
    });
  });

  it('a missing path reads `absent` — the doer’s', async () => {
    const reads = await readWorktreeFiles(root, ['src/missing.ts']);
    const contents = new Map(reads.map((read) => [read.path, sourceEntryOf(read)]));
    expect(lookup(parseLocator('src/missing.ts:3'), { contents }, { need: 'place' })).toEqual({
      found: false,
      why: 'no_file',
      path: 'src/missing.ts',
    });
  });
});
