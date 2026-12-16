// Co-change partners mined from `git log --name-only` (design-stage req §34).
//
// The question it answers is one nobody can answer from reading the diff:
// "when this file changed in the past, what else changed with it?" A design
// that touches a file whose historical partner it never mentions is usually
// a design with a hole in it — but only usually, which is why this is
// advisory input and never a gate.
//
// Never throws. A shallow clone, a fresh repo, a detached worktree: all
// legitimately yield nothing, and a design must not fail because its history
// is thin.

import { getLogger } from '../../../logger.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import type {
  CoChangePartner,
  CoChangeReport,
  ICoChangeIndex,
} from '../../core/ports/CoChangeIndex.port.js';

// How far back to look. Far enough to see a pattern, near enough that a
// long-lived repo's ancient structure does not drown the recent one.
const COMMIT_WINDOW = 500;
// A partner that appeared once is noise; the report is for a human to skim.
const MIN_CO_OCCURRENCES = 2;
const MAX_PARTNERS = 20;

export class GitLogCoChangeIndex implements ICoChangeIndex {
  constructor(private readonly execution: GitExecutionClient = processGitExecution) {}

  async partners(worktreePath: string, paths: string[]): Promise<CoChangeReport> {
    if (paths.length === 0) return { partners: [], commitsScanned: 0 };
    const query = new Set(paths);
    try {
      const raw = await this.execution
        .client(worktreePath)
        .raw([
          'log',
          `--max-count=${String(COMMIT_WINDOW)}`,
          '--name-only',
          '--pretty=format:%x00%H',
        ]);
      return foldCoChange(raw, query);
    } catch (error: unknown) {
      getLogger().warn({ worktreePath, error }, 'cochange.mine_failed');
      return { partners: [], commitsScanned: 0 };
    }
  }
}

// Pure fold over `git log` output, exported so the parsing is unit-testable
// without a repository. Commits are NUL-delimited so a commit message can
// never be mistaken for a filename.
export function foldCoChange(raw: string, query: ReadonlySet<string>): CoChangeReport {
  const counts = new Map<string, { count: number; lastSha: string }>();
  let commitsScanned = 0;

  for (const chunk of raw.split('\0')) {
    const lines = chunk.split('\n').filter((line) => line.trim() !== '');
    const sha = lines.shift();
    if (sha === undefined) continue;
    commitsScanned += 1;
    if (!lines.some((file) => query.has(file))) continue;
    for (const file of lines) {
      if (query.has(file)) continue;
      const existing = counts.get(file);
      // The FIRST sighting is the most recent one: git log is newest-first.
      counts.set(file, {
        count: (existing?.count ?? 0) + 1,
        lastSha: existing?.lastSha ?? sha,
      });
    }
  }

  const partners: CoChangePartner[] = [...counts.entries()]
    .filter(([, v]) => v.count >= MIN_CO_OCCURRENCES)
    .map(([path, v]) => ({ path, count: v.count, lastSha: v.lastSha }))
    .toSorted((a, b) => b.count - a.count || a.path.localeCompare(b.path))
    .slice(0, MAX_PARTNERS);

  return { partners, commitsScanned };
}
