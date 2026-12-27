import { PROVISIONED_TOOLING_PATHS } from '../../../../agent-execution/core/domain/slash-commands.js';
import { worktreeOwnerReason } from '../../../../change-requests/core/domain/worktree-layout.js';
import type {
  LookOnlyChanges,
  LookOnlyCopy,
} from '../../../../models/core/domain/subscriptions/look-only-copy.js';
import { shortDigest } from '../../domain/content-digest.js';
import type { DevWorktreeRefresh, WorktreeInfo } from '../../domain/types.js';
import type {
  BaseCheckout,
  BranchMerge,
  ChangedFile,
  CodeMatch,
  CommitOptions,
  CommitRange,
  FileDiff,
  IGitService,
  MergeCheck,
  MergeConflictFile,
  MergeConflicts,
  PathBlobChange,
  PathCommit,
  PushOptions,
  ResolvedPath,
  WorktreeLocalWork,
  WorktreeMerge,
} from '../GitService.port.js';
import {
  pushLeaseRef,
  pushPendingRef,
  type TreeChange,
  WorktreeHeadMovedError,
  type WorktreeSnapshot,
} from '../GitService.port.js';
import { type FakeWorktree, fakeSha, type InMemoryStore, worktreeKey } from './store.js';

// Stable, predictable paths for the fake — assertions can reconstruct them.
function fakeWorktreePath(repoId: string, crId: string): string {
  return `/fake/repos/${repoId}/worktrees/cr-${crId}`;
}

function fakeDevWorktreePath(repoId: string, crId: string, devUser: string): string {
  return `/fake/repos/${repoId}/worktrees/cr-${crId}-${devUser}`;
}

// Namespaced under the CR's own key so a dev worktree can never be mistaken
// for it — `worktreeExists(repo, cr)` must stay false when only a dev has one.
function devWorktreeKey(repoId: string, crId: string, devUser: string): string {
  return `${worktreeKey(repoId, crId)}:${devUser}`;
}

// Matches the path shape above, used by writeFile to find the worktree
// entry. Bounded character class keeps the regex linear.
const WORKTREE_PATH_RE = /^\/fake\/repos\/([^/]+)\/worktrees\/cr-([^/]+)$/;
// The CR id at the end of any worktree path, real layout included.
const ADHOC_CR_TAIL_RE = /\/worktrees\/cr-([^/]+)\/?$/;

// One branch on origin as the fake models it: its commits, oldest first — the
// first is the tip a worktree was first cut from — and the tip is the last.
interface FakeOriginBranch {
  history: { sha: string; subject: string }[];
}

// A deterministic sha for origin's commits that leaves the shared id counter
// alone, so modelling origin never shifts another fake's ids.
function originSha(repoId: string, branch: string, n: number): string {
  return shortDigest(`origin:${repoId}:${branch}:${String(n)}`, 40);
}

function opBetween(before: string | null, after: string | null): ChangedFile['op'] {
  if (before === null) return 'A';
  return after === null ? 'D' : 'M';
}

function signedLines(content: string | null, sign: '+' | '-'): string {
  if (content === null) return '';
  const lines = content.split('\n').map((line) => sign + line);
  return `${lines.join('\n')}\n`;
}

function treeFileDiff({ path, before, after }: PathBlobChange): string {
  return `diff --git a/${path} b/${path}\n${signedLines(before, '-')}${signedLines(after, '+')}`;
}

export class FakeGitService implements IGitService {
  // Redo (stage 4, 9a): the refs `keepRef` wrote (a restart's push lease
  // among them, until a push takes it), and every forced push with its lease.
  readonly refs = new Map<string, string>();
  readonly forcedPushes: { repoId: string; branch: string; lease: string }[] = [];
  readonly pushCalls: { repoId: string; branch: string; options: PushOptions }[] = [];
  // Origin's branches, by `<repoId>:<branch>` (merge-conflict-with-main): a
  // branch is on origin once a worktree is cut from it or a spec lands a
  // commit on it (`landOnOrigin`). `headSha('origin/<branch>')` reads its tip;
  // `logRange(<CR commit>, <tip>)` names what landed since the CR last took it.
  readonly origin = new Map<string, FakeOriginBranch>();
  // What a merge from origin conflicts in, scripted (empty: it merges
  // cleanly): `mergeCheck` and `mergeIntoWorktree` name the paths,
  // `mergeConflicts` hands back the files as given.
  conflicted: MergeConflictFile[] = [];
  // Set: `ensureBareClone` — the fetch — fails with it.
  fetchFails: Error | null = null;
  // Each `pushBranch` takes the first one, if any, and fails with it.
  readonly pushFailures: Error[] = [];
  // Every branch `deleteRemoteBranch` removed from origin, in order; each call takes the first of
  // `deleteRemoteFailures`, if any, and fails with it, origin untouched.
  readonly deletedRemoteBranches: { repoId: string; branch: string }[] = [];
  readonly deleteRemoteFailures: Error[] = [];
  // Every merge resolution written, in order.
  readonly resolutions: { crId: string; theirs: string; paths: ResolvedPath[]; sha: string }[] = [];
  // The stack whose owner reason a created worktree is locked with
  // (`worktreeOwnerReason`, box-disk-maintenance 5.6), as the real adapter's
  // constructor takes it.
  stack = 'unknown';
  // Lock reasons by worktree path. Set at creation; a spec writes one to model
  // a tree another stack (or a person) locked, or deletes it for an unlocked one.
  readonly locks = new Map<string, string>();
  // `worktreeLocalWork` scripted by path; a path not here reads from the
  // store (see `worktreeLocalWork`).
  readonly localWork = new Map<string, WorktreeLocalWork>();
  // Set: `worktreeLockOwner` rejects with it (git could not be asked).
  lockOwnerFails: Error | null = null;

  // What `remoteHead` answers, by `<repoId>:<branch>`, scripted (null: not on the remote). Unset:
  // origin's modelled tip, else the local head of a branch that was pushed, else null.
  readonly remoteHeads = new Map<string, string | null>();
  // Set: `remoteHead` rejects with it (the remote could not be asked).
  remoteHeadFails: Error | null = null;

  constructor(private readonly store: InMemoryStore) {}

  private readonly history = new Map<string, string[]>();

  recordCommit(repoId: string, sha: string, parents: readonly string[] = []): void {
    this.history.set(`${repoId}:${sha}`, [...parents]);
  }

  private ancestorsOf(repoId: string, sha: string): string[] {
    const seen = new Set<string>([sha]);
    const queue = [sha];
    for (const next of queue) {
      for (const parent of this.history.get(`${repoId}:${next}`) ?? []) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        queue.push(parent);
      }
    }
    return queue;
  }

  private recordedBase(repoId: string, a: string, b: string): string | null | undefined {
    const known = [a, b].filter((sha) => this.history.has(`${repoId}:${sha}`));
    if (known.length === 0) return;
    if (known.length === 1) return null;
    const mine = new Set(this.ancestorsOf(repoId, a));
    return this.ancestorsOf(repoId, b).find((sha) => mine.has(sha)) ?? null;
  }

  ensureBareClone(repoId: string, _repoUrl: string): Promise<void> {
    if (this.fetchFails !== null) return Promise.reject(this.fetchFails);
    this.store.bareClones.add(repoId);
    return Promise.resolve();
  }

  // Origin's branch, created at its first tip when the fake meets it.
  private originBranch(repoId: string, branch: string): FakeOriginBranch {
    const key = `${repoId}:${branch}`;
    const existing = this.origin.get(key);
    if (existing !== undefined) return existing;
    const created: FakeOriginBranch = {
      history: [{ sha: originSha(repoId, branch, 0), subject: `${branch} as it was` }],
    };
    this.origin.set(key, created);
    return created;
  }

  // The files at each of origin's commits that a spec landed with files (`landOnOrigin`); a
  // commit not here has none. Kept beside the history, which `logRange` hands back as it is.
  private readonly originTrees = new Map<string, Map<string, string>>();

  // A commit lands on origin's branch, as a push from outside Rogo does; its sha. `files` are
  // added to what the branch's tip held.
  landOnOrigin(
    repoId: string,
    branch: string,
    subject: string,
    files: Readonly<Record<string, string>> = {},
  ): string {
    const origin = this.originBranch(repoId, branch);
    const tip = origin.history.at(-1)?.sha;
    const sha = originSha(repoId, branch, origin.history.length);
    origin.history.push({ sha, subject });
    const tree = new Map(tip === undefined ? [] : this.originTrees.get(tip));
    for (const [rel, content] of Object.entries(files)) tree.set(rel, content);
    this.originTrees.set(sha, tree);
    return sha;
  }

  // The files at one of origin's commits; undefined when it is not one of them.
  private originTree(repoId: string, sha: string): Map<string, string> | undefined {
    if (this.originHolding(repoId, sha) === null) return undefined;
    return new Map(this.originTrees.get(sha));
  }

  // The origin branch whose history holds `sha`, with its key's branch name.
  private originHolding(
    repoId: string,
    sha: string,
  ): { branch: FakeOriginBranch; index: number } | null {
    for (const [key, branch] of this.origin) {
      if (!key.startsWith(`${repoId}:`)) continue;
      const index = branch.history.findIndex((c) => c.sha === sha);
      if (index !== -1) return { branch, index };
    }
    return null;
  }

  // The CR worktree whose branch holds `sha` (its head or one of its commits).
  private worktreeHolding(repoId: string, sha: string): FakeWorktree | null {
    for (const [key, wt] of this.store.worktrees) {
      if (!key.startsWith(`${repoId}/`)) continue;
      if (wt.headSha === sha || wt.commits.some((c) => c.sha === sha)) return wt;
    }
    return null;
  }

  createWorktree(
    repoId: string,
    crId: string,
    branch: string,
    baseBranch: string,
  ): Promise<WorktreeInfo> {
    // A branch is cut from origin's base branch, which therefore exists there.
    const origin = this.originBranch(repoId, baseBranch);
    const base = origin.history.at(-1)?.sha ?? '';
    // A branch just cut sits on its base commit, as a real worktree's HEAD does.
    this.store.worktrees.set(worktreeKey(repoId, crId), {
      branch,
      baseBranch,
      files: new Map(),
      committedPaths: new Set(),
      committedContent: new Map(),
      headSha: base === '' ? null : base,
      commits: [],
      originBase: base,
    });
    this.locks.set(fakeWorktreePath(repoId, crId), worktreeOwnerReason(this.stack, crId));
    return Promise.resolve({ path: fakeWorktreePath(repoId, crId), branch, baseBranch });
  }

  removeWorktree(repoId: string, crId: string, branch: string | null): Promise<void> {
    this.store.worktrees.delete(worktreeKey(repoId, crId));
    // A push lease nobody took goes with its branch.
    if (branch !== null) this.refs.delete(pushLeaseRef(branch));
    this.locks.delete(fakeWorktreePath(repoId, crId));
    this.baseCheckouts.delete(`${fakeWorktreePath(repoId, crId)}.base`);
    // The sweep: every look-only copy of the CR a crash left.
    const copies = `${fakeWorktreePath(repoId, crId)}.look-only/`;
    for (const copy of [...this.lookOnlyCopies.keys()].filter((p) => p.startsWith(copies))) {
      this.lookOnlyCopies.delete(copy);
    }
    const pins = `refs/rogo/delivered/${crId}/`;
    for (const ref of [...this.deliveredTreeRefs.keys()].filter((r) => r.startsWith(pins))) {
      this.deliveredTreeRefs.delete(ref);
    }
    return Promise.resolve();
  }

  worktreeExists(repoId: string, crId: string): Promise<boolean> {
    return Promise.resolve(this.store.worktrees.has(worktreeKey(repoId, crId)));
  }

  // ── Dev worktrees ───────────────────────────────────────────────────────
  // Keyed by `<repoId>:<crId>:<devUser>` in the same map, so `worktreeExists`
  // and the CR's own worktree can never collide with a dev's.

  createDevWorktree(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<WorktreeInfo> {
    const branch = `dev/${devUser}/cr-${crId}`;
    const baseBranch = crBranch;
    const key = devWorktreeKey(repoId, crId, devUser);
    const path = fakeDevWorktreePath(repoId, crId, devUser);
    // Idempotent, like the real adapter: a second open must not wipe edits.
    if (!this.store.worktrees.has(key)) {
      const wt: FakeWorktree = {
        branch,
        baseBranch,
        files: new Map(),
        committedPaths: new Set(),
        committedContent: new Map(),
        headSha: null,
        commits: [],
      };
      // Registered under BOTH the key and the path, pointing at ONE object.
      // `worktreeAt` resolves a path through `worktreesByPath`; without the
      // second entry a commit into a dev worktree would land in a fresh ad-hoc
      // record and `devWorktreeUnpushed` would report 0 forever — the reaper
      // would then look safe while destroying work.
      this.store.worktrees.set(key, wt);
      this.store.worktreesByPath.set(path, wt);
      this.locks.set(path, worktreeOwnerReason(this.stack, crId));
    }
    return Promise.resolve({ path, branch, baseBranch });
  }

  // Fast-forward the dev's tree to whatever the CR branch has committed. The
  // fake models the two states specs actually care about: caught up (the new
  // brief and any `rejected.md` appear in the dev's tree) and diverged (the
  // dev has commits of their own — reported, never overwritten).
  refreshDevWorktree(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<DevWorktreeRefresh> {
    const dev = this.store.worktrees.get(devWorktreeKey(repoId, crId, devUser));
    if (!dev) return Promise.resolve({ state: 'absent' });
    const tip = this.store.branchFiles.get(`${repoId}:${crBranch}`);
    if (!tip) return Promise.resolve({ state: 'no-base' });
    // The dev's own commits are the divergence the real adapter refuses to
    // fast-forward over.
    if (dev.commits.length > 0) {
      return Promise.resolve({ state: 'diverged', ahead: dev.commits.length, behind: 0 });
    }
    const incoming = [...tip.entries()].filter(
      ([rel, content]) => !dev.committedPaths.has(rel) || dev.files.get(rel) !== content,
    );
    if (incoming.length === 0) return Promise.resolve({ state: 'up-to-date' });
    for (const [rel, content] of incoming) {
      dev.files.set(rel, content);
      dev.committedPaths.add(rel);
      dev.committedContent.set(rel, content);
    }
    dev.headSha = fakeSha();
    return Promise.resolve({ state: 'fast-forwarded', sha: dev.headSha });
  }

  removeDevWorktree(repoId: string, crId: string, devUser: string): Promise<void> {
    this.store.worktrees.delete(devWorktreeKey(repoId, crId, devUser));
    this.store.worktreesByPath.delete(fakeDevWorktreePath(repoId, crId, devUser));
    this.locks.delete(fakeDevWorktreePath(repoId, crId, devUser));
    return Promise.resolve();
  }

  resolveDevWorktreePath(repoId: string, crId: string, devUser: string): Promise<string> {
    return Promise.resolve(fakeDevWorktreePath(repoId, crId, devUser));
  }

  worktreeLockOwner(worktreePath: string): Promise<string | null> {
    if (this.lockOwnerFails !== null) return Promise.reject(this.lockOwnerFails);
    if (this.storedWorktreeAt(worktreePath) === undefined) return Promise.resolve(null);
    return Promise.resolve(this.locks.get(worktreePath) ?? null);
  }

  // Scripted (`localWork`) first. Otherwise from the store: no tree is
  // `missing`; a file never committed is untracked, a committed one whose
  // content moved is unstaged; a dev tree's own commits are unpushed (as
  // `devWorktreeUnpushed` models them), a CR tree's are not.
  worktreeLocalWork(worktreePath: string): Promise<WorktreeLocalWork> {
    const scripted = this.localWork.get(worktreePath);
    if (scripted !== undefined) return Promise.resolve(scripted);
    const wt = this.storedWorktreeAt(worktreePath);
    if (wt === undefined) return Promise.resolve({ state: 'missing' });
    let untracked = 0;
    let unstaged = 0;
    for (const [rel, content] of wt.files) {
      if (!wt.committedPaths.has(rel)) untracked += 1;
      else if (wt.committedContent.get(rel) !== content) unstaged += 1;
    }
    const isDev = this.store.worktreesByPath.get(worktreePath) === wt;
    return Promise.resolve({
      state: 'read',
      staged: 0,
      unstaged,
      untracked,
      unpushed: isDev ? wt.commits.length : 0,
    });
  }

  // The store's worktree at a path the fake handed out, without creating one.
  private storedWorktreeAt(worktreePath: string): FakeWorktree | undefined {
    const match = WORKTREE_PATH_RE.exec(worktreePath);
    const repoId = match?.[1];
    const crId = match?.[2];
    if (repoId !== undefined && crId !== undefined) {
      const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
      if (wt) return wt;
    }
    return this.store.worktreesByPath.get(worktreePath);
  }

  listDevWorktrees(repoId: string, crId: string): Promise<string[]> {
    const prefix = `${worktreeKey(repoId, crId)}:`;
    const users: string[] = [];
    for (const key of this.store.worktrees.keys()) {
      if (key.startsWith(prefix)) users.push(key.slice(prefix.length));
    }
    return Promise.resolve(users);
  }

  // The fake has no origin, so "unpushed" is modelled as commits recorded on
  // the dev's worktree. Enough for the reap guard's branches to be exercised.
  devWorktreeUnpushed(
    repoId: string,
    crId: string,
    _crBranch: string,
    devUser: string,
  ): Promise<number | null> {
    const wt = this.store.worktrees.get(devWorktreeKey(repoId, crId, devUser));
    if (!wt) return Promise.resolve(null);
    return Promise.resolve(wt.commits.length);
  }

  // The worktree behind a path. `/fake/repos/<repo>/worktrees/cr-<cr>` maps to
  // the store entry createWorktree made; any other path is an ad-hoc worktree
  // (a fixture's arbitrary `worktreePath`) — created on first touch, like a
  // real directory under `mkdir -p`.
  private worktreeAt(worktreePath: string): FakeWorktree {
    const match = WORKTREE_PATH_RE.exec(worktreePath);
    const repoId = match?.[1];
    const crId = match?.[2];
    if (repoId !== undefined && crId !== undefined) {
      const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
      if (wt) return wt;
    }
    let adhoc = this.store.worktreesByPath.get(worktreePath);
    if (!adhoc) {
      // A worktree path names its CR by id (`…/worktrees/cr-<crId>`, the fake
      // and the real layout alike), and that CR's RECORDED branch is the
      // tree's branch — the same value a real worktree at that path would be
      // checked out on. No CR row, or any other path, is a tree on no branch
      // at all; nothing guesses a branch name from a path.
      const named = crId ?? ADHOC_CR_TAIL_RE.exec(worktreePath)?.[1];
      const branch =
        named === undefined
          ? null
          : (this.store.changeRequests.get(named)?.featureBranchName ?? null);
      adhoc = {
        branch,
        baseBranch: 'main',
        files: new Map(),
        committedPaths: new Set(),
        committedContent: new Map(),
        headSha: null,
        commits: [],
      };
      this.store.worktreesByPath.set(worktreePath, adhoc);
    }
    return adhoc;
  }

  writeFile(worktreePath: string, relPath: string, content: string): Promise<void> {
    (this.lookOnlyCopies.get(worktreePath) ?? this.worktreeAt(worktreePath)).files.set(
      relPath,
      content,
    );
    return Promise.resolve();
  }

  // A worktree's file as it stands on disk, committed or not; null when absent. What the fake
  // workspace falls back to, as the real one reads what git wrote.
  worktreeFile(worktreePath: string, relPath: string): string | null {
    return (
      (this.lookOnlyCopies.get(worktreePath) ?? this.worktreeAt(worktreePath)).files.get(relPath) ??
      null
    );
  }

  // The file taken off the worktree's disk (the fake workspace's `remove`).
  dropWorktreeFile(worktreePath: string, relPath: string): void {
    (this.lookOnlyCopies.get(worktreePath) ?? this.worktreeAt(worktreePath)).files.delete(relPath);
  }

  // Committed reads: only what commitAll has taken; a written-but-uncommitted
  // file is invisible here, exactly as `git show HEAD:` would have it.
  readCommittedFile(worktreePath: string, relPath: string): Promise<string | null> {
    const wt = this.worktreeAt(worktreePath);
    if (!wt.committedPaths.has(relPath)) return Promise.resolve(null);
    return Promise.resolve(wt.files.get(relPath) ?? null);
  }

  listCommittedFiles(worktreePath: string, pathPrefix: string): Promise<string[]> {
    const wt = this.worktreeAt(worktreePath);
    const prefix = pathPrefix.replace(/\/$/, '');
    return Promise.resolve(
      [...wt.committedPaths]
        .filter((rel) => rel === prefix || rel.startsWith(`${prefix}/`))
        .toSorted((a, b) => a.localeCompare(b)),
    );
  }

  listWorktreeFiles(worktreePath: string, pathPrefix: string): Promise<string[]> {
    const prefix = pathPrefix.replace(/\/$/, '');
    return Promise.resolve(
      [...this.worktreeAt(worktreePath).files.keys()]
        .filter((file) => file.startsWith(`${prefix}/`))
        .toSorted((a, b) => a.localeCompare(b)),
    );
  }

  // Every committed path dated at the head commit, time 0: the fake keeps no
  // per-commit history, and one time for all means no folder reads as stale.
  lastCommits(worktreePath: string, pathPrefix: string): Promise<Map<string, PathCommit>> {
    const wt = this.worktreeAt(worktreePath);
    const prefix = pathPrefix.replace(/\/$/, '');
    const out = new Map<string, PathCommit>();
    for (const rel of wt.committedPaths) {
      if (rel === prefix || rel.startsWith(`${prefix}/`)) {
        out.set(rel, { sha: wt.headSha ?? '0'.repeat(40), at: 0 });
      }
    }
    return Promise.resolve(out);
  }

  // Origin = `store.branchFiles[repo:branch]` (what a spec "pushed"). Anything
  // there that the worktree has not committed fast-forwards in as one commit.
  syncFromOrigin(
    repoId: string,
    _repoUrl: string,
    crId: string,
    crBranch: string,
  ): Promise<{ updated: boolean; sha: string | null }> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (!wt)
      return Promise.reject(new Error(`FakeGitService.syncFromOrigin: no worktree for ${crId}`));
    // A restart's branch not pushed yet: origin's head is the one it dropped.
    if (this.refs.has(pushLeaseRef(crBranch))) {
      return Promise.resolve({ updated: false, sha: wt.headSha });
    }
    const origin = this.store.branchFiles.get(`${repoId}:${crBranch}`);
    const incoming = [...(origin?.entries() ?? [])].filter(
      ([rel, content]) => !wt.committedPaths.has(rel) || wt.committedContent.get(rel) !== content,
    );
    if (incoming.length === 0) return Promise.resolve({ updated: false, sha: wt.headSha });
    for (const [rel, content] of incoming) {
      wt.files.set(rel, content);
      wt.committedPaths.add(rel);
      wt.committedContent.set(rel, content);
    }
    wt.headSha = fakeSha();
    this.store.shaTrees.set(wt.headSha, new Map(wt.committedContent));
    wt.commits.push({
      sha: wt.headSha,
      message: 'origin: fast-forward',
      author: { name: 'origin', email: 'origin@example.com' },
      paths: incoming.map(([rel]) => rel),
    });
    return Promise.resolve({ updated: true, sha: wt.headSha });
  }

  commitInfo(
    repoId: string,
    sha: string,
  ): Promise<{ author: { name: string; email: string }; message: string } | null> {
    const all = [
      ...[...this.store.worktrees.entries()]
        .filter(([key]) => key.startsWith(`${repoId}/`))
        .map(([, wt]) => wt),
      ...this.store.worktreesByPath.values(),
    ];
    for (const wt of all) {
      const c = wt.commits.find((x) => x.sha === sha);
      if (c) return Promise.resolve({ author: c.author, message: c.message });
    }
    return Promise.resolve(null);
  }

  headSha(repoId: string, branch: string): Promise<string | null> {
    // A ref `keepRef` wrote (a redo's kept head, a push lease).
    const kept = this.refs.get(branch);
    if (kept !== undefined) return Promise.resolve(kept);
    if (branch.startsWith('origin/')) {
      const origin = this.origin.get(`${repoId}:${branch.slice('origin/'.length)}`);
      if (origin !== undefined) return Promise.resolve(origin.history.at(-1)?.sha ?? null);
    }
    for (const [key, wt] of this.store.worktrees) {
      if (key.startsWith(`${repoId}/`) && wt.branch === branch) return Promise.resolve(wt.headSha);
    }
    for (const wt of this.store.worktreesByPath.values()) {
      if (wt.branch === branch) return Promise.resolve(wt.headSha);
    }
    return Promise.resolve(null);
  }

  resolveWorktreePath(repoId: string, crId: string): Promise<string> {
    return Promise.resolve(fakeWorktreePath(repoId, crId));
  }

  // Fakes don't model branch drift (`expectedBranch` is ignored — that needs
  // real git). Path scoping and the author ARE modelled: a scoped commit only
  // takes files under the given paths, and every commit is recorded.
  commitAll(
    worktreePath: string,
    message: string,
    options: CommitOptions = {},
  ): Promise<{ committed: boolean; sha: string | null }> {
    if (this.store.commitShouldFail !== undefined) {
      const error = this.store.commitShouldFail;
      delete this.store.commitShouldFail;
      return Promise.reject(error);
    }
    const wt = this.worktreeAt(worktreePath);
    const inScope = (rel: string): boolean =>
      options.paths === undefined ||
      options.paths.some((p) => rel === p || rel.startsWith(`${p.replace(/\/$/, '')}/`));
    // Dirty = at least one in-scope file not yet committed, OR one whose
    // content has changed since its last commit (mirrors `git add -A --
    // paths`: a path committed once and edited again is dirty again — a
    // reject → fix → recommit cycle recommits the very same `result.json`).
    // Rogo's provisioned tooling and its CR folder are excluded from every commit, as the real
    // service's `<bare>/info/exclude` and its CR-folder guard do (cr-lands-as-one-commit 1.3).
    const dirty = [...wt.files.keys()].filter(
      (rel) =>
        inScope(rel) &&
        !PROVISIONED_TOOLING_PATHS.includes(rel) &&
        !rel.startsWith('_rogo/change-requests/') &&
        (!wt.committedPaths.has(rel) || wt.committedContent.get(rel) !== wt.files.get(rel)),
    );
    if (dirty.length === 0) return Promise.resolve({ committed: false, sha: null });
    for (const rel of dirty) {
      wt.committedPaths.add(rel);
      wt.committedContent.set(rel, wt.files.get(rel) ?? '');
    }
    wt.headSha = fakeSha();
    wt.commits.push({
      sha: wt.headSha,
      message,
      author: options.author ?? { name: 'Rogo Bot', email: 'rogo-bot@example.com' },
      paths: dirty,
    });
    // The branch tree follows the commit, so branch reads see what was
    // committed — one in-memory tree keyed by branch, as the real bare clone.
    const match = WORKTREE_PATH_RE.exec(worktreePath);
    if (match?.[1] !== undefined && wt.branch !== null) {
      const key = `${match[1]}:${wt.branch}`;
      const tree = this.store.branchFiles.get(key) ?? new Map<string, string>();
      for (const rel of dirty) tree.set(rel, wt.files.get(rel) ?? '');
      this.store.branchFiles.set(key, tree);
    }
    // The committed tree at this sha (seeds read files "at a sha").
    this.store.shaTrees.set(wt.headSha, new Map(wt.committedContent));
    return Promise.resolve({ committed: true, sha: wt.headSha });
  }

  async remoteHead(repoId: string, _repoUrl: string, branch: string): Promise<string | null> {
    if (this.remoteHeadFails !== null) throw this.remoteHeadFails;
    const key = `${repoId}:${branch}`;
    const scripted = this.remoteHeads.get(key);
    if (scripted !== undefined) return scripted;
    const origin = this.origin.get(key);
    if (origin !== undefined) return origin.history.at(-1)?.sha ?? null;
    if (this.store.pushedBranches.has(key)) return this.headSha(repoId, branch);
    return null;
  }

  pushBranch(
    repoId: string,
    _repoUrl: string,
    branch: string,
    options: PushOptions = {},
  ): Promise<void> {
    this.pushCalls.push({ repoId, branch, options: structuredClone(options) });
    // A push scripted to fail (a dropped connection, a refusal): it fails, origin is untouched.
    const fails = this.pushFailures.shift();
    if (fails !== undefined) return Promise.reject(fails);
    this.store.pushedBranches.add(`${repoId}:${branch}`);
    // A restart's push lease is the lease of the first push that brings none, and goes once it
    // lands.
    const lease = options.forceWithLease ?? this.refs.get(pushLeaseRef(branch));
    if (lease !== undefined) this.forcedPushes.push({ repoId, branch, lease });
    this.refs.delete(pushLeaseRef(branch));
    // Origin has the branch's head: nothing waits to be pushed any more.
    this.refs.delete(pushPendingRef(branch));
    return Promise.resolve();
  }

  squashMerge(
    repoId: string,
    sourceBranch: string,
    targetBranch: string,
    message: string,
  ): Promise<{ sha: string }> {
    const sha = fakeSha();
    this.store.merges.push({ repoId, sourceBranch, targetBranch, sha, message });
    return Promise.resolve({ sha });
  }

  deleteRemoteBranch(
    repoId: string,
    _repoUrl: string,
    branch: string,
    _options?: Pick<PushOptions, 'retry'>,
  ): Promise<void> {
    const fails = this.deleteRemoteFailures.shift();
    if (fails !== undefined) return Promise.reject(fails);
    this.deletedRemoteBranches.push({ repoId, branch });
    this.store.pushedBranches.delete(`${repoId}:${branch}`);
    this.origin.delete(`${repoId}:${branch}`);
    return Promise.resolve();
  }

  commitsAhead(repoId: string, _baseBranch: string, _headBranch: string): Promise<number> {
    // Model "ahead" as: any worktree in this repo has moved off the base it was cut from.
    for (const [key, wt] of this.store.worktrees) {
      if (key.startsWith(`${repoId}/`) && wt.headSha !== null && wt.headSha !== wt.originBase)
        return Promise.resolve(1);
    }
    return Promise.resolve(0);
  }

  diff(repoId: string, crId: string, _baseBranch: string): Promise<string> {
    // No real git here — synthesize a unified diff that presents every tracked
    // file as additions. Enough for the UI to render; deterministic for tests.
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (!wt || wt.files.size === 0) return Promise.resolve('');
    const chunks = [...wt.files.entries()].map(([rel, content]) => {
      const lines = content.split('\n');
      const added = lines.map((l) => `+${l}`).join('\n');
      return `diff --git a/${rel} b/${rel}\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${String(lines.length)} @@\n${added}`;
    });
    return Promise.resolve(chunks.join('\n'));
  }

  readFile(repoId: string, crId: string, relPath: string): Promise<string | null> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    return Promise.resolve(wt?.files.get(relPath) ?? null);
  }

  // ── Per-phase changes ───────────────────────────────────────────────────
  // Canned from the fake worktree: a range `from..to` is the commit `to`'s
  // own paths; the working tree (`to === null`) is every file written but not
  // yet committed — an untracked `A` row, exactly the case `git diff` misses.

  commitParent(repoId: string, sha: string): Promise<string | null> {
    for (const [key, wt] of this.store.worktrees) {
      if (!key.startsWith(`${repoId}/`)) continue;
      const i = wt.commits.findIndex((c) => c.sha === sha);
      if (i !== -1) return Promise.resolve(i === 0 ? null : (wt.commits[i - 1]?.sha ?? null));
    }
    return Promise.resolve(null);
  }

  // A commit's recorded parents, or the commit before it on its worktree's branch.
  commitParents(repoId: string, sha: string): Promise<string[] | null> {
    const recorded = this.history.get(`${repoId}:${sha}`);
    if (recorded !== undefined) return Promise.resolve([...recorded]);
    for (const [key, wt] of this.store.worktrees) {
      if (!key.startsWith(`${repoId}/`)) continue;
      const i = wt.commits.findIndex((c) => c.sha === sha);
      if (i === -1) continue;
      const before = wt.commits.at(i - 1)?.sha;
      const parents = wt.commits.at(i)?.parents;
      return Promise.resolve(parents ?? (i === 0 || before === undefined ? [] : [before]));
    }
    return Promise.resolve(null);
  }

  changedFiles(
    repoId: string,
    crId: string,
    from: string,
    to: string | null,
  ): Promise<ChangedFile[]> {
    const between = this.treesBetween(from, to);
    if (between !== null) {
      return Promise.resolve(
        between.map(({ path, before, after }) => ({
          path,
          op: opBetween(before, after),
          additions: after === null ? 0 : after.split('\n').length,
          deletions: before === null ? 0 : before.split('\n').length,
        })),
      );
    }
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (!wt) return Promise.resolve([]);
    const lineCount = (rel: string): number => {
      const content = wt.files.get(rel) ?? '';
      return content === '' ? 0 : content.split('\n').length;
    };
    if (to === null) {
      return Promise.resolve(
        [...wt.files.keys()]
          .filter((rel) => !wt.committedPaths.has(rel))
          .map((rel) => ({ path: rel, op: 'A' as const, additions: lineCount(rel), deletions: 0 })),
      );
    }
    const commit = wt.commits.find((c) => c.sha === to);
    if (!commit) return Promise.resolve([]);
    const earlier = new Set(
      wt.commits.slice(0, wt.commits.indexOf(commit)).flatMap((c) => c.paths),
    );
    return Promise.resolve(
      commit.paths.map((rel) => ({
        path: rel,
        op: earlier.has(rel) ? ('M' as const) : ('A' as const),
        additions: lineCount(rel),
        deletions: 0,
      })),
    );
  }

  fileDiff(
    repoId: string,
    crId: string,
    from: string,
    to: string | null,
    relPath: string,
  ): Promise<FileDiff> {
    if (relPath.startsWith('/') || relPath.split('/').includes('..')) {
      return Promise.reject(new Error(`fileDiff: path escapes the worktree: ${relPath}`));
    }
    const between = this.treesBetween(from, to);
    if (between !== null) {
      const changed = between.find((one) => one.path === relPath);
      return Promise.resolve({
        diff: changed === undefined ? '' : treeFileDiff(changed),
        truncated: false,
      });
    }
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    const content = wt?.files.get(relPath);
    if (content === undefined) return Promise.resolve({ diff: '', truncated: false });
    const lines = content.split('\n');
    const added = lines.map((l) => `+${l}`).join('\n');
    return Promise.resolve({
      diff: `diff --git a/${relPath} b/${relPath}\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1,${String(lines.length)} @@\n${added}\n`,
      truncated: false,
    });
  }

  // Branch reads serve from `store.branchFiles` (`${repoId}:${branch}`);
  // an unseeded branch is simply empty.
  listFilesAtBranch(
    repoId: string,
    _repoUrl: string,
    branch: string,
    pathPrefix?: string,
  ): Promise<string[]> {
    const files = this.store.branchFiles.get(`${repoId}:${branch}`);
    const prefix = pathPrefix?.replace(/\/$/, '');
    return Promise.resolve(
      files
        ? [...files.keys()]
            .filter((rel) => prefix === undefined || rel === prefix || rel.startsWith(`${prefix}/`))
            .toSorted((a, b) => a.localeCompare(b))
        : [],
    );
  }

  readFileAtBranch(
    repoId: string,
    _repoUrl: string,
    branch: string,
    relPath: string,
  ): Promise<string | null> {
    return Promise.resolve(this.store.branchFiles.get(`${repoId}:${branch}`)?.get(relPath) ?? null);
  }

  // ── Seeds (cr:test seeds) ─────────────────────────────────────────────
  // No ancestry is modelled: the merge base of anything is the target
  // branch's head when one is known, else the older sha as given.

  mergeBase(repoId: string, a: string, b: string): Promise<string | null> {
    if (a === b) return Promise.resolve(a);
    const recorded = this.recordedBase(repoId, a, b);
    if (recorded !== undefined) return Promise.resolve(recorded);
    const tree = this.store.branchFiles.get(`${repoId}:${b}`);
    if (tree !== undefined) return Promise.resolve(`base-of-${b}`);
    return Promise.resolve(this.store.shaTrees.has(b) ? b : a);
  }

  createBundle(
    repoId: string,
    bundlePath: string,
    _baseSha: string,
    tipSha: string,
    refName: string,
  ): Promise<void> {
    const tree = this.store.shaTrees.get(tipSha);
    if (tree === undefined) {
      return Promise.reject(new Error(`createBundle: unknown sha ${tipSha}`));
    }
    this.store.bundles.set(bundlePath, { repoId, tipSha, refName, tree: new Map(tree) });
    return Promise.resolve();
  }

  fetchBundle(_repoId: string, bundlePath: string, _refName: string): Promise<string> {
    const bundle = this.store.bundles.get(bundlePath);
    if (bundle === undefined) {
      return Promise.reject(new Error(`fetchBundle: no bundle at ${bundlePath}`));
    }
    this.store.shaTrees.set(bundle.tipSha, new Map(bundle.tree));
    return Promise.resolve(bundle.tipSha);
  }

  resetWorktree(
    repoId: string,
    crId: string,
    sha: string,
    options: { clean?: boolean } = {},
  ): Promise<void> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    // One of origin's commits (a restart starts the branch over on its target's head): the files
    // a spec landed with it, and the worktree has taken origin's base there.
    const fromOrigin = this.originTree(repoId, sha);
    const tree = this.store.shaTrees.get(sha) ?? fromOrigin;
    if (wt === undefined) return Promise.reject(new Error(`resetWorktree: no worktree ${crId}`));
    if (tree === undefined) return Promise.reject(new Error(`resetWorktree: unknown sha ${sha}`));
    if (fromOrigin !== undefined) wt.originBase = sha;
    // `git reset --hard` restores the TRACKED files and leaves untracked ones
    // alone — the CR's own requirements.md is untracked and must survive.
    // `clean` (`git clean -fd`) removes them.
    const untracked =
      options.clean === true ? [] : [...wt.files].filter(([rel]) => !wt.committedPaths.has(rel));
    wt.files = new Map([...tree, ...untracked]);
    wt.committedPaths = new Set(tree.keys());
    wt.committedContent = new Map(tree);
    wt.headSha = sha;
    if (wt.branch !== null) this.store.branchFiles.set(`${repoId}:${wt.branch}`, new Map(tree));
    return Promise.resolve();
  }

  // ── Redo (stage 4, 9a) ────────────────────────────────────────────────
  // No ancestry: a range is the commits after `from` up to `to` on the one
  // fake worktree that made `to`; a merge from the base is a new commit.

  // Snapshots by id: a copy of the files and the head (subscription-fallback D6).
  private readonly snapshots = new Map<string, { files: Map<string, string>; head: string }>();
  // Every restore asked for, in order.
  readonly restores: string[] = [];

  snapshotWorktree(repoId: string, crId: string): Promise<WorktreeSnapshot> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (wt === undefined) return Promise.reject(new Error(`snapshotWorktree: no worktree ${crId}`));
    const id = `snapshot-${String(this.snapshots.size + 1)}`;
    const head = wt.headSha ?? '0'.repeat(40);
    this.snapshots.set(id, { files: new Map(wt.files), head });
    return Promise.resolve({ head, tree: id, index: id });
  }

  restoreWorktree(repoId: string, crId: string, snapshot: WorktreeSnapshot): Promise<void> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    const kept = this.snapshots.get(snapshot.tree);
    if (wt === undefined || kept === undefined) {
      return Promise.reject(new Error(`restoreWorktree: nothing to restore for ${crId}`));
    }
    const head = wt.headSha ?? '0'.repeat(40);
    if (head !== kept.head) return Promise.reject(new WorktreeHeadMovedError(kept.head, head));
    wt.files = new Map(kept.files);
    this.restores.push(snapshot.tree);
    return Promise.resolve();
  }

  // ── Delivered trees (obligation-list-review-and-scoped-revision 3.5) ──
  // A tree is a copy of the worktree's files, by an id taken from its content — as git's is: the
  // same files give the same id, so a tree under review compares with a delivered one (plan-review-
  // on-the-shared-doer-reviewer-base 4.3). A path that differs only by name with the same content
  // reads as a rename.

  private readonly trees = new Map<string, Map<string, string>>();

  snapshotWorkingTree(
    worktreePath: string,
    options?: { exclude?: readonly string[] },
  ): Promise<string> {
    const wt = this.worktreeAt(worktreePath);
    const exclude = options?.exclude ?? [];
    const kept = [...wt.files]
      .filter(([rel]) => !exclude.some((path) => rel === path || rel.startsWith(`${path}/`)))
      .toSorted(([a], [b]) => a.localeCompare(b));
    const id = `tree-${shortDigest(JSON.stringify(kept), 12)}`;
    this.trees.set(id, new Map(kept));
    return Promise.resolve(id);
  }

  // Pinned trees by ref, `refs/rogo/delivered/<crId>/<recordId>` → tree id.
  readonly deliveredTreeRefs = new Map<string, string>();

  async snapshotDeliveredTree(
    worktreePath: string,
    crId: string,
    recordId: string,
    options?: { exclude?: readonly string[] },
  ): Promise<string> {
    const tree = await this.snapshotWorkingTree(worktreePath, options);
    this.deliveredTreeRefs.set(`refs/rogo/delivered/${crId}/${recordId}`, tree);
    return tree;
  }

  diffTrees(_worktreePath: string, from: string, to: string): Promise<TreeChange[]> {
    const before = this.trees.get(from);
    const after = this.trees.get(to);
    if (before === undefined || after === undefined) {
      return Promise.reject(
        new Error(`diffTrees: unknown tree ${before === undefined ? from : to}`),
      );
    }
    const added = [...after.keys()].filter((rel) => !before.has(rel));
    const deleted = [...before.keys()].filter((rel) => !after.has(rel));
    const changes: TreeChange[] = [...after]
      .filter(([rel, content]) => before.has(rel) && before.get(rel) !== content)
      .map(([rel]) => ({ path: rel, status: 'modified' }));
    const renamedFrom = new Set<string>();
    for (const rel of added) {
      const from = deleted.find(
        (old) => !renamedFrom.has(old) && before.get(old) === after.get(rel),
      );
      if (from === undefined) {
        changes.push({ path: rel, status: 'added' });
      } else {
        renamedFrom.add(from);
        changes.push({ path: rel, status: 'renamed', from });
      }
    }
    for (const rel of deleted) {
      if (!renamedFrom.has(rel)) changes.push({ path: rel, status: 'deleted' });
    }
    return Promise.resolve(changes.toSorted((a, b) => a.path.localeCompare(b.path)));
  }

  // A tree's content stands for its blob.
  readonly churnByPath = new Map<string, number>();

  async treeEvidence(
    repoId: string,
    from: string,
    to: string,
  ): Promise<{ diff: string; changes: PathBlobChange[] }> {
    const changes = await this.diffTreeBlobs(repoId, from, to);
    return {
      diff: changes
        .map(
          (change) =>
            `diff --git a/${change.path} b/${change.path}\n${change.before ?? ''}\n${change.after ?? ''}`,
        )
        .join('\n'),
      changes,
    };
  }

  pathChurn(
    _repoId: string,
    _head: string,
    paths: readonly string[],
    _since: Date,
  ): Promise<{ path: string; commits90d: number }[]> {
    return Promise.resolve(
      [...new Set(paths)].map((path) => ({ path, commits90d: this.churnByPath.get(path) ?? 0 })),
    );
  }

  diffTreeBlobs(_worktreePath: string, from: string, to: string): Promise<PathBlobChange[]> {
    const changes = this.treesBetween(from, to);
    if (changes !== null) return Promise.resolve(changes);
    const unknown = this.trees.has(from) ? to : from;
    return Promise.reject(new Error(`diffTreeBlobs: unknown tree ${unknown}`));
  }

  private treesBetween(from: string, to: string | null): PathBlobChange[] | null {
    const before = this.trees.get(from);
    const after = to === null ? undefined : this.trees.get(to);
    if (before === undefined || after === undefined) return null;
    return [...new Set([...before.keys(), ...after.keys()])]
      .filter((rel) => before.get(rel) !== after.get(rel))
      .toSorted((a, b) => a.localeCompare(b))
      .map((rel) => ({
        path: rel,
        before: before.get(rel) ?? null,
        after: after.get(rel) ?? null,
      }));
  }

  // The worktree branch's merges from origin, newest first, by tree id: a test sets them.
  readonly originMergeList: BranchMerge[] = [];

  originMerges(_worktreePath: string, limit: number): Promise<BranchMerge[]> {
    return Promise.resolve(this.originMergeList.slice(0, limit));
  }

  // ── Look-only copies (codex-look-only-steps.md) ──────────────────────
  // A copy is the worktree's files at open, under its own path. `writeFile`
  // at that path writes into it; `moveInLookOnlyCopy` stands for a commit or
  // a stage there.

  readonly lookOnlyCopies = new Map<
    string,
    { files: Map<string, string>; start: Map<string, string>; head: boolean; index: boolean }
  >();
  // Every copy removed, by path, in order.
  readonly lookOnlyCopiesRemoved: string[] = [];

  openLookOnlyCopy(repoId: string, crId: string, copyId: string): Promise<LookOnlyCopy> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (wt === undefined) return Promise.reject(new Error(`openLookOnlyCopy: no worktree ${crId}`));
    const copyPath = `${fakeWorktreePath(repoId, crId)}.look-only/${copyId}`;
    const head = wt.headSha ?? '0'.repeat(40);
    this.lookOnlyCopies.set(copyPath, {
      files: new Map(wt.files),
      start: new Map(wt.files),
      head: false,
      index: false,
    });
    return Promise.resolve({
      path: copyPath,
      start: { head, tree: copyPath, index: copyPath },
      refs: head,
    });
  }

  // A commit (`head`) or a stage (`index`) in a copy.
  moveInLookOnlyCopy(copyPath: string, what: 'head' | 'index'): void {
    const copy = this.lookOnlyCopies.get(copyPath);
    if (copy === undefined) throw new Error(`moveInLookOnlyCopy: no copy ${copyPath}`);
    if (what === 'head') copy.head = true;
    else copy.index = true;
  }

  readonly baseCheckouts = new Map<string, string>();

  openBaseCheckout(repoId: string, crId: string, sha: string): Promise<BaseCheckout> {
    const path = `${fakeWorktreePath(repoId, crId)}.base`;
    this.baseCheckouts.delete(path);
    if (!this.store.shaTrees.has(sha))
      return Promise.reject(new Error(`openBaseCheckout: no commit ${sha}`));
    this.baseCheckouts.set(path, sha);
    return Promise.resolve({ path, sha });
  }

  removeBaseCheckout(repoId: string, crId: string): Promise<void> {
    this.baseCheckouts.delete(`${fakeWorktreePath(repoId, crId)}.base`);
    return Promise.resolve();
  }

  lookOnlyCopyChanges(copy: LookOnlyCopy): Promise<LookOnlyChanges> {
    const kept = this.lookOnlyCopies.get(copy.path);
    if (kept === undefined) {
      return Promise.reject(new Error(`lookOnlyCopyChanges: no copy ${copy.path}`));
    }
    const paths = [...new Set([...kept.start.keys(), ...kept.files.keys()])]
      .filter((rel) => kept.start.get(rel) !== kept.files.get(rel))
      .toSorted((a, b) => a.localeCompare(b));
    return Promise.resolve({ paths, indexMoved: kept.index, headMoved: kept.head });
  }

  // Every merge written into a copy, in order (`check_resolution`).
  readonly copyMerges: { path: string; ours: string; theirs: string; paths: ResolvedPath[] }[] = [];

  mergeInLookOnlyCopy(
    copy: LookOnlyCopy,
    ours: string,
    theirs: string,
    paths: readonly ResolvedPath[],
  ): Promise<WorktreeMerge> {
    const kept = this.lookOnlyCopies.get(copy.path);
    if (kept === undefined)
      return Promise.reject(new Error(`mergeInLookOnlyCopy: no copy ${copy.path}`));
    const settled = new Set(paths.map((p) => p.path));
    const unsettled = this.conflictedPaths().filter((p) => !settled.has(p));
    if (unsettled.length > 0) return Promise.resolve({ merged: false, conflicts: unsettled });
    for (const entry of paths) {
      const content = this.resolvedContent(entry);
      if (content === null) kept.files.delete(entry.path);
      else kept.files.set(entry.path, content);
    }
    this.copyMerges.push({ path: copy.path, ours, theirs, paths: [...paths] });
    return Promise.resolve({ merged: true, sha: ours });
  }

  removeLookOnlyCopy(copy: LookOnlyCopy): Promise<void> {
    this.lookOnlyCopies.delete(copy.path);
    this.lookOnlyCopiesRemoved.push(copy.path);
    return Promise.resolve();
  }

  worktreeHead(repoId: string, crId: string): Promise<string | null> {
    return Promise.resolve(this.store.worktrees.get(worktreeKey(repoId, crId))?.headSha ?? null);
  }

  logRange(repoId: string, from: string, to: string, limit: number): Promise<CommitRange> {
    // Origin's commits a CR commit lacks: those after the tip its worktree
    // last took from origin, up to `to`.
    const onOrigin = this.originHolding(repoId, to);
    if (onOrigin !== null) {
      const taken = this.worktreeHolding(repoId, from)?.originBase ?? null;
      const takenAt = onOrigin.branch.history.findIndex((c) => c.sha === taken);
      const range = onOrigin.branch.history.slice(takenAt + 1, onOrigin.index + 1).toReversed();
      return Promise.resolve({ count: range.length, commits: range.slice(0, Math.max(0, limit)) });
    }
    for (const [key, wt] of this.store.worktrees) {
      if (!key.startsWith(`${repoId}/`)) continue;
      const end = wt.commits.findIndex((c) => c.sha === to);
      if (end === -1) continue;
      const start = wt.commits.findIndex((c) => c.sha === from);
      const range = wt.commits.slice(start + 1, end + 1).toReversed();
      return Promise.resolve({
        count: range.length,
        commits: range.slice(0, limit).map((c) => ({ sha: c.sha, subject: c.message })),
      });
    }
    return Promise.resolve({ count: 0, commits: [] });
  }

  // Every path the scripted conflicts leave unmerged: a rename's on each side too.
  private conflictedPaths(): string[] {
    return [
      ...new Set(
        this.conflicted.flatMap((f) =>
          [f.path, f.oursPath, f.theirsPath].filter((p): p is string => p !== null),
        ),
      ),
    ];
  }

  mergeCheck(_repoId: string, _ours: string, _theirs: string): Promise<MergeCheck> {
    return Promise.resolve(
      this.conflicted.length === 0
        ? { clean: true }
        : { clean: false, conflicts: this.conflicted.map((f) => f.path) },
    );
  }

  // The scripted files, their markers labelled with the two commits as passed, as git labels
  // them.
  mergeConflicts(_repoId: string, ours: string, theirs: string): Promise<MergeConflicts> {
    if (this.conflicted.length === 0) return Promise.resolve({ clean: true });
    const labelled = (marked: string | null): string | null =>
      marked
        ?.replaceAll(/^<{7} .*$/gm, `<<<<<<< ${ours}`)
        .replaceAll(/^>{7} .*$/gm, `>>>>>>> ${theirs}`) ?? null;
    return Promise.resolve({
      clean: false,
      files: this.conflicted.map((f) => ({ ...f, marked: labelled(f.marked) })),
    });
  }

  commitMergeResolution(
    repoId: string,
    crId: string,
    theirs: string,
    paths: readonly ResolvedPath[],
    message: string,
  ): Promise<WorktreeMerge> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (wt === undefined) {
      return Promise.reject(new Error(`commitMergeResolution: no worktree ${crId}`));
    }
    const settled = new Set(paths.map((p) => p.path));
    const unsettled = this.conflictedPaths().filter((p) => !settled.has(p));
    if (unsettled.length > 0) return Promise.resolve({ merged: false, conflicts: unsettled });
    for (const entry of paths) {
      const content = this.resolvedContent(entry);
      if (content === null) {
        wt.files.delete(entry.path);
        wt.committedPaths.delete(entry.path);
        wt.committedContent.delete(entry.path);
        continue;
      }
      wt.files.set(entry.path, content);
      wt.committedPaths.add(entry.path);
      wt.committedContent.set(entry.path, content);
    }
    const parent = wt.headSha;
    wt.headSha = fakeSha();
    wt.commits.push({
      sha: wt.headSha,
      message,
      author: { name: 'Rogo Bot', email: 'rogo-bot@example.com' },
      paths: paths.map((p) => p.path),
      parents: [...(parent === null ? [] : [parent]), theirs],
    });
    if (this.originHolding(repoId, theirs) !== null) wt.originBase = theirs;
    this.store.shaTrees.set(wt.headSha, new Map(wt.committedContent));
    this.resolutions.push({ crId, theirs, paths: [...paths], sha: wt.headSha });
    return Promise.resolve({ merged: true, sha: wt.headSha });
  }

  // What a resolved path holds: the content written, or the side taken from
  // the scripted conflict; null: it is removed.
  private resolvedContent(entry: ResolvedPath): string | null {
    if ('content' in entry) return entry.content;
    if ('remove' in entry) return null;
    const file = this.conflicted.find(
      (f) => f.path === entry.path || f.oursPath === entry.path || f.theirsPath === entry.path,
    );
    return (entry.take === 'ours' ? file?.ours : file?.theirs) ?? null;
  }

  mergeIntoWorktree(
    repoId: string,
    crId: string,
    ref: string,
    message: string,
  ): Promise<WorktreeMerge> {
    const wt = this.store.worktrees.get(worktreeKey(repoId, crId));
    if (wt === undefined) {
      return Promise.reject(new Error(`mergeIntoWorktree: no worktree ${crId}`));
    }
    if (this.conflicted.length > 0) {
      return Promise.resolve({ merged: false, conflicts: this.conflicted.map((f) => f.path) });
    }
    const parent = wt.headSha;
    wt.headSha = fakeSha();
    const tip = ref.startsWith('origin/')
      ? this.origin.get(`${repoId}:${ref.slice('origin/'.length)}`)?.history.at(-1)?.sha
      : undefined;
    wt.commits.push({
      sha: wt.headSha,
      message,
      author: { name: 'Rogo Bot', email: 'rogo-bot@example.com' },
      paths: [],
      ...(tip !== undefined && { parents: [...(parent === null ? [] : [parent]), tip] }),
    });
    if (tip !== undefined) wt.originBase = tip;
    this.store.shaTrees.set(wt.headSha, new Map(wt.committedContent));
    return Promise.resolve({ merged: true, sha: wt.headSha });
  }

  // No ancestry in the fake: the worktree takes `ref`'s tree as `git reset --hard` would, its
  // untracked files kept, and no commit is made.
  readonly fastForwards: string[] = [];
  async fastForwardWorktree(repoId: string, crId: string, ref: string): Promise<string> {
    const sha = ref.startsWith('origin/')
      ? this.origin.get(`${repoId}:${ref.slice('origin/'.length)}`)?.history.at(-1)?.sha
      : ref;
    if (sha === undefined) throw new Error(`fastForwardWorktree: unknown ref ${ref}`);
    await this.resetWorktree(repoId, crId, sha);
    this.fastForwards.push(sha);
    return sha;
  }

  keepRef(_repoId: string, ref: string, sha: string): Promise<string> {
    const existing = this.refs.get(ref);
    if (existing !== undefined) return Promise.resolve(existing);
    this.refs.set(ref, sha);
    return Promise.resolve(sha);
  }

  moveInWorktree(repoId: string, crId: string, fromRel: string, toRel: string): Promise<void> {
    // The store's entry, or an ad-hoc tree a fixture made at the fake layout's
    // path for this repo and CR (`worktreeAt`).
    const wt =
      this.store.worktrees.get(worktreeKey(repoId, crId)) ??
      this.store.worktreesByPath.get(`/fake/repos/${repoId}/worktrees/cr-${crId}`);
    if (wt === undefined) return Promise.reject(new Error(`moveInWorktree: no worktree ${crId}`));
    const from = fromRel.replace(/\/$/, '');
    const to = toRel.replace(/\/$/, '');
    const moved = [...wt.files.keys()].filter((rel) => rel === from || rel.startsWith(`${from}/`));
    if (moved.length === 0) {
      return Promise.reject(new Error(`moveInWorktree: nothing at ${fromRel}`));
    }
    // The real adapter moves entry by entry into an existing destination and
    // never overwrites what is already there (the untracked requirements.md).
    const destination = new Set(
      [...wt.files.keys()].filter((rel) => rel === to || rel.startsWith(`${to}/`)),
    );
    for (const rel of moved) {
      const next = `${to}${rel.slice(from.length)}`;
      const content = wt.files.get(rel) ?? '';
      wt.files.delete(rel);
      // A `git mv` stages the move: the new path is uncommitted, the old one
      // is gone from the index.
      wt.committedPaths.delete(rel);
      wt.committedContent.delete(rel);
      if (destination.has(next)) continue;
      wt.files.set(next, content);
    }
    return Promise.resolve();
  }

  listFilesAtSha(_repoId: string, sha: string, pathPrefix: string): Promise<string[]> {
    const tree = this.store.shaTrees.get(sha);
    const prefix = pathPrefix.replace(/\/$/, '');
    return Promise.resolve(
      tree
        ? [...tree.keys()]
            .filter((rel) => prefix === '' || rel === prefix || rel.startsWith(`${prefix}/`))
            .toSorted((a, b) => a.localeCompare(b))
        : [],
    );
  }

  readFilesAtSha(repoId: string, sha: string, paths: readonly string[]) {
    return Promise.all(
      paths.map(async (path) => ({ path, content: await this.readFileAtSha(repoId, sha, path) })),
    );
  }

  readFileAtSha(_repoId: string, sha: string, relPath: string): Promise<string | null> {
    return Promise.resolve(this.store.shaTrees.get(sha)?.get(relPath) ?? null);
  }

  searchAtSha(_repoId: string, sha: string, text: string, limit: number): Promise<CodeMatch[]> {
    const needle = text.toLowerCase();
    const files = [...(this.store.shaTrees.get(sha) ?? new Map<string, string>())]
      .filter(([, content]) => !content.includes('\0'))
      .toSorted(([a], [b]) => a.localeCompare(b));
    const matches = files.flatMap(([path, content]) =>
      content
        .split('\n')
        .flatMap((line, index) =>
          line.toLowerCase().includes(needle) ? [{ path, line: index + 1, text: line }] : [],
        ),
    );
    return Promise.resolve(matches.slice(0, limit));
  }
}

// Test-time helper so specs can assert files without reaching into the store.
export function getFakeWorktreeFile(
  store: InMemoryStore,
  repoId: string,
  crId: string,
  relPath: string,
): string | undefined {
  return store.worktrees.get(worktreeKey(repoId, crId))?.files.get(relPath);
}
