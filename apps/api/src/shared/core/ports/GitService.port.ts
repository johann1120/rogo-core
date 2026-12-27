// Filesystem + git operations behind a port. Phase 3 ships only the
// read + worktree subset — commit / push / merge / PR land in Phase 8.

import type {
  LookOnlyChanges,
  LookOnlyCopy,
} from '../../../models/core/domain/subscriptions/look-only-copy.js';
import type { DevWorktreeRefresh, WorktreeInfo } from '../domain/types.js';

export interface CommitAuthor {
  name: string;
  email: string;
}

export interface CommitOptions {
  expectedBranch?: string;
  paths?: string[];
  author?: CommitAuthor;
  // The repository the worktree is of: its `settings.git` identity commits (Rogo Bot without one).
  repoId?: string;
}

// One row of `git diff --numstat` + `--name-status -M` (activity-cards-rework
// Phase 3). `op` is git's own letter; a rename carries its NEW path, and its
// former one in `from` (_plans/dispatcher-keeps-work-moving.md, 6.2: the overlap
// hold counts both). A row captured before `from` was kept has a rename and no
// `from`: its former path is unknown.
export interface ChangedFile {
  readonly path: string;
  readonly op: 'A' | 'M' | 'D' | 'R';
  readonly additions: number;
  readonly deletions: number;
  readonly from?: string;
}

export interface BaseCheckout {
  readonly path: string;
  readonly sha: string;
}

export interface GitEvidenceOptions {
  readonly signal?: AbortSignal;
}

export interface GitFileContent {
  readonly path: string;
  readonly content: string | null;
}

// One path that differs between two trees (`diffTrees`,
// obligation-list-review-and-scoped-revision 3.5). A rename carries its new
// path in `path` and its old one in `from`; every other status has no `from`.
export interface TreeChange {
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed';
  readonly from?: string;
}

// One path that differs between two trees, with its blob on each side (`diffTreeBlobs`); null:
// the path is absent on that side. No rename pairing: a rename is its old path's deletion and its
// new path's addition.
export interface PathBlobChange {
  readonly path: string;
  readonly before: string | null;
  readonly after: string | null;
}

// A merge commit on a worktree's branch line (`originMerges`) and its first parent — the branch
// as it stood before the merge.
export interface BranchMerge {
  readonly sha: string;
  readonly firstParent: string;
}

export interface PathCommit {
  readonly sha: string;
  // Unix seconds (`%ct`).
  readonly at: number;
}

export interface FileDiff {
  readonly diff: string;
  // Cut at `FILE_DIFF_LINE_CAP` lines — the dialog says so on its last line.
  readonly truncated: boolean;
}

export const FILE_DIFF_LINE_CAP = 20_000;

export interface GitPushRetryPolicy {
  maxRetries: number;
  initialDelayMs: number;
  backoffCoefficient: number;
  maxDelayMs: number;
}

export interface PushOptions {
  // The sha origin's branch must still be at for a forced push to go through.
  forceWithLease?: string;
  // Push this commit as the branch instead of the branch's own head: a redo pushes its reset
  // point before it moves the worktree, so a refused push leaves everything where it was.
  sha?: string;
  // Resolved from the owning CR's frozen settings. Omitted only outside a CR.
  retry?: GitPushRetryPolicy;
}

// A branch's push lease (_plans/conversation-windows-and-detail-level.md 6.2): a restart starts
// the branch over on its target branch's head and does not push it — pushed now, the open pull
// request would get a head already in its base, which GitHub can mark merged. It keeps the head
// origin still has here instead (`keepRef`: written once, so an earlier lease nobody has taken
// stays). The branch's next push without a lease of its own — the run's first commit, whichever
// step makes it — is forced over that head (`pushBranch`); a push that lands clears it.
export function pushLeaseRef(branch: string): string {
  return `refs/rogo/push-lease/${branch}`;
}

// A branch whose step's commit is made but did not reach origin
// (_plans/push-failure-and-redo-recovery.md, Phase 3): a push that dropped its connection after
// its retries keeps the step done and leaves this mark (`keepRef`, the head that was not pushed).
// The next step pushes the branch before it starts; any push of the branch that lands drops it
// (`pushBranch`).
export function pushPendingRef(branch: string): string {
  return `refs/rogo/push-pending/${branch}`;
}

// A forced push origin refused because its branch moved away from the lease.
export class LeaseRefusedError extends Error {
  constructor(
    readonly branch: string,
    readonly expected: string,
  ) {
    super(
      `origin's ${branch} is no longer at ${expected.slice(0, 12)}: it moved, the push was refused`,
    );
    this.name = 'LeaseRefusedError';
  }
}

export interface CommitRange {
  readonly count: number;
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
}

export type MergeCheck = { clean: true } | { clean: false; conflicts: string[] };

export type WorktreeMerge =
  // `setAside` (a merge resolution only): uncommitted changes to files the merge wrote, which its
  // version replaced.
  | { merged: true; sha: string; setAside?: readonly string[] }
  | { merged: false; conflicts: string[] };

// What a merge of `theirs` into `ours` leaves conflicted in one file (`mergeConflicts`), in git's
// own words — ours and theirs as the caller passed them.
//   content        both changed its text; `marked` holds the merge's text with diff3 markers.
//                  Both adding it (no base) is one too, its base side null.
//   binary         both changed it and git cannot merge it line by line; no side is read.
//   added_both     both added it, and it is binary; no side is read.
//   deleted_ours   ours deleted it, theirs changed it.
//   deleted_theirs theirs deleted it, ours changed it.
//   rename         a rename on one side collides with the other side's rename or deletion.
//   other          anything else git leaves for a person (a file against a directory, modes).
export type MergeConflictKind =
  | 'content'
  | 'binary'
  | 'added_both'
  | 'deleted_ours'
  | 'deleted_theirs'
  | 'rename'
  | 'other';

export interface MergeConflictFile {
  // The file; a rename's original path.
  readonly path: string;
  readonly kind: MergeConflictKind;
  // A rename's path on each side, when it is not `path`; null when that side has none.
  readonly oursPath: string | null;
  readonly theirsPath: string | null;
  // Each side's whole content — base (stage 1), ours (2), theirs (3) — null when the side has
  // no such file, and never read for a binary one.
  readonly base: string | null;
  readonly ours: string | null;
  readonly theirs: string | null;
  // The merge's text with diff3 markers, labelled `<<<<<<< <ours>` / `>>>>>>> <theirs>` with the
  // two commits exactly as passed; `content` only.
  readonly marked: string | null;
}

export type MergeConflicts = { clean: true } | { clean: false; files: MergeConflictFile[] };

// How a merge resolution leaves one path (`commitMergeResolution`): the content written, one
// side's version whole (or the path removed when that side has none), or the path removed.
export type ResolvedPath =
  | { readonly path: string; readonly content: string }
  | { readonly path: string; readonly take: 'ours' | 'theirs' }
  | { readonly path: string; readonly remove: true };

import type { WorktreeLocalWork } from '../domain/worktree-local-work.js';

export type { WorktreeLocalWork } from '../domain/worktree-local-work.js';
export { holdsNoLocalWork } from '../domain/worktree-local-work.js';

export interface WorktreeSnapshot {
  readonly head: string;
  readonly tree: string;
  readonly index: string;
}

// A run committed from its shell between the snapshot and the restore: the
// files cannot go back without moving the branch, which a restore never does.
export class WorktreeHeadMovedError extends Error {
  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super(
      `The worktree's HEAD moved from ${from.slice(0, 12)} to ${to.slice(0, 12)} during the run ` +
        '(a commit from its shell), so it was not put back. Look at that commit, then Resume.',
    );
    this.name = 'WorktreeHeadMovedError';
  }
}

export interface CodeMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface IGitService {
  // Idempotent. Clones if missing; fetches if the bare repo already exists.
  ensureBareClone(repoId: string, repoUrl: string): Promise<void>;

  // Creates `branch` from `origin/{baseBranch}` and checks it out into a
  // worktree. The caller mints the branch name (`crBranch` in
  // core/deliverables/layout.ts) and records it on the CR row; the adapter
  // never composes one, so every later call is handed the recorded name.
  // The worktree DIRECTORY is keyed by `crId` — server-issued uuids are the
  // only thing that goes into a filesystem path.
  createWorktree(
    repoId: string,
    crId: string,
    branch: string,
    baseBranch: string,
  ): Promise<WorktreeInfo>;

  // Idempotent. Removes the worktree directory + deletes `branch`. A CR that
  // never got a branch (creation failed before the worktree) passes null and
  // only the directory goes. The CR's delivered-tree refs
  // (`snapshotDeliveredTree`) go with it.
  removeWorktree(repoId: string, crId: string, branch: string | null): Promise<void>;

  worktreeExists(repoId: string, crId: string): Promise<boolean>;

  // ── Dev worktrees (VS Code remote sessions) ────────────────────────────
  // A developer's own checkout of a CR, opened over Remote-SSH. Separate from
  // Rogo's worktree on purpose: syncFromOrigin fast-forwards Rogo's and CR
  // completion removes it with --force, either of which would move HEAD or
  // delete uncommitted work under an open editor.
  //
  // It sits on the dev's OWN branch (`dev/<user>/cr-<id>`) at the CR branch
  // tip, because git will not check one branch out in two worktrees and
  // forcing it back reintroduces exactly that hazard. Delivery is unchanged:
  // the dev pushes `HEAD:<crBranch>` and Rogo reads the CR branch.
  // `crBranch` is the CR's recorded branch name in every method below.
  // See _plans/vscode-remote-sessions.md Phase 2.

  // Idempotent — a second call for the same dev returns the same directory.
  // Deliberately does NOT move an existing worktree's HEAD; use
  // `refreshDevWorktree` for that.
  createDevWorktree(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<WorktreeInfo>;

  // Fast-forward the dev's branch to the CR branch tip so a reused worktree
  // carries this cycle's brief and the reviewer's findings. Never destructive:
  // a dirty or diverged tree is reported back untouched for the caller to
  // tell the developer about. See `DevWorktreeRefresh`.
  refreshDevWorktree(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<DevWorktreeRefresh>;

  // Idempotent. Removes the dev's worktree + their branch. Check
  // `devWorktreeUnpushed` first: this destroys uncommitted and unpushed work.
  removeDevWorktree(repoId: string, crId: string, devUser: string): Promise<void>;

  // Unix account names with a live dev worktree on this CR.
  listDevWorktrees(repoId: string, crId: string): Promise<string[]>;

  // Commits on the dev's branch not yet on the CR branch at origin. null when
  // there is no such worktree. Non-zero means reaping it would lose work.
  devWorktreeUnpushed(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<number | null>;

  // Canonical path of a developer's worktree for a CR (whether it exists or not).
  resolveDevWorktreePath(repoId: string, crId: string, devUser: string): Promise<string>;

  // ── Ownership and local work (box-disk-maintenance 5.6, 5.7) ─────────
  // Both take a worktree PATH, so they serve Rogo's CR worktree and a dev's
  // alike.

  // The lock reason git holds for the worktree at `worktreePath`
  // (`git worktree list --porcelain`'s `locked <reason>`): '' for a lock with
  // no reason, null when it is not locked or not a registered worktree.
  // Rogo's own trees are locked at creation with `worktreeOwnerReason(stack,
  // crId)` (change-requests/core/domain/worktree-layout.ts). Throws when git
  // cannot be asked.
  worktreeLockOwner(worktreePath: string): Promise<string | null>;

  // What the worktree holds that exists nowhere else: staged, unstaged and
  // untracked files (`git status`, ignored files and Rogo's provisioned
  // tooling excluded), and commits on HEAD that no `origin/*` ref holds — as
  // of the clone's last fetch, so a stale mirror over-counts, which is the
  // side that keeps the tree. Never throws: a tree git cannot read is
  // `unreadable`, and a caller about to remove a tree keeps it then.
  worktreeLocalWork(worktreePath: string): Promise<WorktreeLocalWork>;

  // `relPath` is interpreted relative to the worktree root.
  writeFile(worktreePath: string, relPath: string, content: string): Promise<void>;

  // Canonical worktree path for a repo+CR. Async because the adapter resolves
  // the repo's stored clone root (clonePath) to compose it. The adapter owns
  // DATA_DIR + the path formula, so consumers ask it rather than recomputing.
  resolveWorktreePath(repoId: string, crId: string): Promise<string>;

  // ── Write side (Phase 8) ───────────────────────────────────────────────

  // Stage + commit in the worktree. committed=false when there is nothing to
  // commit (a phase that produced no diff is not an error). Rogo's CR folder
  // (`_rogo/change-requests/`) is never part of a commit, whatever `paths`
  // says: it is Rogo's bookkeeping, kept in its store (cr-lands-as-one-commit
  // 1.3); a path under it is dropped from the scope.
  //
  // Options (git-derived done-ness, _plans/git-derived-doneness.md Phase 2):
  //   `paths`  — stage ONLY these repo-relative paths, never
  //              `add -A`: two steps sharing one worktree must not sweep each
  //              other's half-written files. Omitted = whole tree (phase
  //              committer).
  //   `author` — commit author; defaults to Rogo Bot. UI actions commit as
  //              the acting user.
  //   `expectedBranch` — drift guard: an agent session can move HEAD off the
  //              feature branch, after which every commit lands on a side
  //              branch and the CR ships an empty PR that still "succeeds".
  //              The real adapter verifies HEAD and throws loudly; fakes
  //              don't model drift and ignore it.
  // Commits on one worktree are serialized by the adapter (per-worktree lock).
  commitAll(
    worktreePath: string,
    message: string,
    options?: CommitOptions,
  ): Promise<{ committed: boolean; sha: string | null }>;

  // Tip sha of `branch` in the bare clone; null when the branch does not exist.
  headSha(repoId: string, branch: string): Promise<string | null>;

  // Tip sha of `branch` on the remote itself (`git ls-remote` through the authenticated URL, a
  // dropped connection retried as a push's is); null when the branch is not on the remote
  // (_plans/cr-assist-tool-limits.md, 5.1). Reads only: nothing is fetched into the clone.
  remoteHead(repoId: string, repoUrl: string, branch: string): Promise<string | null>;

  // Author + message of one commit; null when the sha is unknown. The
  // reconciler reads who delivered a step from here (the author IS the actor).
  commitInfo(
    repoId: string,
    sha: string,
  ): Promise<{ author: CommitAuthor; message: string } | null>;

  // ── Committed reads (git-derived done-ness) ───────────────────────────
  // What is IN GIT at the CR worktree's HEAD — never the working tree, so a
  // half-written file is invisible until its commit lands.

  // One file's content at HEAD; null when absent.
  readCommittedFile(worktreePath: string, relPath: string): Promise<string | null>;
  // Every committed path under `pathPrefix` at HEAD, repo-root-relative.
  listCommittedFiles(worktreePath: string, pathPrefix: string): Promise<string[]>;
  // Regular working-tree files under a contained folder, including uncommitted documents.
  listWorktreeFiles(worktreePath: string, pathPrefix: string): Promise<string[]>;
  // The last commit that touched each path under `pathPrefix`, from HEAD's
  // history: its sha and its commit time. One `git log` for the whole prefix —
  // the gate history dates a CR's step folders with it
  // (_plans/gate-cycle-history.md). A path never committed is absent.
  lastCommits(worktreePath: string, pathPrefix: string): Promise<Map<string, PathCommit>>;
  // Fast-forward the CR worktree from origin's copy of the CR branch (a local
  // Claude Code session pushed a result). No-op when origin has no such branch
  // or nothing new; throws on divergence — that is a real conflict to surface,
  // never silently resolved. `updated` says whether HEAD moved. A branch with a
  // push lease (`pushLeaseRef`) is not synced: origin still has the head its
  // restart left behind, which the worktree deliberately dropped.
  syncFromOrigin(
    repoId: string,
    repoUrl: string,
    crId: string,
    crBranch: string,
  ): Promise<{ updated: boolean; sha: string | null }>;

  // Push a branch from the bare clone to origin. Refreshes the authed remote
  // URL for hosted GitHub repos; a no-op-safe passthrough for local fixtures.
  // `forceWithLease` (a redo's reset, stage 4 9a): force the push, but only
  // while origin's branch is still at that sha; anything else throws
  // `LeaseRefusedError`. Origin already at the local tip is a no-op. Without
  // `forceWithLease`, the branch's push lease (`pushLeaseRef`), when one is
  // kept, is the lease; a push that lands clears it.
  pushBranch(repoId: string, repoUrl: string, branch: string, options?: PushOptions): Promise<void>;

  // Land sourceBranch on targetBranch as ONE commit (_plans/cr-lands-as-one-commit.md 2.1): in a
  // throwaway worktree of the bare clone, the target brought up to origin's tip (`--ff-only`), then
  // `merge --squash` and one commit with `message` — Rogo's committer, no hooks. The bare's
  // `targetBranch` moves to it; nothing is pushed. A conflict throws, the target left where origin
  // has it. A source that changes nothing on the target makes no commit: the target's head is
  // returned. The CR folder (`_rogo/change-requests/`) lands as the target has it: a branch that
  // still carries step records brings none of them (cr-lands-as-one-commit 2.4). Serialized per
  // repoId (the shared bare clone can't host two target-branch worktrees at once — P8-D11).
  squashMerge(
    repoId: string,
    sourceBranch: string,
    targetBranch: string,
    message: string,
  ): Promise<{ sha: string }>;

  // Delete `branch` on origin (`git push <remote> --delete`), through the authenticated remote a
  // push uses — a landed change request's branch (2.6). A branch origin no longer has is not an
  // error. Nothing local is touched; the bare's `origin/<branch>` mirror goes with its next fetch
  // (`--prune`).
  deleteRemoteBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    options?: Pick<PushOptions, 'retry'>,
  ): Promise<void>;

  // `git rev-list --count base..head` in the bare clone — commits on head not
  // yet on base. Lets the integrator short-circuit a zero-commit CR (P8-D12).
  commitsAhead(repoId: string, baseBranch: string, headBranch: string): Promise<number>;

  // Unified diff of the CR's own change: the worktree (committed feature work
  // and any uncommitted edits) against the merge base of `origin/{baseBranch}`
  // and the branch's HEAD — three-dot semantics, so what the base gained after
  // the CR's last merge from it is not the CR's. Empty string when the tree
  // matches that merge base. Read-only; the phase committer's (and a CR-scope
  // fix's) scope verdict, consistency oracle and functional area check read it.
  diff(repoId: string, crId: string, baseBranch: string): Promise<string>;

  // ── Per-phase changes (activity-cards-rework Phase 3) ─────────────────
  // All three read the CR WORKTREE, so they are only ever called while it
  // exists: at commit time (the phase committer captures the range into the
  // store) and for the phase that is running (`to === null`).

  // The first parent of `sha`; null for a root commit or an unknown sha.
  commitParent(repoId: string, sha: string): Promise<string | null>;
  // Every parent of `sha`, first parent first — two for a merge, none for a root commit; null
  // for a sha the clone does not have. Reads the shared object store: a commit made in a CR
  // worktree is found too (a merge resolution, merge-conflict-with-main 4.2).
  commitParents(repoId: string, sha: string): Promise<string[] | null>;

  // The files changed between `from` and `to`; `crId === null` compares two commits in the bare
  // clone, with no worktree. `to === null` means the
  // working tree — unioned with `git ls-files --others --exclude-standard`
  // as `A` rows, because `git diff` never shows an unstaged new file.
  changedFiles(
    repoId: string,
    crId: string | null,
    from: string,
    to: string | null,
  ): Promise<ChangedFile[]>;

  // One file's unified diff over the same range (`git diff <from> [<to>] --
  // <path>`); an untracked file diffs against nothing. Cut at
  // `FILE_DIFF_LINE_CAP` lines with `truncated: true`.
  fileDiff(
    repoId: string,
    crId: string | null,
    from: string,
    to: string | null,
    relPath: string,
  ): Promise<FileDiff>;

  // Read a file from the CR worktree by worktree-relative path. null when the
  // file is absent. Rejects path traversal (must resolve inside the worktree).
  // Powers the Output tab's rendered document content.
  readFile(repoId: string, crId: string, relPath: string): Promise<string | null>;

  // ── Branch reads (functionality-map plan) ──────────────────────────────
  // Read the repo WITHOUT a worktree — straight from the bare clone's tip of
  // `branch` (ensures the bare clone first). Powers the intake surface's
  // area picker, which runs before any CR (and thus any worktree) exists.

  // Every file path at the tip of `branch`, repo-root-relative; `pathPrefix`
  // narrows to one subtree. Both branch reads serve origin's branch as the
  // bare clone last mirrored it — no network unless the clone does not have
  // the branch yet. Run ensureBareClone first to read origin's latest.
  listFilesAtBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    pathPrefix?: string,
  ): Promise<string[]>;
  // One file's content at the tip of `branch`; null when absent.
  readFileAtBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    relPath: string,
  ): Promise<string | null>;

  // ── Seeds (cr:test seeds, _plans/cr-test-seeds.md) ────────────────────
  // A seed is a git bundle of a CR branch up to a delivered commit; an
  // instantiated CR's branch is moved onto that commit. All in the bare clone.

  // `git merge-base a b`; null when unrelated or unknown.
  mergeBase(repoId: string, a: string, b: string): Promise<string | null>;
  // Bundle `baseSha..tipSha` into `bundlePath`, with the tip under `refName`
  // (`refs/seeds/<name>`) so a fetch has a ref to take.
  createBundle(
    repoId: string,
    bundlePath: string,
    baseSha: string,
    tipSha: string,
    refName: string,
  ): Promise<void>;
  // Fetch a bundle's `refName` into the bare clone; returns its sha.
  fetchBundle(repoId: string, bundlePath: string, refName: string): Promise<string>;
  // `git reset --hard sha` in the CR worktree — moves the CR branch with it.
  // `clean` (a redo's reset, stage 4 9a) also runs `git clean -fd`, so an old
  // phase's untracked files do not reach the next whole-tree commit.
  resetWorktree(
    repoId: string,
    crId: string,
    sha: string,
    options?: { clean?: boolean },
  ): Promise<void>;

  // ── Redo (_plans/initiatives-and-epics/detailed-design-stage4.md, 9a) ──

  // `git rev-parse HEAD` in the CR worktree; null when it has none (no
  // worktree yet, or already removed).
  worktreeHead(repoId: string, crId: string): Promise<string | null>;
  // The CR worktree's content now (subscription-fallback D6, Q10): HEAD, the
  // working tree — untracked files included, ignored ones not — as a tree
  // object, and the index as a tree. Touches nothing: not the branch, not the
  // index, not a file.
  snapshotWorktree(repoId: string, crId: string): Promise<WorktreeSnapshot>;
  // Puts the working tree and the index back as `snapshot` found them: what
  // changed or was deleted since comes back from its tree, what was created
  // since goes, the index is read back. Never moves the branch: throws
  // `WorktreeHeadMovedError` when HEAD moved since, restoring nothing.
  restoreWorktree(repoId: string, crId: string, snapshot: WorktreeSnapshot): Promise<void>;

  // ── Delivered trees (obligation-list-review-and-scoped-revision 3.5) ──

  // The working tree at `worktreePath` now, as a tree object id in its clone's
  // store — untracked files included, ignored ones not; the same tree
  // `snapshotWorktree` takes. Touches nothing: not the branch, not the index,
  // not a file. What a doer delivered is stamped with it, uncommitted.
  // `exclude`: worktree-relative paths (a file, or a folder and everything in it) left out of the
  // tree — the delivery-only paths (`change-requests/core/domain/delivery-only-paths.ts`) a
  // delivered tree and a tree under review leave out, a check fingerprint's delivery artifacts
  // (`check-fingerprint.ts`).
  snapshotWorkingTree(
    worktreePath: string,
    options?: { exclude?: readonly string[] },
  ): Promise<string>;
  // The same tree, kept: pinned under `refs/rogo/delivered/<crId>/<recordId>`
  // so no `git gc` prunes it while the CR lives — a revise of that delivery is
  // diffed against it, through every retry and redo. Moves the ref when the
  // record delivers again. `removeWorktree` deletes the CR's pins. Ids are
  // letters, digits, `_` and `-`. `exclude` as for `snapshotWorkingTree`.
  snapshotDeliveredTree(
    worktreePath: string,
    crId: string,
    recordId: string,
    options?: { exclude?: readonly string[] },
  ): Promise<string>;
  // The paths that differ between two trees of the clone the worktree at
  // `worktreePath` belongs to (`git diff-tree -r -M`), one row per path, in
  // git's order. Tree to tree only: unlike `changedFiles`, nothing is read
  // from the working tree or the index, so an untracked file counts only when
  // a tree holds it.
  // Committed evidence from the bare clone; remains readable after a CR worktree is removed.
  treeEvidence(
    repoId: string,
    from: string,
    to: string,
    options?: GitEvidenceOptions,
  ): Promise<{ diff: string; changes: PathBlobChange[] }>;
  pathChurn(
    repoId: string,
    head: string,
    paths: readonly string[],
    since: Date,
    options?: GitEvidenceOptions,
  ): Promise<{ path: string; commits90d: number }[]>;
  diffTrees(worktreePath: string, from: string, to: string): Promise<TreeChange[]>;
  // The same paths with their content: each path that differs between two
  // trees or commits, with its blob on either side (`git diff-tree -r
  // --no-renames --raw`). Tells two changes of one path apart by what they
  // changed it from and to.
  diffTreeBlobs(worktreePath: string, from: string, to: string): Promise<PathBlobChange[]>;
  // The newest `limit` merge commits on the first-parent line of the
  // worktree's HEAD whose merged-in parents origin already has (each reachable
  // from a `refs/remotes/origin/*` mirror): a base brought in, not work made
  // in the worktree. Newest first; [] when HEAD has none.
  originMerges(worktreePath: string, limit: number): Promise<BranchMerge[]>;

  // ── Look-only copies (_plans/subscription-fallback/codex-look-only-steps.md) ──
  // A look-only run on a harness that cannot hold one works in its own copy of
  // the CR worktree, beside it (`<crKey>.look-only/<copyId>`): the worktree's
  // content now (`snapshotWorktree`) in a repository that shares the clone's
  // objects, with its branches, tags and remote-tracking refs under the same
  // names, its own refs and no remote; HEAD detached at the worktree's HEAD,
  // the working tree and the index as the worktree's. `git status` and
  // `git diff` read there as in the worktree; a commit, a branch move, a reset
  // or a stash there reaches nothing. Ignored files are not copied.
  // `copyId` names the copy: letters, digits and dashes.
  openLookOnlyCopy(repoId: string, crId: string, copyId: string): Promise<LookOnlyCopy>;
  // What changed in the copy since it was opened: the working tree against its
  // start, the index against its start, HEAD and the refs against theirs.
  lookOnlyCopyChanges(copy: LookOnlyCopy): Promise<LookOnlyChanges>;
  // Removes the copy. Idempotent. `removeWorktree` sweeps every copy of its CR
  // a crash left behind.
  removeLookOnlyCopy(copy: LookOnlyCopy): Promise<void>;
  openBaseCheckout(repoId: string, crId: string, sha: string): Promise<BaseCheckout>;
  removeBaseCheckout(repoId: string, crId: string): Promise<void>;
  // A merge resolution written into a look-only copy (model-step-tools 9.1, `check_resolution`):
  // the copy's tree put at `ours` outright, `theirs` merged into it with each path as `paths` says,
  // left uncommitted for a check to read. A path the merge leaves unmerged and `paths` does not
  // settle is named. Nothing outside the copy moves; the copy is the caller's to remove.
  mergeInLookOnlyCopy(
    copy: LookOnlyCopy,
    ours: string,
    theirs: string,
    paths: readonly ResolvedPath[],
  ): Promise<WorktreeMerge>;
  // Commits reachable from `to` and not from `from` (`from..to`): how many,
  // and the newest `limit` of them, newest first. In the bare clone. `from === null`: from the
  // first commit.
  logRange(repoId: string, from: string | null, to: string, limit: number): Promise<CommitRange>;
  // Whether `theirs` merges into `ours` cleanly, and the files that conflict
  // when it does not (`git merge-tree --write-tree`): no checkout is touched.
  mergeCheck(repoId: string, ours: string, theirs: string): Promise<MergeCheck>;
  // The same merge, with what each conflicted file holds on each side and, for a content
  // conflict, the merge's marked text (_plans/merge-conflict-with-main.md 1.2). In the bare
  // clone; no checkout is touched.
  mergeConflicts(repoId: string, ours: string, theirs: string): Promise<MergeConflicts>;
  // Writes the merge of `theirs` into the CR worktree with each path as `paths` says, and
  // commits it — two parents, Rogo's committer, no hooks — under the worktree's lock. A path
  // the merge leaves unmerged and `paths` does not settle aborts the merge, leaves HEAD where it
  // was and names the paths. Nothing is pushed.
  //
  // Uncommitted changes in the worktree (a step's bookkeeping a later commit carries, as the
  // release plan's phase statuses) stay where they are, the merge commits none of them. One to a
  // file the merge writes — which git would refuse to overwrite — is put back once the merge is
  // committed when the merge left that file as it was; where it did not, the merge's version
  // stands and the path is named in `setAside`. A refused merge puts every one back.
  // (merge-conflict-with-main 4.6)
  commitMergeResolution(
    repoId: string,
    crId: string,
    theirs: string,
    paths: readonly ResolvedPath[],
    message: string,
  ): Promise<WorktreeMerge>;
  // Merge `ref` into the CR worktree with a merge commit. A conflict aborts
  // the merge, leaves HEAD where it was and names the files.
  mergeIntoWorktree(
    repoId: string,
    crId: string,
    ref: string,
    message: string,
  ): Promise<WorktreeMerge>;
  // Fast-forwards the CR worktree's branch to `ref` (`git merge --ff-only`): no commit is made.
  // Throws when it is not a fast-forward or a local change would be overwritten; HEAD stays.
  // Returns the new head.
  fastForwardWorktree(repoId: string, crId: string, ref: string): Promise<string>;
  // Points `ref` (a full name, `refs/rogo/…`) at `sha` only when it does not
  // exist yet; returns the sha it holds either way.
  keepRef(repoId: string, ref: string, sha: string): Promise<string>;
  // Move a directory's contents in the CR worktree (staged, not committed).
  // The destination MAY already exist — a seeded CR's docs folder holds the
  // untracked `requirements.md` the create path wrote — so this moves entry by
  // entry rather than letting `git mv` nest the source inside the destination.
  moveInWorktree(repoId: string, crId: string, fromRel: string, toRel: string): Promise<void>;
  // Every file path under `pathPrefix` at `sha`, repo-root-relative.
  listFilesAtSha(repoId: string, sha: string, pathPrefix: string): Promise<string[]>;
  // One file's content at `sha`; null when absent.
  readFileAtSha(repoId: string, sha: string, relPath: string): Promise<string | null>;
  // The lines of text files at `sha` holding `text`, any case, up to `limit`, by path then line.
  searchAtSha(repoId: string, sha: string, text: string, limit: number): Promise<CodeMatch[]>;
  // Complete selected paths at one revision, in input order including duplicates.
  // Missing paths are null; implementations batch the underlying blob reads.
  readFilesAtSha(
    repoId: string,
    sha: string,
    paths: readonly string[],
    options?: GitEvidenceOptions,
  ): Promise<GitFileContent[]>;
}

let _impl: IGitService | undefined;

export function registerGitService(impl: IGitService): void {
  _impl = impl;
}

export function getGitService(): IGitService {
  if (!_impl) {
    throw new Error('IGitService not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetGitService(): void {
  _impl = undefined;
}
