// RepositoryLog in memory: per repository, a line of commits in the order they were added (each
// one's parent the one before), HEAD the last.

import type { RepositoryCommit, RepositoryLog, RepositoryLogRange } from '../RepositoryLog.port.js';

export class InMemoryRepositoryLog implements RepositoryLog {
  private readonly lines = new Map<string, RepositoryCommit[]>();

  add(repositoryId: string, commit: RepositoryCommit): this {
    const line = this.lines.get(repositoryId) ?? [];
    line.push({ ...commit, paths: [...commit.paths] });
    this.lines.set(repositoryId, line);
    return this;
  }

  log(repositoryId: string, range: RepositoryLogRange): Promise<RepositoryCommit[] | null> {
    const line = this.lines.get(repositoryId);
    if (line === undefined) return Promise.resolve(null);
    const from = range.fromSha === undefined ? -1 : line.findIndex((c) => c.sha === range.fromSha);
    const to =
      range.toSha === undefined ? line.length - 1 : line.findIndex((c) => c.sha === range.toSha);
    if (from === -1 && range.fromSha !== undefined) return Promise.resolve(null);
    if (to === -1) return Promise.resolve(null);
    const paths = range.paths ?? [];
    const found = line
      .slice(from + 1, to + 1)
      .filter((c) => paths.length === 0 || c.paths.some((p) => paths.some((q) => under(p, q))))
      .toReversed()
      .slice(0, range.limit)
      .map((c) => ({ ...c, paths: [...c.paths] }));
    return Promise.resolve(found);
  }
}

// `path` is `filter` itself or a file under the folder `filter`.
function under(path: string, filter: string): boolean {
  let folder = filter;
  while (folder.endsWith('/')) folder = folder.slice(0, -1);
  return path === folder || path.startsWith(`${folder}/`);
}
