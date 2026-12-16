/* eslint-disable security/detect-non-literal-fs-filename -- test-owned temporary roots. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SimpleGit } from 'simple-git';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SourceFingerprints } from '../../../src/change-requests/infrastructure/seeds/SourceFingerprints.js';
import { GitExecution } from '../../../src/shared/infrastructure/git/GitExecution.js';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(
  raw: (args: string[]) => Promise<string>,
  repoRoot: string | null = '/edit',
) {
  const apiRoot = await mkdtemp(path.join(tmpdir(), 'source-fingerprint-'));
  roots.push(apiRoot);
  await mkdir(path.join(apiRoot, 'prisma/migrations/20260101000000_first'), { recursive: true });
  await mkdir(path.join(apiRoot, 'prisma/migrations/20260201000000_latest'));
  const factory = vi.fn(
    (_dir: string) => ({ raw, outputHandler: vi.fn() }) as unknown as SimpleGit,
  );
  const execution = new GitExecution(
    {},
    { repositoryOf: (dir) => Promise.resolve(dir), clientFactory: factory },
  );
  return {
    fingerprints: new SourceFingerprints({ apiRoot, promptRoot: apiRoot, repoRoot }, execution),
    factory,
  };
}

describe('SourceFingerprints execution boundary', () => {
  it('reads HEAD and dirty state through one injected executor', async () => {
    const raw = vi.fn((args: string[]) =>
      Promise.resolve(args[0] === 'rev-parse' ? 'abc123\n' : ' M src/change.ts\n'),
    );
    const { fingerprints, factory } = await fixture(raw);
    expect(await fingerprints.rogo()).toEqual({
      headSha: 'abc123',
      dirty: true,
      migration: '20260201000000_latest',
    });
    expect(raw.mock.calls).toEqual([[['rev-parse', 'HEAD']], [['status', '--porcelain']]]);
    expect(factory.mock.calls.map((call) => call[0])).toEqual(['/edit', '/edit']);
  });

  it('preserves a clean checkout and the unavailable-Git fallback', async () => {
    const raw = vi
      .fn<(args: string[]) => Promise<string>>()
      .mockResolvedValueOnce('abc123\n')
      .mockResolvedValueOnce('');
    const { fingerprints } = await fixture(raw);
    expect(await fingerprints.rogo()).toEqual({
      headSha: 'abc123',
      dirty: false,
      migration: '20260201000000_latest',
    });
    raw.mockRejectedValueOnce(new Error('repository unavailable'));
    expect(await fingerprints.rogo()).toEqual({
      headSha: null,
      dirty: null,
      migration: '20260201000000_latest',
    });
  });

  it('does not construct a Git client when no checkout is configured', async () => {
    const { fingerprints, factory } = await fixture(
      vi.fn(() => Promise.resolve('')),
      null,
    );
    expect(await fingerprints.rogo()).toEqual({
      headSha: null,
      dirty: null,
      migration: '20260201000000_latest',
    });
    expect(factory).not.toHaveBeenCalled();
  });
});
