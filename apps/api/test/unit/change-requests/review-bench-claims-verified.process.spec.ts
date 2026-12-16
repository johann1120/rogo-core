// `pnpm review:bench -- --check claims-verified` (verified-review-cycle 3.7) on the synthetic corpus
// (review-bench-fixture/) with a fake verifier: registered as a check of claims that reads every
// claim too (`read_all`); the routed run sends only the claims the deterministic checks leave for
// reading, `read_all` sends every one; the score — catches, false flags, an unanswered claim apart,
// and a flip rate per claim kind. And the look-only copy the bench hands the verifier's run: a
// checkout of its own, what changed in it read, and removed.

/* eslint-disable security/detect-non-literal-fs-filename -- the temp folders the spec makes */

import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lookOnlyCopyOf } from '../../../scripts/review-bench/look-only.js';

const exec = promisify(execFile);

// The code the synthetic claims are about: `write` runs before `emit` (syn-dd1-k2 says so, and is
// labelled false — but only reading decides an order).
const SOURCE_A =
  "export function run(log) {\n  emit();\n  log.info({ id: 1 }, 'a.done');\n  log.info({}, 'a.start');\n  write();\n}\n";

let worktree: string;

beforeAll(async () => {
  worktree = await mkdtemp(path.join(os.tmpdir(), 'rogo-bench-verified-'));
  await mkdir(path.join(worktree, 'src'), { recursive: true });
  await writeFile(path.join(worktree, 'src/a.ts'), SOURCE_A);
});

afterAll(async () => {
  await rm(worktree, { recursive: true, force: true });
});

describe('the look-only copy the bench hands the verifier', () => {
  it('opens a checkout of its own, reads what changed in it, and removes it', async () => {
    const repo = await mkdtemp(path.join(os.tmpdir(), 'rogo-bench-look-only-'));
    try {
      const git = (...args: string[]) =>
        exec('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
      await git('init', '--quiet');
      await writeFile(path.join(repo, 'a.ts'), 'export const a = 1;\n');
      await git('add', '-A');
      await git('commit', '--quiet', '-m', 'one');
      // Untracked in the worktree: the copy has it too.
      await writeFile(path.join(repo, 'b.ts'), 'export const b = 2;\n');
      const access_ = lookOnlyCopyOf(repo);
      const copy = await access_.open();
      expect(copy.path).toMatch(/\.look-only\/[0-9a-f-]{36}$/);
      await access(path.join(copy.path, 'b.ts'));
      expect(await access_.changes(copy)).toEqual({
        paths: [],
        indexMoved: false,
        headMoved: false,
      });
      await writeFile(path.join(copy.path, 'a.ts'), 'export const a = 3;\n');
      expect((await access_.changes(copy)).paths).toEqual(['a.ts']);
      await access_.remove(copy);
      await expect(access(copy.path)).rejects.toThrow();
      await expect(access(`${repo}.look-only`)).rejects.toThrow();
      // A design's batches open copies of the one worktree side by side: none trips on another's
      // lock on the worktree's index.
      const copies = await Promise.all([1, 2, 3, 4].map(() => lookOnlyCopyOf(repo).open()));
      expect(new Set(copies.map((one) => one.path)).size).toBe(4);
      await Promise.all(copies.map((one) => access_.remove(one)));
      await expect(access(`${repo}.look-only`)).rejects.toThrow();
    } finally {
      await rm(repo, { recursive: true, force: true });
      await rm(`${repo}.look-only`, { recursive: true, force: true });
    }
  });
});
