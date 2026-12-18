// BaseMoves in memory, for the specs of what reads it (the Dispatcher, stage 4
// 7c). Each repository is its default branch's first-parent line at origin,
// and how much of it the last fetch saw; a merge is one commit on the line, as
// it is on a real branch. Files are placed with the code map a spec gives, the
// way the git adapter places them. The adapter over git runs the same
// contract (`test/port-contracts/BaseMoves.contract.ts`).

import type { CompiledAreaIndex } from '@rogo/api-schemas';

import { isRogoRecord } from '@rogo/api-schemas/primitives';
import { placeChanges } from '../../../../change-requests/core/pipeline/in-flight/areas.js';
import type {
  BaseMoves,
  BaseMovesResult,
  BaseMovesSince,
  LandedCommit,
  LandedPath,
} from '../../../../change-requests/core/ports/BaseMoves.port.js';

interface FakeCommit {
  sha: string;
  at: Date;
  subject: string;
  author: FakeAuthor;
  files: string[];
  paths: LandedPath[];
}

export interface FakeAuthor {
  name: string;
  email: string;
}

export type FakeEdit =
  | { write: string; lines: number }
  | { binary: string }
  | { rename: string; to: string };

const SEED_AUTHOR: FakeAuthor = { name: 'Seed', email: 'seed@example.com' };

interface FakeRepository {
  // Origin's first-parent line, oldest first.
  line: FakeCommit[];
  // How many of them the last fetch saw.
  fetched: number;
  index: CompiledAreaIndex | null;
  lines: Map<string, number>;
}

// Byte order, as git lists paths.
function byPath(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export class FakeBaseMoves implements BaseMoves {
  private readonly repositories = new Map<string, FakeRepository>();
  // Merge commit to change request, as the closer recorded it.
  private readonly merges = new Map<string, string>();
  private readonly fetched = new Map<string, Date>();
  private shas = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  // A repository whose default branch has one commit, fetched; its sha.
  addRepository(
    repositoryId: string,
    options: { index?: CompiledAreaIndex | null; at?: Date; files?: string[] } = {},
  ): string {
    const lines = new Map<string, number>();
    const edits = (options.files ?? ['README.md']).map((path) => ({ write: path, lines: 1 }));
    const first = this.commit(lines, edits, options.at ?? this.now(), 'init', SEED_AUTHOR);
    this.repositories.set(repositoryId, {
      line: [first],
      fetched: 1,
      index: options.index ?? null,
      lines,
    });
    return first.sha;
  }

  // Today's code map changed.
  setIndex(repositoryId: string, index: CompiledAreaIndex | null): void {
    this.repositoryOf(repositoryId).index = index;
  }

  // A commit lands on origin's default branch: seen after the next refresh.
  land(repositoryId: string, files: string[], at: Date = this.now(), subject?: string): string {
    return this.landEdits(
      repositoryId,
      files.map((path) => ({ write: path, lines: 1 })),
      at,
      SEED_AUTHOR,
      subject ?? `change ${files.join(', ')}`,
    );
  }

  landEdits(
    repositoryId: string,
    edits: FakeEdit[],
    at: Date,
    author: FakeAuthor,
    subject = 'edit',
  ): string {
    const repo = this.repositoryOf(repositoryId);
    const commit = this.commit(repo.lines, edits, at, subject, author);
    repo.line.push(commit);
    return commit.sha;
  }

  // A branch merged with a merge commit: one commit on the line, with every
  // file the branch changed. Named by its change request when one merged it.
  merge(
    repositoryId: string,
    branch: string[][],
    at: Date = this.now(),
    changeRequestId: string | null = null,
  ): string {
    const files = [...new Set(branch.flat())];
    const sha = this.land(repositoryId, files, at, 'Merge');
    if (changeRequestId !== null) this.merges.set(sha, changeRequestId);
    return sha;
  }

  // History rewritten: the line set back to `to`, one new commit on top.
  forcePush(repositoryId: string, to: string, files: string[], at: Date = this.now()): string {
    const repo = this.repositoryOf(repositoryId);
    const keep = repo.line.findIndex((c) => c.sha === to);
    if (keep === -1) throw new Error(`no commit ${to} on the branch`);
    repo.line.splice(keep + 1);
    repo.fetched = Math.min(repo.fetched, repo.line.length);
    return this.land(repositoryId, files, at, 'rewrite');
  }

  since(repositoryId: string, since: BaseMovesSince): Promise<BaseMovesResult> {
    const repo = this.repositories.get(repositoryId);
    if (repo === undefined) return Promise.resolve({ unknown: 'no_checkout' });
    const line = repo.line.slice(0, repo.fetched);
    const head = line.at(-1);
    if (head === undefined) return Promise.resolve({ unknown: 'no_checkout' });
    let after: number;
    if ('sha' in since) {
      after = line.findIndex((c) => c.sha === since.sha);
      if (after === -1) return Promise.resolve({ unknown: 'no_such_commit' });
    } else {
      const at = new Date(since.at);
      if (Number.isNaN(at.getTime())) throw new Error(`"${since.at}" is not a time`);
      after = line.findLastIndex((c) => c.at <= at);
    }
    let end = line.length;
    if (since.until !== undefined) {
      const until = new Date(since.until);
      if (Number.isNaN(until.getTime())) throw new Error(`"${since.until}" is not a time`);
      end = line.findLastIndex((c) => c.at <= until) + 1;
    }
    return Promise.resolve({
      head: head.sha,
      commits: line
        .slice(after + 1, Math.max(after + 1, end))
        .map((c) => this.landed(repo.index, c)),
    });
  }

  refresh(repositoryId: string): Promise<void> {
    const repo = this.repositories.get(repositoryId);
    if (repo !== undefined) {
      repo.fetched = repo.line.length;
      this.fetched.set(repositoryId, this.now());
    }
    return Promise.resolve();
  }

  fetchedAt(repositoryId: string): string | null {
    return this.fetched.get(repositoryId)?.toISOString() ?? null;
  }

  private landed(index: CompiledAreaIndex | null, c: FakeCommit): LandedCommit {
    const areas = placeChanges(
      index,
      [],
      c.files.filter((file) => !isRogoRecord(file)),
    );
    return {
      sha: c.sha,
      at: c.at.toISOString(),
      subject: c.subject,
      author: { ...c.author },
      changeRequestId: this.merges.get(c.sha) ?? null,
      functionalAreas: areas.changed.map((a) => ({ functionalAreaId: a.areaId, files: a.files })),
      unclaimed: areas.unclaimed,
      paths: c.paths.map((p) => ({ ...p })),
    };
  }

  private commit(
    lines: Map<string, number>,
    edits: FakeEdit[],
    at: Date,
    subject: string,
    author: FakeAuthor,
  ): FakeCommit {
    this.shas += 1;
    const files: string[] = [];
    const paths = new Map<string, LandedPath>();
    for (const edit of edits) {
      if ('rename' in edit) {
        lines.set(edit.to, lines.get(edit.rename) ?? 0);
        lines.delete(edit.rename);
        files.push(edit.rename, edit.to);
        paths.set(edit.to, { path: edit.to, added: 0, removed: 0 });
      } else if ('binary' in edit) {
        lines.set(edit.binary, 0);
        files.push(edit.binary);
        paths.set(edit.binary, { path: edit.binary, added: 0, removed: 0 });
      } else {
        const removed = lines.get(edit.write) ?? 0;
        lines.set(edit.write, edit.lines);
        files.push(edit.write);
        paths.set(edit.write, { path: edit.write, added: edit.lines, removed });
      }
    }
    return {
      sha: this.shas.toString(16).padStart(40, '0'),
      // Whole seconds, as git keeps a commit's time.
      at: new Date(Math.floor(at.getTime() / 1000) * 1000),
      subject,
      author: { ...author },
      files: [...new Set(files)].toSorted(byPath),
      paths: [...paths.values()].toSorted((a, b) => byPath(a.path, b.path)),
    };
  }

  private repositoryOf(repositoryId: string): FakeRepository {
    const repo = this.repositories.get(repositoryId);
    if (repo === undefined) throw new Error(`no repository ${repositoryId}`);
    return repo;
  }
}
