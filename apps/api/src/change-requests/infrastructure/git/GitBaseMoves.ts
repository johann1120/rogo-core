// BaseMoves over git (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7b "What landed since"): a repository's default branch read from the bare
// clone the functional area store already reads and fetches
// (`$SOURCE_ROOT/<clone root>.git`, origin mirrored under
// `refs/remotes/origin/*`). No second clone, and no fetch on a read: `since`
// reads what the clone last fetched, `refresh` is the store's fetch.
//
// First-parent only: a Rogo merge (`--no-ff`, or GitHub's merge commit) is one
// commit on the branch, its files against its first parent, and the commits of
// the branch it merged are not listed again.
//
// Each commit's files are read from git once and kept: a commit's files never
// change. They are placed with today's code map on every read, in memory, so a
// map that changed places them anew. Only the first-parent list is read again,
// and only when the head moved.
//
// A commit is named as a change request's merge by the closer's record of it
// (`merges`), or — for a pull request a person merged on the host, which no
// closer records — by what the commit says of itself (`hostMerges`): the pull
// request its subject names (`Merge pull request #n from …`, a squash's
// trailing `(#n)`), else the branch its second parent heads, as the clone
// mirrors origin (_plans/functional-areas/functional-area-hierarchy.md,
// Phase 5, "Merge seen"). Seeing that merge is what releases the work that
// waits for the change request.

import { lstat } from 'node:fs/promises';

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { isRogoRecord } from '@rogo/api-schemas/primitives';
import type { IFunctionalAreaStore } from '../../../governance/core/code-map-driven-governance/functional-area-store.js';
import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import { fsFallback, gitFallback } from '../../../shared/infrastructure/git/git-failure.js';
import { SAFE_BARE } from '../../../shared/infrastructure/git/safe-bare.js';
import { barePath } from '../../core/domain/worktree-layout.js';
import { placeChanges } from '../../core/pipeline/in-flight/areas.js';
import type { HostMerge } from '../../core/pipeline/in-flight/facts.js';
import type {
  BaseMoves,
  BaseMovesResult,
  BaseMovesSince,
  LandedCommit,
  LandedPath,
} from '../../core/ports/BaseMoves.port.js';

// A basis reaches git as a revision argument, so it is a full commit id and
// nothing else (sha-1 or sha-256).
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// Commits whose files are read in one `git log --no-walk`.
const FILES_BATCH = 200;
// Bounds on what is kept in memory: the files of this many commits, and this
// many first-parent lists (one per basis and head).
const FILES_KEPT = 20_000;
const LISTS_KEPT = 1000;

// What the log formats put between a commit's fields (`%x1f`) and before
// each commit (`%x01`): neither is in a subject or a path.
const FIELD = '\u001F';
const COMMIT = '\u0001';

const NOTHING_CHANGED: Changed = { files: [], paths: [] };
const NUMSTAT = /^(\d+|-)\t(\d+|-)\t(.*)$/s;

const NO_CHECKOUT: BaseMovesResult = { unknown: 'no_checkout' };
const NO_SUCH_COMMIT: BaseMovesResult = { unknown: 'no_such_commit' };

// The one git call the adapter makes, so a spec can count what it reads.
export type BareGit = (bare: string, args: string[]) => Promise<string>;

export interface GitBaseMovesOptions {
  // Where a repository's bare clone is: `<sourceRoot>/<clone root>.git`.
  sourceRoot: string;
  resolveRepoRoot: (repositoryId: string) => Promise<string>;
  repositories: Pick<IRepositoryService, 'findById'>;
  // Today's code map, and the fetch: the store's `refresh` fetches the clone.
  areas: Pick<IFunctionalAreaStore, 'get' | 'refresh'>;
  // Of these commits, the merges of completed Rogo change requests: sha to
  // change request id, as the closer recorded `mergeSha`.
  merges: (repositoryId: string, shas: readonly string[]) => Promise<Map<string, string>>;
  // Of the commits no closer named, the merges a person made on the host:
  // sha to change request id, by the pull request or the branch each names
  // (`PipelineFactsReader.mergedOnHost`). Absent: none is recognised.
  hostMerges?: (repositoryId: string, merges: readonly HostMerge[]) => Promise<Map<string, string>>;
  now?: () => Date;
  git?: BareGit;
  execution?: GitExecutionClient;
}

interface Listed {
  sha: string;
  at: string;
  subject: string;
  author: { name: string; email: string };
  // Its parents, first parent first.
  parents: readonly string[];
}

interface Changed {
  files: readonly string[];
  paths: readonly LandedPath[];
}

export class GitBaseMoves implements BaseMoves {
  private readonly files = new Map<string, Changed>();
  private readonly lists = new Map<string, readonly Listed[]>();
  private readonly fetching = new Map<string, Promise<void>>();
  private readonly fetched = new Map<string, Date>();
  private readonly git: BareGit;
  private readonly now: () => Date;

  constructor(private readonly options: GitBaseMovesOptions) {
    this.git =
      options.git ??
      ((bare, args) =>
        (options.execution ?? processGitExecution).client(bare, SAFE_BARE).raw(args));
    this.now = options.now ?? (() => new Date());
  }

  async since(repositoryId: string, since: BaseMovesSince): Promise<BaseMovesResult> {
    const repo = await this.options.repositories.findById(repositoryId);
    if (repo === null) return NO_CHECKOUT;
    // Today's code map. Its first read makes the clone when there is none yet.
    // Unreadable, the commits are placed unclassified, as they always were; now it says why.
    const map = await this.options.areas.get(repositoryId).catch((error: unknown) => {
      getLogger().warn({ repositoryId, err: error }, 'base_moves.code_map.unavailable');
      return null;
    });
    const bare = barePath(this.options.sourceRoot, await this.options.resolveRepoRoot(repo.id));
    if (!(await exists(bare))) return NO_CHECKOUT;
    // Origin's tip as the clone mirrors it, as the store and the intake's pin read it.
    const head = await this.revision(bare, `origin/${repo.defaultBranch}^{commit}`);
    if (head === null) return NO_CHECKOUT;
    const from = await this.fromOf(bare, head, since);
    if (from === undefined) return NO_SUCH_COMMIT;
    const to = since.until === undefined ? head : await this.headAt(bare, head, since.until);
    if (to === null) return { head, commits: [] };
    const listed = await this.firstParent(repositoryId, bare, from, to);
    if (listed.length === 0) return { head, commits: [] };
    const shas = listed.map((c) => c.sha);
    const [files, merges] = await Promise.all([
      this.filesOf(repositoryId, bare, shas),
      this.mergesOf(repositoryId, bare, listed),
    ]);
    const index = map?.index ?? null;
    return {
      head,
      commits: listed.map(
        (c): LandedCommit => ({
          sha: c.sha,
          at: c.at,
          subject: c.subject,
          author: c.author,
          changeRequestId: merges.get(c.sha) ?? null,
          ...placed(index, files.get(c.sha)?.files ?? []),
          paths: [...(files.get(c.sha)?.paths ?? [])],
        }),
      ),
    };
  }

  // Sha to change request: the closer's records first, then what an unnamed
  // commit says of itself. The branch heads are read only when a merge commit
  // names no pull request — a person's own merge, or a subject edited on the host.
  private async mergesOf(
    repositoryId: string,
    bare: string,
    listed: readonly Listed[],
  ): Promise<Map<string, string>> {
    const named = await this.options.merges(
      repositoryId,
      listed.map((c) => c.sha),
    );
    const hostMerges = this.options.hostMerges;
    if (hostMerges === undefined) return named;
    const unnamed = listed.filter((c) => !named.has(c.sha));
    const pulls = new Map(unnamed.map((c) => [c.sha, pullRequestNamedBy(c.subject)]));
    const needsBranches = unnamed.some((c) => c.parents.length > 1 && pulls.get(c.sha) === null);
    const heads = needsBranches ? await this.branchHeads(bare) : new Map<string, string[]>();
    const candidates: HostMerge[] = unnamed.flatMap((c) => {
      const pullRequest = pulls.get(c.sha) ?? null;
      const second = c.parents[1];
      const branches =
        pullRequest === null && second !== undefined ? (heads.get(second) ?? []) : [];
      return pullRequest === null && branches.length === 0
        ? []
        : [{ sha: c.sha, at: c.at, pullRequest, branches }];
    });
    if (candidates.length === 0) return named;
    const host = await hostMerges(repositoryId, candidates);
    return new Map([...named, ...host]);
  }

  // Every branch origin has, as the clone mirrors it: its head to its names.
  private async branchHeads(bare: string): Promise<Map<string, string[]>> {
    const out = await this.git(bare, [
      'for-each-ref',
      '--format=%(objectname)%1f%(refname:lstrip=3)',
      'refs/remotes/origin',
    ]).catch(gitFallback('', { op: 'baseMoves.branchHeads', extra: { bare } }));
    const heads = new Map<string, string[]>();
    for (const line of out.split('\n')) {
      const [sha = '', branch = ''] = line.split(FIELD);
      if (sha === '' || branch === '' || branch === 'HEAD') continue;
      heads.set(sha, [...(heads.get(sha) ?? []), branch]);
    }
    return heads;
  }

  // One fetch per repository at a time: a sweep that comes back while the last
  // one still runs joins it instead of queueing another behind it.
  async refresh(repositoryId: string, deadlineMs: number): Promise<void> {
    let fetch = this.fetching.get(repositoryId);
    if (fetch === undefined) {
      fetch = this.options.areas
        .refresh(repositoryId)
        .then(
          (map) => {
            // The store says a failed fetch with no head: the last one stands.
            if (map?.headSha != null) this.fetched.set(repositoryId, this.now());
          },
          (error: unknown) => {
            getLogger().warn({ repositoryId, err: error }, 'base_moves.fetch_failed');
          },
        )
        .finally(() => {
          this.fetching.delete(repositoryId);
        });
      this.fetching.set(repositoryId, fetch);
    }
    await within(fetch, deadlineMs);
  }

  fetchedAt(repositoryId: string): string | null {
    return this.fetched.get(repositoryId)?.toISOString() ?? null;
  }

  // ── the basis ──────────────────────────────────────────────────────────────

  // The commit to read after: the basis itself when it is on the branch, the
  // head at a time, or null when the branch has nothing that old (everything
  // landed after). Undefined: the commit is not on the branch. `git log X..head`
  // does not fail after a force push, so the ancestry is asked first. Asked as
  // `merge-base X head` equal to X, which is `merge-base --is-ancestor`: that
  // form answers by its exit code alone, and simple-git reports no failure
  // that writes nothing.
  private async fromOf(
    bare: string,
    head: string,
    since: BaseMovesSince,
  ): Promise<string | null | undefined> {
    if ('sha' in since) {
      if (!COMMIT_ID.test(since.sha)) return undefined;
      // An unknown commit fails loudly; unrelated histories print nothing.
      const base = await this.git(bare, ['merge-base', since.sha, head]).then(
        (out) => out.trim(),
        gitFallback('', { op: 'baseMoves.mergeBase', extra: { bare } }),
      );
      return base === since.sha ? since.sha : undefined;
    }
    return this.headAt(bare, head, since.at);
  }

  private async headAt(bare: string, head: string, time: string): Promise<string | null> {
    const at = new Date(time);
    if (Number.isNaN(at.getTime())) throw new Error(`"${time}" is not a time`);
    const out = await this.git(bare, [
      'rev-list',
      '-1',
      '--first-parent',
      `--before=${at.toISOString()}`,
      head,
    ]);
    return out.trim() === '' ? null : out.trim();
  }

  // The first-parent commits after `from` up to the head, oldest first. Kept
  // per basis and head: read again only when the head moved.
  private async firstParent(
    repositoryId: string,
    bare: string,
    from: string | null,
    head: string,
  ): Promise<readonly Listed[]> {
    const key = `${repositoryId}:${from ?? 'root'}..${head}`;
    const kept = this.lists.get(key);
    if (kept !== undefined) return kept;
    const out = await this.git(bare, [
      'log',
      '--first-parent',
      '--reverse',
      '--format=%H%x1f%cI%x1f%P%x1f%an%x1f%ae%x1f%s',
      from === null ? head : `${from}..${head}`,
    ]);
    const listed = out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [sha = '', at = '', parents = '', name = '', email = '', ...subject] =
          line.split(FIELD);
        return {
          sha,
          at: new Date(at).toISOString(),
          subject: subject.join(FIELD),
          author: { name, email },
          parents: parents.split(' ').filter((p) => p !== ''),
        };
      });
    keep(this.lists, key, listed, LISTS_KEPT);
    return listed;
  }

  // Each commit's files against its first parent, read from git once. A
  // rename counts as its two paths: it leaves one place and lands in another.
  private async filesOf(
    repositoryId: string,
    bare: string,
    shas: readonly string[],
  ): Promise<Map<string, Changed>> {
    const key = (sha: string): string => `${repositoryId}:${sha}`;
    const missing = shas.filter((sha) => !this.files.has(key(sha)));
    for (let i = 0; i < missing.length; i += FILES_BATCH) {
      const batch = missing.slice(i, i + FILES_BATCH);
      const out = await this.git(bare, [
        '-c',
        'log.showRoot=true',
        'log',
        '--no-walk=unsorted',
        '--diff-merges=first-parent',
        '-M',
        '--numstat',
        '-z',
        '--format=%x01%H',
        ...batch,
      ]);
      for (const [sha, files] of parseFiles(out)) keep(this.files, key(sha), files, FILES_KEPT);
    }
    return new Map(shas.map((sha) => [sha, this.files.get(key(sha)) ?? NOTHING_CHANGED]));
  }

  private async revision(bare: string, rev: string): Promise<string | null> {
    return this.git(bare, ['rev-parse', '--verify', '--quiet', rev]).then(
      (out) => out.trim() || null,
      gitFallback(null, { op: 'baseMoves.revision', extra: { bare, rev } }),
    );
  }
}

// The pull request a commit's subject names as the host writes a merge: a
// merge commit's `Merge pull request #n from <owner>/<branch>`, or a squash's
// title with `(#n)` at its end. Null for any other subject.
export function pullRequestNamedBy(subject: string): number | null {
  const match =
    /^Merge pull request #(\d+) from \S/.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
  return match?.[1] === undefined ? null : Number(match[1]);
}

function parseFiles(out: string): Map<string, Changed> {
  const bySha = new Map<string, Changed>();
  for (const chunk of out.split(COMMIT)) {
    if (chunk === '') continue;
    const [sha = '', ...rest] = chunk.split('\0');
    bySha.set(sha.trim(), parseNumstat(rest.map((token) => token.replace(/^\n/, ''))));
  }
  return bySha;
}

function parseNumstat(tokens: readonly string[]): Changed {
  const files: string[] = [];
  const paths: LandedPath[] = [];
  const rest = tokens[Symbol.iterator]();
  for (const token of rest) {
    const match = NUMSTAT.exec(token);
    if (match === null) continue;
    const added = lineCount(match[1]);
    const removed = lineCount(match[2]);
    let path = match[3] ?? '';
    if (path === '') {
      files.push(rest.next().value ?? '');
      path = rest.next().value ?? '';
    }
    files.push(path);
    paths.push({ path, added, removed });
  }
  return { files, paths: paths.toSorted(byPath) };
}

function byPath(a: LandedPath, b: LandedPath): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

function lineCount(value: string | undefined): number {
  return value === undefined || value === '-' ? 0 : Number(value);
}

// A commit's files placed with the code map, as PipelineView places a change
// request's (`placeChanges`): `_rogo/` bookkeeping is the pipeline's own record,
// not a change to the code, and is left out. With no code map every file is
// unclaimed. A file counts under every functional area it belongs to, so the
// per-id counts may sum above the commit's file count
// (_plans/functional-areas/functional-area-hierarchy.md, step 2.2).
function placed(
  index: CompiledAreaIndex | null,
  files: readonly string[],
): Pick<LandedCommit, 'functionalAreas' | 'unclaimed'> {
  const areas = placeChanges(
    index,
    [],
    files.filter((file) => !isRogoRecord(file)),
  );
  return {
    functionalAreas: areas.changed.map((a) => ({ functionalAreaId: a.areaId, files: a.files })),
    unclaimed: areas.unclaimed,
  };
}

// Kept in insertion order; the oldest goes first when the bound is reached.
function keep<V>(map: Map<string, V>, key: string, value: V, bound: number): void {
  map.set(key, value);
  if (map.size <= bound) return;
  const oldest = map.keys().next();
  if (oldest.done !== true) map.delete(oldest.value);
}

// Resolves when `work` settles or `ms` passes, whichever is first; never rejects. Not `withTimeout`
// (shared/core/domain/timeout.ts), which rejects when the bound passes: a refresh waits up to its
// deadline and the caller reads whatever is there either way, and its timer is unref'd.
function within(work: Promise<void>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, ms));
    timer.unref();
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function exists(p: string): Promise<boolean> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- composed from SOURCE_ROOT and the stored clone root
  return (await lstat(p).catch(fsFallback(null, { op: 'baseMoves.exists', path: p }))) !== null;
}
