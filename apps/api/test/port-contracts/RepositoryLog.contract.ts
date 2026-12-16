// The repository log's CONTRACT (_plans/tech-debt-from-retros/top-improvements-tool.md, 2.4): the
// commits after a SHA up to another or the clone's HEAD, newest first, at most `limit`; a path
// filter that takes a file and a folder; a SHA the clone lacks, or a repository with no clone,
// answers null. Run against the in-memory log in `pnpm check` (RepositoryLog.fake.spec.ts) and on
// real git in git-run-checkouts.spec.ts (a real-process spec).

import { describe, expect, it } from 'vitest';

import type { RepositoryLog } from '../../src/run-insights/core/run-analysis/ports/RepositoryLog.port.js';

export interface SeedCommit {
  subject: string;
  // The files the commit writes, by path.
  files: Record<string, string>;
}

export interface RepositoryLogHarness {
  log: RepositoryLog;
  // Commits in order on one line of history; answers their SHAs, oldest first.
  seed(repositoryId: string, commits: readonly SeedCommit[]): Promise<string[]>;
}

const LINE: SeedCommit[] = [
  { subject: 'first', files: { 'README.md': 'a' } },
  { subject: 'touch src', files: { 'src/a.ts': 'a' } },
  { subject: 'touch docs', files: { 'docs/guide.md': 'a' } },
  { subject: 'touch src again', files: { 'src/b/c.ts': 'c' } },
];

// The seeded commit at `i` (the harness seeded it).
function sha(shas: readonly string[], i: number): string {
  const found = shas.at(i);
  if (found === undefined) throw new Error(`no commit ${String(i)} was seeded`);
  return found;
}

export function describeRepositoryLogContract(
  name: string,
  makeHarness: () => Promise<RepositoryLogHarness>,
): void {
  describe(`RepositoryLog contract — ${name}`, () => {
    it('answers the commits after fromSha up to HEAD, newest first, with their paths', async () => {
      const h = await makeHarness();
      const shas = await h.seed('repo-1', LINE);
      const found = await h.log.log('repo-1', { fromSha: sha(shas, 1), limit: 10 });
      expect(found?.map((c) => c.subject)).toEqual(['touch src again', 'touch docs']);
      expect(found?.[0]?.sha).toBe(sha(shas, 3));
      expect(found?.[0]?.paths).toEqual(['src/b/c.ts']);
      expect(found?.[0]?.at).toBeInstanceOf(Date);
    });

    it('stops at toSha, and at limit', async () => {
      const h = await makeHarness();
      const shas = await h.seed('repo-1', LINE);
      const upTo = await h.log.log('repo-1', {
        fromSha: sha(shas, 0),
        toSha: sha(shas, 2),
        limit: 10,
      });
      expect(upTo?.map((c) => c.subject)).toEqual(['touch docs', 'touch src']);
      const limited = await h.log.log('repo-1', { limit: 2 });
      expect(limited?.map((c) => c.subject)).toEqual(['touch src again', 'touch docs']);
    });

    it('filters by path: a file, and a folder taking what is under it', async () => {
      const h = await makeHarness();
      const shas = await h.seed('repo-1', LINE);
      const folder = await h.log.log('repo-1', {
        fromSha: sha(shas, 0),
        paths: ['src'],
        limit: 10,
      });
      expect(folder?.map((c) => c.subject)).toEqual(['touch src again', 'touch src']);
      const file = await h.log.log('repo-1', { paths: ['docs/guide.md'], limit: 10 });
      expect(file?.map((c) => c.subject)).toEqual(['touch docs']);
      const none = await h.log.log('repo-1', { fromSha: sha(shas, 3), paths: ['src'], limit: 10 });
      expect(none).toEqual([]);
    });

    it('answers null for a SHA the clone lacks, and for a repository with no clone', async () => {
      const h = await makeHarness();
      await h.seed('repo-1', LINE);
      const missing = 'f'.repeat(40);
      expect(await h.log.log('repo-1', { fromSha: missing, limit: 10 })).toBeNull();
      expect(await h.log.log('repo-1', { toSha: missing, limit: 10 })).toBeNull();
      expect(await h.log.log('repo-unknown', { limit: 10 })).toBeNull();
    });
  });
}
