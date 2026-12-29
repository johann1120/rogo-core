// All filesystem ops below take paths derived from `SOURCE_ROOT + repoId + crId`,
// where repoId/crId are server-issued UUIDs and the on-disk names they resolve
// to are composed, never parsed. The `security/detect-non-literal-fs-filename`
// warnings are noise here — disable for the file.
/* eslint-disable security/detect-non-literal-fs-filename */

import { constants } from 'node:fs';
import {
  appendFile,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { errorMessage, splitLines } from '@rogo/api-schemas/primitives';
import type { SimpleGit } from 'simple-git';
import { PROVISIONED_TOOLING_PATHS } from '../../../agent-execution/core/domain/slash-commands.js';
import {
  CHANGE_REQUESTS_DIR,
  REQUEST_FILES_DIR,
} from '../../../change-requests/core/deliverables/layout.js';
import {
  assertDevUser,
  barePath,
  baseCheckoutPath,
  devBranch,
  devWorktreePath,
  lookOnlyCopiesPath,
  lookOnlyCopyPath,
  worktreeOwnerReason,
  worktreePath,
  worktreesRoot,
} from '../../../change-requests/core/domain/worktree-layout.js';
import {
  placeRepoEnv,
  type RepoEnvResolver,
  readRepoEnvFile,
} from '../../../change-requests/infrastructure/git/repo-env.js';
import { retryTransientPush } from '../../../change-requests/infrastructure/git/transientPushError.js';
import { getLogger } from '../../../logger.js';
import type {
  LookOnlyChanges,
  LookOnlyCopy,
} from '../../../models/core/domain/subscriptions/look-only-copy.js';
import { sha256 } from '../../core/domain/content-digest.js';
import { type GitIdentity, ROGO_BOT_IDENTITY } from '../../core/domain/repo-git-settings.js';
import { scrubUrlCredentials } from '../../core/domain/secret-scrub.js';
import type { DevWorktreeRefresh, WorktreeInfo } from '../../core/domain/types.js';
import type { IGitAuthProvider } from '../../core/ports/GitAuthProvider.port.js';
import {
  type BaseCheckout,
  type BranchMerge,
  type ChangedFile,
  type CodeMatch,
  type CommitOptions,
  type CommitRange,
  FILE_DIFF_LINE_CAP,
  type FileDiff,
  type GitPushRetryPolicy,
  type IGitService,
  LeaseRefusedError,
  type MergeCheck,
  type MergeConflictFile,
  type MergeConflictKind,
  type MergeConflicts,
  type PathBlobChange,
  type PathCommit,
  type PushOptions,
  pushLeaseRef,
  pushPendingRef,
  type ResolvedPath,
  type TreeChange,
  WorktreeHeadMovedError,
  type WorktreeLocalWork,
  type WorktreeMerge,
  type WorktreeSnapshot,
} from '../../core/ports/GitService.port.js';
import { retryBareLock } from './bare-lock-error.js';
import { readGitBlobBatch } from './GitBlobBatch.js';
import { batchedPathChurn } from './GitChurnBatch.js';
import { type GitExecutionClient, processGitExecution } from './GitExecution.js';
import { gitRepositoryOf } from './GitRepository.js';
import { fsFallback, gitFallback, noteGitFailure } from './git-failure.js';
import { parsePathBlobChangesZ } from './git-raw-diff.js';
import { SAFE_BARE } from './safe-bare.js';

// Re-exported: callers and specs have always read it from here.
export { SAFE_BARE } from './safe-bare.js';

// Committer identity for commits Rogo itself creates. Passed per-command with
// `-c`, NEVER written into the repo config.
//
// It used to be `git config user.name` inside the worktree — but a worktree of a
// bare clone has NO config of its own: `git config` there writes to the BARE's
// shared config, so one `Rogo Bot` write became the identity for every worktree
// of that repo, present and future. That includes a developer's worktree opened
// over Remote-SSH, where it beats their `~/.gitconfig` and silently authors
// their commits as the bot, which quietly destroys the audit trail of who
// changed the code.
// Verified against real git, 2026-08-27. _plans/vscode-remote-sessions.md Phase 3.
// A repository's own identity (`settings.git.authorName` / `authorEmail`, `readRepoGitSettings`)
// replaces it per commit — `identity(repoId)` below.
const COMMIT_USER_NAME = ROGO_BOT_IDENTITY.name;
// Marks a commit line in `lastCommits`' log, so a path can never be read as one.
const COMMIT_MARK = '\u0001';
const COMMIT_USER_EMAIL = ROGO_BOT_IDENTITY.email;

// A target repo's git hooks NEVER run for a commit Rogo authors. Passed per-command
// with `-c`, like the identity above, so it outranks whatever the repo's tooling wrote
// into config (husky's `prepare` writes `core.hooksPath=.husky/_` into the BARE's
// shared config during a `local_verification` install, and that config rules every
// worktree of the repo).
//
// Why: Rogo's step deliveries commit its own machine-written bookkeeping under
// `_rogo/change-requests/**`. A repo whose `pre-commit` runs a formatter then fails on
// files no agent authored, and the step parks on an opaque hook dump. The repo's checks
// belong in `local_verification` — a step with a verdict a reviewer can read — not as a
// side effect of `git commit`.
//
// `/dev/null` is not a value git knows: `/dev/null/pre-commit` fails with ENOTDIR and
// git treats the hook as absent. Linux and macOS only, which is all Rogo runs on.
// Not `--no-verify`: that skips only `pre-commit` and `commit-msg`, leaving
// `prepare-commit-msg` and `post-commit` armed. Not in SAFE_BARE: that is the instance
// config for EVERY simpleGit() here, and stripping hooks from clone / fetch /
// `worktree add` / push would disarm git-lfs's load-bearing `post-checkout` and
// `pre-push`. _plans/target-repo-hooks-never-gate-rogos-commits.md
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null'];

// simple-git treats `-c core.hooksPath=...` as a vulnerability (arbitrary code out of
// unsanitised argv) and refuses the command unless the INSTANCE opts in — the opt-in is
// instance-level, there is no per-call form. It only lifts the refusal; it sets nothing.
// So the instances that clone / fetch / `worktree add` / push keep every hook armed,
// because they never pass NO_HOOKS; only the two that author a commit get this. Every
// argument built in this file is a literal.
const SAFE_BARE_COMMIT: { config: string[]; unsafe: { allowUnsafeHooksPath: boolean } } = {
  ...SAFE_BARE,
  unsafe: { allowUnsafeHooksPath: true },
};

// The bare mirrors every origin branch under refs/remotes/origin/* — see
// SimpleGitService.mirrorOrigin.
const ORIGIN_MIRROR_REFSPEC = '+refs/heads/*:refs/remotes/origin/*';

// A fetch that moves under 1000 bytes/s for 60 s is given up by git itself, so
// one stalled connection cannot hold a bare's queue (_plans/chats-read-code.md
// 1.5). Per command, never written into the bare's config.
const FETCH_LOW_SPEED = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=60'];

// How long an `ensureBareClone` waits behind an earlier one of the same
// repository in this process before it runs anyway. The low-speed limit bounds
// a stalled fetch; this bounds everything else (a slow clone, a hung auth
// call), so `cutBranch`, intake's pin, the functional-area refresh and chat
// mounts never queue without end. Running anyway is safe: the lock retry
// (`retryBareLock`) is what absorbs two fetches meeting in one bare, as it
// must between the api and the worker.
export const BARE_QUEUE_DEADLINE_MS = 120_000;

// Hosted git URLs need a token; local fixtures and ssh URLs don't.
function needsAuth(repoUrl: string): boolean {
  return repoUrl.startsWith('https://github.com/');
}

// The remote a git command against `repoUrl` is given: a hosted URL with a freshly minted token
// in it, anything else (a `file://` fixture, ssh) as `fallback`. Minting the token is a call to
// GitHub's API, and a dropped connection there is retried as a dropped push is
// (`retryTransientPush`): CR-15 (prod, 2026-11-04) parked a step whose commit was already made
// on one 10 s connect timeout to api.github.com, before `git push` ever ran.
export async function authedRemote(
  auth: Pick<IGitAuthProvider, 'getAuthenticatedUrl'>,
  repoUrl: string,
  fallback: string,
  retry?: GitPushRetryPolicy,
  sleep?: (ms: number) => Promise<void>,
): Promise<string> {
  if (!needsAuth(repoUrl)) return fallback;
  let url = fallback;
  await retryTransientPush(
    async () => {
      url = await auth.getAuthenticatedUrl(repoUrl);
    },
    sleep,
    retry,
  );
  return url;
}

// The two halves of the rewrite a dev worktree applies to its origin. Together
// they turn `https://github.com/owner/repo.git` into
// `git@github.com:owner/repo.git` for FETCH and PUSH alike, without either URL
// being written into any remote.
const GITHUB_HTTPS_BASE = 'https://github.com/';
const GITHUB_SSH_BASE = 'git@github.com:';

// `https://github.com/owner/repo(.git)` → `git@github.com:owner/repo.git`.
// A DEV worktree talks to GitHub over SSH so GitHub sees THEIR identity: their
// key, their commit attribution, their access revoked when they leave. The
// alternative is Rogo's GitHub App installation token, which is shared, expires
// in ~1h, and would attribute every developer's push to the bot.
// Returns null for anything that isn't a hosted GitHub https URL (the
// `file://` fixture repos included) — those already work as-is.
function sshRemoteUrl(repoUrl: string): string | null {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(repoUrl);
  const owner = m?.[1];
  const repo = m?.[2];
  if (owner === undefined || repo === undefined) return null;
  return `git@github.com:${owner}/${repo}.git`;
}

// `--quiet` exits 1 with nothing on stderr, which simple-git does not treat
// as a failure — the empty output is the answer.
async function hasOriginBranch(
  bare: string,
  branch: string,
  execution: GitExecutionClient = processGitExecution,
): Promise<boolean> {
  try {
    const out = await execution
      .client(bare, SAFE_BARE)
      .raw(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]);
    return out.trim() !== '';
  } catch (error) {
    noteGitFailure(error, { op: 'hasOriginBranch', extra: { bare, branch } });
    return false;
  }
}

// How many paths one `git restore` names: well inside any argument limit.
const RESTORE_BATCH = 200;

// The working tree as a git tree object — tracked and untracked files, not
// ignored ones — written through a temporary index seeded from the real one
// (so unchanged files are not hashed again). The real index, the branch and
// the files are left as they were.
async function workingTreeOf(
  wt: string,
  exclude: readonly string[] = [],
  execution: GitExecutionClient = processGitExecution,
): Promise<string> {
  return withIndexCopy(
    wt,
    'workingTreeOf',
    async (temp) => {
      await temp.raw(['add', '-A']);
      // Left out of the tree, from the temporary index only: the files stay where they are.
      if (exclude.length > 0) {
        await temp.raw(['rm', '-r', '--cached', '--quiet', '--ignore-unmatch', '--', ...exclude]);
      }
      const tree = await temp.raw(['write-tree']);
      return tree.trim();
    },
    execution,
  );
}

// Runs `fn` on the worktree with a temporary copy of its index (`GIT_INDEX_FILE`), so
// whatever git writes to an index — `add`, or the stat refresh porcelain `git diff`
// against the working tree writes back under `index.lock` — lands in the copy and the
// worktree's own index is never locked. A live worktree is the worker's: a read the api
// serves to the page that locked it failed the step committing there at that moment
// (CR-15 parked `post-run: … index.lock: File exists` in prod, 2026-11-04).
async function withIndexCopy<T>(
  wt: string,
  op: string,
  fn: (temp: SimpleGit) => Promise<T>,
  execution: GitExecutionClient = processGitExecution,
): Promise<T> {
  const git = execution.client(wt, SAFE_BARE);
  const indexPath = await git.raw(['rev-parse', '--git-path', 'index']);
  const realIndex = path.resolve(wt, indexPath.trim());
  const dir = await mkdtemp(path.join(tmpdir(), 'rogo-snapshot-'));
  const index = path.join(dir, 'index');
  try {
    // No index yet (a fresh worktree) seeds nothing: `add -A` builds it.
    await copyFile(realIndex, index).catch(gitFallback(null, { op: `${op}.seedIndex` }));
    // The copy keeps the real index's mtime: git trusts an entry's cached stat only when the file
    // is older than the index, so a fresh mtime would pass a same-size edit made in the second
    // the real index was written as unchanged, and the tree would carry the old content.
    const seeded = await stat(realIndex).catch(
      fsFallback(null, { op: `${op}.indexStat`, path: realIndex }),
    );
    if (seeded !== null) {
      await utimes(index, seeded.atime, seeded.mtime).catch((error: unknown) => {
        // Only a speed-up for git's stat cache; the result is right without it.
        getLogger().debug(
          { op: `${op}.indexMtime`, path: index, err: error },
          'git.snapshot.index_mtime_unkept',
        );
      });
    }
    // Only what git needs to run, and the index to use: simple-git refuses an
    // env carrying an editor or a pager (`allowUnsafe…`).
    const temp = execution.client(wt, SAFE_BARE).env({
      ...(process.env['PATH'] !== undefined && { PATH: process.env['PATH'] }),
      ...(process.env['HOME'] !== undefined && { HOME: process.env['HOME'] }),
      GIT_INDEX_FILE: index,
    });
    return await fn(temp);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// What a look-only copy takes of the clone's refs, under the same names: the
// branches, the tags and the remote-tracking branches — so `main`, `v1.2` and
// `origin/main` resolve there as in the worktree. No remote is configured.
const COPY_REFSPECS = [
  '+refs/heads/*:refs/heads/*',
  '+refs/tags/*:refs/tags/*',
  '+refs/remotes/*:refs/remotes/*',
];

// A repository's HEAD and every ref, as one digest: whether HEAD is detached
// and where it points, then each ref and its object.
async function refsDigest(git: SimpleGit): Promise<string> {
  const headOut = await git.raw(['rev-parse', '--verify', 'HEAD']);
  const head = headOut.trim();
  const symbolic = await git
    .raw(['symbolic-ref', '-q', 'HEAD'])
    .then((out) => out.trim(), gitFallback('', { op: 'refsDigest.symbolicRef' }));
  const refs = await git.raw(['for-each-ref', '--format=%(objectname) %(refname)']);
  return sha256(`HEAD ${symbolic === '' ? 'detached' : symbolic} ${head}\n${refs}`);
}

// `git diff --name-status -z`: status and path, NUL-separated.
function parseNameStatusZ(raw: string): { status: string; path: string }[] {
  const parts = raw.split('\0').filter((part) => part !== '');
  const out: { status: string; path: string }[] = [];
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [status = '', file = ''] = parts.slice(at, at + 2);
    out.push({ status: status.charAt(0), path: file });
  }
  return out;
}

// Where a CR's delivered trees are pinned (obligation-list-review-and-scoped-
// revision 3.5): one ref per delivering record, under the CR's own folder so
// its cleanup drops them all.
const DELIVERED_TREES_REF = 'refs/rogo/delivered';
const REF_SEGMENT = /^[\w-]+$/;

function deliveredTreeRef(crId: string, recordId: string): string {
  if (!REF_SEGMENT.test(crId) || !REF_SEGMENT.test(recordId)) {
    throw new Error(`deliveredTreeRef: not a ref-safe id (${crId}, ${recordId})`);
  }
  return `${DELIVERED_TREES_REF}/${crId}/${recordId}`;
}

// Deletes every delivered-tree pin of a CR. Idempotent; a failure is
// swallowed like the rest of the removal's — a pin left over only keeps a tree.
async function dropDeliveredTrees(git: SimpleGit, crId: string): Promise<void> {
  if (!REF_SEGMENT.test(crId)) return;
  try {
    const refs = await git.raw([
      'for-each-ref',
      '--format=%(refname)',
      `${DELIVERED_TREES_REF}/${crId}/`,
    ]);
    for (const ref of refs.split('\n').filter((line) => line !== '')) {
      await git.raw(['update-ref', '-d', ref]);
    }
  } catch (error) {
    // Not-found and friends: nothing pinned. Anything else is logged.
    noteGitFailure(error, { op: 'dropDeliveredTrees', changeRequestId: crId });
  }
}

// Clears a branch's push lease (`pushLeaseRef`) once a push landed, or with its worktree; given
// `lease`, only while it is still that one. A failure is logged, not thrown: a lease left over
// makes the next push forced over a head origin no longer has, refused as stale, and that push
// then fast-forwards (`pushBranch`).
async function dropPushLease(git: SimpleGit, branch: string, lease?: string): Promise<void> {
  try {
    await git.raw([
      'update-ref',
      '-d',
      pushLeaseRef(branch),
      ...(lease === undefined ? [] : [lease]),
    ]);
  } catch (error) {
    noteGitFailure(error, { op: 'dropPushLease', extra: { branch } });
  }
}

// A branch's push-pending mark, dropped once a push of it lands. A missing ref is no error.
async function dropPushPending(git: SimpleGit, branch: string): Promise<void> {
  try {
    await git.raw(['update-ref', '-d', pushPendingRef(branch)]);
  } catch (error) {
    noteGitFailure(error, { op: 'dropPushPending', extra: { branch } });
  }
}

const TREE_STATUS = new Map<string, TreeChange['status']>([
  ['A', 'added'],
  ['D', 'deleted'],
]);

// `git diff-tree -r -M --name-status -z`: a status, then its path — two for a
// rename or a copy (old, then new). A copy reads as its new path added; a type
// change as modified.
function parseTreeChangesZ(raw: string): TreeChange[] {
  const parts = raw.split('\0').filter((part) => part !== '');
  const out: TreeChange[] = [];
  let at = 0;
  while (at < parts.length) {
    const letter = (parts.at(at) ?? '').charAt(0);
    if (letter === 'R' || letter === 'C') {
      const from = parts[at + 1] ?? '';
      const to = parts[at + 2] ?? '';
      out.push(
        letter === 'R' ? { path: to, status: 'renamed', from } : { path: to, status: 'added' },
      );
      at += 3;
      continue;
    }
    out.push({ path: parts[at + 1] ?? '', status: TREE_STATUS.get(letter) ?? 'modified' });
    at += 2;
  }
  return out;
}

// The sha `ref` names, for a log line only: null (and noted) when it cannot be read.
async function shaOf(git: SimpleGit, ref: string): Promise<string | null> {
  return git
    .raw(['rev-parse', '--verify', `${ref}^{commit}`])
    .then((out) => out.trim())
    .catch(gitFallback(null, { op: 'shaOf', extra: { ref } }));
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch (error) {
    noteGitFailure(error, { op: 'exists', extra: { path: p } });
    return false;
  }
}

const BASE_SHA_RE = /^[0-9a-f]{7,64}$/;

export class SimpleGitService implements IGitService {
  // Per-repo serialization for squashMerge — the shared bare clone can't host
  // two target-branch worktrees at once (P8-D11). A tail promise per repoId;
  // each merge waits for the previous one (success or failure) before running.
  private readonly mergeChains = new Map<string, Promise<unknown>>();
  // Per-worktree serialization for commitAll — two steps delivering into one
  // worktree must stage + commit one after the other, or one commit sweeps
  // the other's index.
  private readonly commitChains = new Map<string, Promise<unknown>>();
  // Per-repo serialization for ensureBareClone — two fetches of one bare in
  // one process run one after the other instead of racing for its ref locks.
  // An optimisation only: the api and the worker hold separate instances, so
  // the lock retry inside is the real fix. The entry is dropped once its tail
  // settles and nothing queued behind it, so the map does not grow.
  private readonly bareChains = new Map<string, Promise<void>>();

  constructor(
    // SOURCE_ROOT — where clones and worktrees live, beside the repo a person
    // edits. NOT the environment's DATA_DIR: source is shared between
    // environments and mounted per product, data is an environment's own.
    private readonly sourceRoot: string,
    private readonly authProvider: IGitAuthProvider,
    // repoId → clone root relative to SOURCE_ROOT (the stored `clonePath`).
    // Async because it reads the repository row; resolved once per op.
    private readonly resolveRepoRoot: (repoId: string) => Promise<string>,
    // crId → `cr-<n>-<slug>`, the CR's directory name. A row lookup for the
    // same reason `resolveRepoRoot` is one: the name is composed from the CR's
    // own fields (`core/deliverables/layout.ts` `crKey`) and is never parsed
    // back out of a path. The port still speaks crIds; only disk sees the key.
    private readonly resolveCrKey: (crId: string) => Promise<string>,
    // repoId → the repo's own env file (`<product>/_local/<repo>/.env`) and
    // where it lands in a worktree. Placed when a worktree is made, so a
    // person's own run of the checks sees what Rogo's does; the verification
    // runner places it again before every check run. Omitted: nothing placed.
    private readonly resolveRepoEnv?: RepoEnvResolver,
    // This stack's compose project (`env.ROGO_STACK`), written into every
    // worktree's lock reason at creation (`worktreeOwnerReason`) so the
    // leftover reaper can prove whose a tree is. A bare process says
    // `unknown`, as env.ts does — and the reaper never runs as `unknown`.
    private readonly stack = 'unknown',
    // How long a queued ensureBareClone waits for the one before it.
    private readonly bareQueueDeadlineMs = BARE_QUEUE_DEADLINE_MS,
    private readonly execution: GitExecutionClient = processGitExecution,
    // repoId → who Rogo's commits on that repository are by (author and committer), from its
    // `settings.git`; null or omitted: Rogo Bot.
    private readonly resolveCommitIdentity?: (repoId: string) => Promise<GitIdentity | null>,
    // What else a change request keeps on disk beside its worktree, removed with it.
    private readonly removeWorkspaces?: (crId: string) => Promise<void>,
  ) {}

  // `-c user.name=… -c user.email=…` for one command — never repo config (see COMMIT_USER_NAME).
  private async identity(repoId: string | undefined): Promise<string[]> {
    const who =
      (repoId === undefined ? null : await this.resolveCommitIdentity?.(repoId)) ??
      ROGO_BOT_IDENTITY;
    return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`];
  }

  private async placeRepoEnv(repoId: string, wt: string): Promise<void> {
    const source = await this.resolveRepoEnv?.(repoId);
    if (!source) return;
    const { raw } = await readRepoEnvFile(source.file);
    await placeRepoEnv(wt, source, raw, this.execution);
  }

  ensureBareClone(repoId: string, repoUrl: string): Promise<void> {
    return this.underBareLock(repoId, () => this.doEnsureBareClone(repoId, repoUrl));
  }

  // Runs `work` after the earlier ensureBareClone of this repository settled,
  // success or failure — or once `bareQueueDeadlineMs` has passed, whichever
  // comes first.
  private underBareLock(repoId: string, work: () => Promise<void>): Promise<void> {
    const prev = this.bareChains.get(repoId);
    const run = (prev === undefined ? Promise.resolve() : this.waitBounded(repoId, prev)).then(
      work,
    );
    const tail = run.then(
      () => {
        /* settle the stored tail to void */
      },
      () => {
        /* silent-catch-ok: callers see the real result via the returned `run` */
      },
    );
    this.bareChains.set(repoId, tail);
    void tail.then(() => {
      if (this.bareChains.get(repoId) === tail) this.bareChains.delete(repoId);
    });
    return run;
  }

  // Resolves when `prev` (a tail that never rejects) settles, or at the
  // deadline, logging that the queue was given up on.
  private waitBounded(repoId: string, prev: Promise<void>): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        getLogger().warn(
          { repoId, deadlineMs: this.bareQueueDeadlineMs },
          'git.bare.queue_deadline',
        );
        resolve();
      }, this.bareQueueDeadlineMs);
      void prev.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async doEnsureBareClone(repoId: string, repoUrl: string): Promise<void> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    // Only hosted https URLs need a token injected — local file:// fixtures
    // and ssh URLs go through as-is, which lets the e2e suite run against
    // a fixture bare repo without needing a GitHub App configured.
    const authedUrl = await authedRemote(this.authProvider, repoUrl, repoUrl);

    // A lock race on the clone is tried again (`retryBareLock`); the bare is
    // checked again on each try, so a clone another process finished is not
    // cloned over.
    await retryBareLock(async () => {
      if (await exists(bare)) return;
      await mkdir(path.dirname(bare), { recursive: true });
      // simple-git's `.clone(repoUrl, target, options)` accepts the same
      // options as `git clone`. Pass `--bare` so we end up with a bare repo.
      await this.execution
        .client(undefined, undefined, { repository: bare })
        .clone(authedUrl, bare, ['--bare']);
    });
    // `clone` writes whatever URL it was handed into `remote.origin.url`, and
    // bares cloned before keepOriginClean still hold a token there. Scrub it
    // on every pass — otherwise the leak persists for the life of the clone.
    await this.keepOriginClean(bare, repoUrl);
    // Repairs a bare whose `extensions.worktreeConfig` still leaves `core.bare`
    // in the shared config — every linked worktree of it is unusable until it is
    // moved. See `keepBareFlagOutOfWorktrees`.
    await keepBareFlagOutOfWorktrees(this.execution.client(bare, SAFE_BARE));
    // The api and the worker fetch the same bares: the fetch that loses the
    // race for a ref lock is tried again (_plans/chats-read-code.md 1.5).
    const source = needsAuth(repoUrl) ? authedUrl : 'origin';
    const started = Date.now();
    await retryBareLock(() => this.mirrorOrigin(bare, source));
    getLogger().debug({ repoId, ms: Date.now() - started }, 'git.fetch.done');
  }

  // Every branch origin has, mirrored under `refs/remotes/origin/*` — the
  // ordinary clone layout that `git clone --bare` skips (it records no fetch
  // refspec, so a plain `fetch` wrote FETCH_HEAD and nothing else, and the
  // bare's `refs/heads/<branch>` stayed wherever the clone first saw it: every
  // CR branched from a base that silently aged, and the CR diff, the
  // commits-ahead count and the local merge all read the same stale ref).
  //
  // Remote-tracking refs are the right home for "what origin has": they are
  // never checked out in a worktree, so the wildcard can never abort on one,
  // and they never collide with a CR branch Rogo has advanced and origin has
  // not seen. `refs/heads/*` stays Rogo's own. Readers of origin's state use
  // `origin/<branch>`; the local integrator fast-forwards its target from it
  // before merging (doSquashMerge).
  //
  // The refspec is passed explicitly: a URL given as the remote argument (the
  // one-off authed URL, see keepOriginClean) does not pick up `origin`'s
  // configured refspec. `--prune` drops mirrors of branches origin deleted.
  private async mirrorOrigin(bare: string, source: string): Promise<void> {
    const bareGit = this.execution.client(bare, SAFE_BARE);
    // Recorded too, so a `git fetch origin` run by hand inside a worktree
    // updates the same mirror instead of silently writing FETCH_HEAD.
    await bareGit.raw(['config', 'remote.origin.fetch', ORIGIN_MIRROR_REFSPEC]);
    await bareGit.raw([...FETCH_LOW_SPEED, 'fetch', '--prune', source, ORIGIN_MIRROR_REFSPEC]);
  }

  // The bare's `remote.origin.url` must hold the PLAIN repo URL, never a
  // GitHub App installation token.
  //
  // Two reasons, both real. (1) The bare's config file and every worktree of it
  // are readable by any developer with shell on the box, so a persisted token
  // is a live credential for that repo handed to everyone — `git remote -v` in
  // their own worktree prints it. (2) The token expires in ~1h, so a persisted
  // one is a trap: a dev pushing from a worktree older than that gets "Invalid
  // username or token" INTERMITTENTLY, which is worse than never working.
  // Rogo's own fetch/push pass a freshly-minted authed URL as an argument, so
  // nothing needs the stored copy. _plans/vscode-remote-sessions.md Phase 3.
  private async keepOriginClean(bare: string, repoUrl: string): Promise<void> {
    if (!needsAuth(repoUrl)) return;
    await this.execution.client(bare, SAFE_BARE).raw(['remote', 'set-url', 'origin', repoUrl]);
  }

  async createWorktree(
    repoId: string,
    crId: string,
    branch: string,
    baseBranch: string,
  ): Promise<WorktreeInfo> {
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    const wt = worktreePath(this.sourceRoot, root, await this.resolveCrKey(crId));

    await mkdir(worktreesRoot(this.sourceRoot, root), { recursive: true });
    await excludeProvisionedTooling(bare);

    // Idempotent-ish: simple-git's worktree command is a raw passthrough.
    // If the worktree already exists, the underlying git CLI will error
    // — callers are expected to remove first, or use a fresh crId.
    // The base is origin's CURRENT tip of the branch, as mirrored by the
    // ensureBareClone every create runs first — never the bare's own
    // `refs/heads/<base>`, which is only as fresh as whatever last moved it
    // (cr-test-must-not-merge: a CR was cut from a main still carrying a
    // merge origin had already reverted). A base origin does not have fails
    // the create out loud.
    //
    // Locked in the same command that adds it, with its owner as the reason
    // (box-disk-maintenance 5.6): there is no moment the tree exists unowned.
    // `dropWorktree` passes `--force` twice, which is what removes a locked one.
    const bareGit = this.execution.client(bare, SAFE_BARE);
    await bareGit.raw([
      'worktree',
      'add',
      ...this.ownerLock(crId),
      '-b',
      branch,
      wt,
      `origin/${baseBranch}`,
    ]);
    getLogger().info(
      { repoId, branch, baseBranch, path: wt, sha: await shaOf(bareGit, `refs/heads/${branch}`) },
      'git.worktree.created',
    );
    await this.placeRepoEnv(repoId, wt);

    return { path: wt, branch, baseBranch };
  }

  // ── Dev worktrees (VS Code remote sessions) ────────────────────────────

  async createDevWorktree(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<WorktreeInfo> {
    assertDevUser(devUser);
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    await excludeProvisionedTooling(bare);
    const crKey = await this.resolveCrKey(crId);
    const wt = devWorktreePath(this.sourceRoot, root, crKey, devUser);
    const branch = devBranch(crKey, devUser);
    const baseBranch = crBranch;

    if (!(await exists(bare))) {
      throw new Error(`createDevWorktree: no bare clone for repo ${repoId}`);
    }

    const bareGit = this.execution.client(bare, SAFE_BARE);
    // Before anything reads or writes a worktree of this bare: a previous run
    // may have enabled `extensions.worktreeConfig` without moving `core.bare`,
    // which makes `git status` fail in EVERY worktree of the repo.
    await keepBareFlagOutOfWorktrees(bareGit);

    // Idempotent: a dev clicking "Open in VS Code" twice must land in the SAME
    // directory, not get an error and not get their edits blown away.
    if (await exists(wt)) {
      const list = await bareGit.raw(['worktree', 'list', '--porcelain']);
      if (list.includes(wt)) {
        // Re-placed on a reuse too: a token pasted or rotated since reaches it.
        await this.placeRepoEnv(repoId, wt);
        return { path: wt, branch, baseBranch };
      }
      // The directory survived without git knowing about it (a hard kill
      // mid-add, or a stale tree from before a prune). Prune, then rebuild.
      await bareGit.raw(['worktree', 'prune']);
      if (await exists(wt)) {
        throw new Error(
          `createDevWorktree: ${wt} exists but is not a registered worktree — remove it by hand`,
        );
      }
    }

    await mkdir(worktreesRoot(this.sourceRoot, root), { recursive: true });
    // A dev branch left behind by a previous worktree (removed without its
    // branch) is REUSED, never reset: it may carry the dev's own commits, and
    // `-B` would silently throw those away. Fresh branch → `-b` off the CR
    // branch; existing branch → check it out as-is.
    // Locked for this stack and CR at creation, like Rogo's own tree: the path
    // `cr-<n>-<slug>-<dev>` names no stack, and the reaper removes a dev tree
    // only when its lock names this one (box-disk-maintenance 5.6).
    const existing = await bareGit.raw(['branch', '--list', branch]);
    const reusedBranch = existing.trim() !== '';
    await (reusedBranch
      ? bareGit.raw(['worktree', 'add', ...this.ownerLock(crId), wt, branch])
      : bareGit.raw(['worktree', 'add', ...this.ownerLock(crId), '-b', branch, wt, baseBranch]));
    getLogger().info(
      {
        repoId,
        devUser,
        branch,
        baseBranch,
        reusedBranch,
        path: wt,
        sha: await shaOf(bareGit, `refs/heads/${branch}`),
      },
      'git.worktree.created',
    );

    const wtGit = this.execution.client(wt, SAFE_BARE);

    // Give the dev an SSH origin authenticated by THEIR GitHub identity.
    //
    // A worktree of a bare clone has no config of its own — plain `git config`
    // there writes to the BARE's shared config, which would repoint Rogo's own
    // fetch/push too. `extensions.worktreeConfig` turns on per-worktree config;
    // `--worktree` then scopes the override to this directory alone.
    //
    // Without this the dev inherits Rogo's `origin`. That is an https URL for
    // the GitHub App installation, so their push either fails (no token in it
    // any more) or, historically, succeeded as the bot on a credential shared
    // across every connected repo.
    const originRaw = await bareGit.raw(['remote', 'get-url', 'origin']);
    const originUrl = originRaw.trim();
    if (sshRemoteUrl(originUrl) !== null) {
      await bareGit.raw(['config', 'extensions.worktreeConfig', 'true']);
      // Enabling it is what breaks `core.bare` for linked worktrees, so the move
      // happens in the same breath — never a step a later call has to repair.
      await keepBareFlagOutOfWorktrees(bareGit);
      // An `insteadOf` rewrite, NOT a `pushurl`.
      //
      // `pushurl` sent pushes over SSH and left FETCH on the shared https URL,
      // on the theory that a public read needs no credential. Rogo's repos are
      // private, so that read is not public: `git fetch` in the dev's worktree
      // died with "could not read Username for 'https://github.com'", and with
      // it `git pull --rebase` — the exact command the stale-worktree warning
      // tells the dev to run.
      //
      // A worktree-scoped `remote.origin.url` cannot fix it: `remote.<n>.url` is
      // multi-valued, so the shared config's value is still first and still wins
      // for fetch. `insteadOf` rewrites the URL at use time instead, covering
      // fetch and push together, and stays scoped to this one directory — Rogo's
      // own worktrees and the bare keep the https origin they fetch with.
      // Verified against real git, 2026-09-11.
      await wtGit.raw([
        'config',
        '--worktree',
        `url.${GITHUB_SSH_BASE}.insteadOf`,
        GITHUB_HTTPS_BASE,
      ]);
      // Retire the `pushurl` an earlier Rogo wrote here. With the rewrite in
      // place it is redundant, and left alone it makes `git remote -v` print two
      // push lines. Exit 5 is git for "no such key" — the ordinary case on a
      // worktree created after this change, not a failure.
      await wtGit
        .raw(['config', '--worktree', '--unset-all', 'remote.origin.pushurl'])
        .catch((error: unknown) => {
          // exit 5 — the key was not there. Nothing to retire.
          noteGitFailure(error, { op: 'createDevWorktree.unsetPushurl', changeRequestId: crId });
        });
    }

    // Track the CR branch so `git status` reports ahead/behind against what
    // Rogo actually reads, and `git pull` does the right thing.
    await wtGit
      .raw(['branch', `--set-upstream-to=origin/${baseBranch}`, branch])
      .catch((error: unknown) => {
        // Not fatal — the dev's push carries an explicit refspec either way.
        noteGitFailure(error, { op: 'createDevWorktree.setUpstream', changeRequestId: crId });
      });
    // Deliberately NOT setting user.name/user.email here. Rogo's own worktree
    // pins `Rogo Bot` as repo-local config, which beats the dev's ~/.gitconfig
    // and would silently author every remote-session commit as the bot — the
    // audit trail of who changed the code would be lost. The dev's own global
    // identity must win here.
    await this.placeRepoEnv(repoId, wt);
    return { path: wt, branch, baseBranch };
  }

  // Bring a REUSED dev worktree back up to the CR branch tip.
  //
  // `createDevWorktree` is idempotent by returning the existing worktree
  // unchanged — deliberately, so the dev's own commits survive. The cost is
  // that everything Rogo has written to the CR branch since (this cycle's
  // `instructions.md`, the reviewer's findings, a `rejected.md`) is invisible
  // in the tree the developer has open, with nothing to say so. That is the
  // highest-probability quiet failure in this flow, so the refresh is
  // explicit and its outcome is reported to the caller.
  //
  // The tip is read from the LOCAL CR branch ref in the shared bare
  // clone — the same ref Rogo itself commits to and the reconciler reads. No
  // network: pulling origin is `syncFromOrigin`'s job on Rogo's own worktree.
  //
  // Nothing here is destructive. A dirty tree is the dev's uncommitted work
  // and a divergence is their commits; both are reported untouched.
  async refreshDevWorktree(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<DevWorktreeRefresh> {
    assertDevUser(devUser);
    const root = await this.resolveRepoRoot(repoId);
    const wt = devWorktreePath(this.sourceRoot, root, await this.resolveCrKey(crId), devUser);
    if (!(await exists(wt))) return { state: 'absent' };

    const wtGit = this.execution.client(wt, SAFE_BARE);
    const base = crBranch;
    // No CR branch to catch up to is an anomaly, not a no-op — say so rather
    // than letting a failed merge read as "the dev has diverged".
    const baseSha = await wtGit
      .raw(['rev-parse', '--verify', `${base}^{commit}`])
      .then((out) => out.trim())
      .catch(gitFallback(null, { op: 'refreshDevWorktree.base', changeRequestId: crId }));
    if (baseSha === null) return { state: 'no-base' };

    // Uncommitted work: never move HEAD under it. `<bare>/info/exclude`
    // already hides Rogo's provisioned tooling, so the command file the
    // caller writes does not count as dirt.
    const status = await wtGit.raw(['status', '--porcelain']);
    if (status.trim() !== '') return { state: 'dirty' };

    const beforeRaw = await wtGit.raw(['rev-parse', 'HEAD']);
    const before = beforeRaw.trim();
    if (before === baseSha) return { state: 'up-to-date' };

    try {
      await wtGit.raw(['merge', '--ff-only', base]);
    } catch (error) {
      // Not a fast-forward: the dev has commits of their own that are not on
      // the CR branch. Theirs to rebase — report the shape of the gap.
      noteGitFailure(error, {
        op: 'refreshDevWorktree.merge',
        changeRequestId: crId,
        expected: [/not possible to fast-forward/i, /diverging branches/i],
      });
      return {
        state: 'diverged',
        ahead: await this.countRevs(wtGit, `${base}..HEAD`),
        behind: await this.countRevs(wtGit, `HEAD..${base}`),
      };
    }
    const afterRaw = await wtGit.raw(['rev-parse', 'HEAD']);
    const after = afterRaw.trim();
    return after === before ? { state: 'up-to-date' } : { state: 'fast-forwarded', sha: after };
  }

  private async countRevs(wtGit: SimpleGit, range: string): Promise<number> {
    const out = await wtGit.raw(['rev-list', '--count', range]);
    return Number.parseInt(out.trim(), 10);
  }

  async removeDevWorktree(repoId: string, crId: string, devUser: string): Promise<void> {
    assertDevUser(devUser);
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    if (!(await exists(bare))) return;
    const crKey = await this.resolveCrKey(crId);
    await this.dropWorktree(
      this.execution.client(bare, SAFE_BARE),
      devWorktreePath(this.sourceRoot, root, crKey, devUser),
      devBranch(crKey, devUser),
      crId,
    );
  }

  // Every dev worktree registered for this CR, as unix account names.
  async listDevWorktrees(repoId: string, crId: string): Promise<string[]> {
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    if (!(await exists(bare))) return [];
    const list = await this.execution
      .client(bare, SAFE_BARE)
      .raw(['worktree', 'list', '--porcelain']);
    // Match on the BASENAME, not on a `sourceRoot`-rooted prefix: git reports
    // worktree paths with symlinks resolved (macOS `/var` → `/private/var` is
    // enough to break a prefix compare), and this must not depend on how the
    // source root happens to be reached.
    const prefix = `${await this.resolveCrKey(crId)}-`;
    const users: string[] = [];
    for (const line of list.split('\n')) {
      if (!line.startsWith('worktree ')) continue;
      const name = path.basename(line.slice('worktree '.length).trim());
      if (!name.startsWith(prefix)) continue;
      const user = name.slice(prefix.length);
      if (user !== '') users.push(user);
    }
    return users;
  }

  // Unpushed commits on the dev's branch, measured against the CR branch on
  // ORIGIN — reaping a worktree whose work never left the box destroys it.
  async devWorktreeUnpushed(
    repoId: string,
    crId: string,
    crBranch: string,
    devUser: string,
  ): Promise<number | null> {
    assertDevUser(devUser);
    const root = await this.resolveRepoRoot(repoId);
    const wt = devWorktreePath(this.sourceRoot, root, await this.resolveCrKey(crId), devUser);
    if (!(await exists(wt))) return null;
    const wtGit = this.execution.client(wt, SAFE_BARE);
    // Fetch the CR branch fresh: the bare's local ref is only as current as
    // Rogo's last sync, and a stale ref makes pushed work look unpushed.
    try {
      await wtGit.raw(['fetch', 'origin', crBranch]);
    } catch (error) {
      // Offline / branch gone from origin. Fall through to the local compare —
      // an over-count is the safe direction here: it refuses the reap. A branch
      // gone is quiet; offline, a lock or a refused credential is logged.
      noteGitFailure(error, { op: 'devWorktreeUnpushed.fetch', changeRequestId: crId });
    }
    const out = await wtGit
      .raw(['rev-list', '--count', 'FETCH_HEAD..HEAD'])
      .catch(async (error: unknown) => {
        noteGitFailure(error, { op: 'devWorktreeUnpushed.fetchHead', changeRequestId: crId });
        return wtGit.raw(['rev-list', '--count', `${crBranch}..HEAD`]);
      });
    const n = Number.parseInt(out.trim(), 10);
    return Number.isNaN(n) ? null : n;
  }

  async resolveDevWorktreePath(repoId: string, crId: string, devUser: string): Promise<string> {
    assertDevUser(devUser);
    return devWorktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
      devUser,
    );
  }

  // ── Ownership and local work (box-disk-maintenance 5.6, 5.7) ─────────

  // `--lock --reason <owner>` for a `worktree add`.
  private ownerLock(crId: string): string[] {
    return ['--lock', '--reason', worktreeOwnerReason(this.stack, crId)];
  }

  async worktreeLockOwner(worktreePath: string): Promise<string | null> {
    // Asked from inside the tree: any worktree of a repository lists them all.
    // Paths compare after symlinks resolve — git reports them resolved
    // (macOS `/var` → `/private/var`).
    const wanted = await realpath(worktreePath);
    const list = await this.execution
      .client(worktreePath, SAFE_BARE)
      .raw(['worktree', 'list', '--porcelain']);
    return lockReasonIn(list, wanted, (p) =>
      realpath(p).catch(gitFallback(p, { op: 'worktreeLockOwner.realpath' })),
    );
  }

  async worktreeLocalWork(worktreePath: string): Promise<WorktreeLocalWork> {
    if (!(await exists(worktreePath))) return { state: 'missing' };
    try {
      const git = this.execution.client(worktreePath, SAFE_BARE);
      // The tree's own top level, or a directory inside some other repository
      // would be read as that repository's.
      const topRaw = await git.raw(['rev-parse', '--show-toplevel']);
      const top = topRaw.trim();
      if ((await realpath(top)) !== (await realpath(worktreePath))) {
        return { state: 'unreadable', reason: `not a worktree root (top level is ${top})` };
      }
      const status = await git.raw(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
      const counts = statusCounts(status);
      // Commits no origin ref holds: work that never left the box.
      const unpushedRaw = await git.raw([
        'rev-list',
        '--count',
        'HEAD',
        '--not',
        '--remotes=origin',
      ]);
      const unpushed = Number.parseInt(unpushedRaw.trim(), 10);
      if (Number.isNaN(unpushed)) {
        return { state: 'unreadable', reason: `rev-list said '${unpushedRaw.trim()}'` };
      }
      return { state: 'read', ...counts, unpushed };
    } catch (error) {
      return {
        state: 'unreadable',
        reason: errorMessage(error),
      };
    }
  }

  // ───────────────────────────────────────────────────────────────────────

  async removeWorktree(repoId: string, crId: string, branch: string | null): Promise<void> {
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    const crKey = await this.resolveCrKey(crId);
    const wt = worktreePath(this.sourceRoot, root, crKey);
    // Every look-only copy a crash left behind (codex-look-only-steps.md).
    await rm(lookOnlyCopiesPath(this.sourceRoot, root, crKey), { recursive: true, force: true });
    await this.removeWorkspaces?.(crId);
    const baseCheckout = baseCheckoutPath(this.sourceRoot, root, crKey);

    if (!(await exists(bare))) {
      await rm(baseCheckout, { recursive: true, force: true });
      return;
    }

    const bareGit = this.execution.client(bare, SAFE_BARE);
    await this.dropBaseCheckout(bareGit, baseCheckout, crId);
    await this.dropWorktree(bareGit, wt, branch, crId);
    await dropDeliveredTrees(bareGit, crId);
    // A lease nobody took goes with the branch it was for.
    if (branch !== null && (await shaOf(bareGit, pushLeaseRef(branch))) !== null) {
      await dropPushLease(bareGit, branch);
    }
  }

  private async dropWorktree(
    bareGit: SimpleGit,
    wt: string,
    branch: string | null,
    crId: string,
  ): Promise<void> {
    try {
      // `--force` twice: once for a dirty tree, once more for a locked one —
      // every tree Rogo creates is locked with its owner (`ownerLock`).
      await bareGit.raw(['worktree', 'remove', '--force', '--force', wt]);
      getLogger().info({ path: wt, branch }, 'git.worktree.removed');
    } catch (error) {
      // Not-found is quiet; the worktree may already be gone. A lock, a
      // permission or a busy directory leaves it behind, and says so.
      noteGitFailure(error, {
        op: 'dropWorktree.worktree',
        changeRequestId: crId,
        extra: { worktreePath: wt },
      });
    }
    if (branch === null) return;
    try {
      await bareGit.raw(['branch', '-D', branch]);
    } catch (error) {
      // Not-found is quiet; the branch may not exist yet.
      noteGitFailure(error, {
        op: 'dropWorktree.branch',
        changeRequestId: crId,
        extra: { branch },
      });
    }
  }

  async worktreeExists(repoId: string, crId: string): Promise<boolean> {
    const root = await this.resolveRepoRoot(repoId);
    const wt = worktreePath(this.sourceRoot, root, await this.resolveCrKey(crId));
    if (!(await exists(wt))) return false;
    const bare = barePath(this.sourceRoot, root);
    if (!(await exists(bare))) return false;
    // Cross-check: only treat as alive if `git worktree list` knows about it.
    const list = await this.execution
      .client(bare, SAFE_BARE)
      .raw(['worktree', 'list', '--porcelain']);
    return list.includes(wt);
  }

  async writeFile(worktreeRoot: string, relPath: string, content: string): Promise<void> {
    const root = await realpath(worktreeRoot);
    const target = path.resolve(root, relPath);
    if (path.isAbsolute(relPath) || target === root || !target.startsWith(root + path.sep)) {
      throw new Error('Working-tree writes require a contained relative file path');
    }
    // Refuse links at every existing level: mkdir/writeFile otherwise follow a repository's
    // link and may write outside the worktree before document retention records the content.
    let current = root;
    for (const part of path.relative(root, target).split(path.sep)) {
      current = path.join(current, part);
      const entry = await lstat(current).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (entry?.isSymbolicLink() === true) throw new Error('Cannot write through a symbolic link');
    }
    await mkdir(path.dirname(target), { recursive: true });
    const actualParent = await realpath(path.dirname(target));
    if (actualParent !== root && !actualParent.startsWith(root + path.sep)) {
      throw new Error('Working-tree write parent escapes worktree');
    }
    const file = await open(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
      0o666,
    );
    try {
      await file.writeFile(content, 'utf8');
    } finally {
      await file.close();
    }
  }

  async resolveWorktreePath(repoId: string, crId: string): Promise<string> {
    return worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
  }

  // ── Write side (Phase 8) ───────────────────────────────────────────────

  commitAll(
    worktreeRoot: string,
    message: string,
    options: CommitOptions = {},
  ): Promise<{ committed: boolean; sha: string | null }> {
    return this.underWorktreeLock(worktreeRoot, () =>
      this.doCommit(worktreeRoot, message, options),
    );
  }

  // Runs `work` after every earlier commit on this worktree settled, success or failure.
  private underWorktreeLock<T>(worktreeRoot: string, work: () => Promise<T>): Promise<T> {
    const prev = this.commitChains.get(worktreeRoot) ?? Promise.resolve();
    const run = prev.then(work, work);
    this.commitChains.set(
      worktreeRoot,
      run.then(
        () => {
          /* settle the stored tail to void */
        },
        () => {
          /* silent-catch-ok: callers see the real result via the returned `run` */
        },
      ),
    );
    return run;
  }

  private async doCommit(
    worktreeRoot: string,
    message: string,
    options: CommitOptions,
  ): Promise<{ committed: boolean; sha: string | null }> {
    const git = this.execution.client(worktreeRoot, SAFE_BARE_COMMIT);
    if (options.expectedBranch !== undefined) {
      const headRaw = await git.raw(['rev-parse', '--abbrev-ref', 'HEAD']);
      const head = headRaw.trim();
      if (head !== options.expectedBranch) {
        throw new Error(
          `commitAll: worktree HEAD is on '${head}', expected '${options.expectedBranch}' — ` +
            'an agent session moved the branch; refusing to commit off the feature branch',
        );
      }
    }
    // Rogo's bookkeeping is never a commit (_plans/cr-lands-as-one-commit.md 1.3): a path under the
    // CR folder is dropped from the scope, and a scope left empty commits nothing.
    const paths = options.paths?.filter((one) => !isCrFolderPath(one));
    if (paths?.length === 0) return { committed: false, sha: null };
    const scope = paths === undefined ? [] : ['--', ...paths];
    // Path-scoped: `add -A -- <paths>` stages additions, edits AND deletions
    // under exactly those paths and nothing else.
    await git.raw(['add', '-A', ...scope]);
    await keepCrFolderOutOfIndex(git);
    // Detect staged changes via `diff --cached --name-only` (non-empty =
    // something to commit) — path-scoped so a dirty file elsewhere in the tree
    // does not count. Nothing staged → committed:false.
    const staged = await git.raw(['diff', '--cached', '--name-only', ...scope]);
    if (staged.trim().length === 0) return { committed: false, sha: null };
    // Use raw() so the instance `config` (SAFE_BARE) flags are applied — the
    // typed .commit()/.revparse() helpers don't forward them, which trips
    // safe.bareRepository on a hardened host.
    const author =
      options.author === undefined
        ? []
        : [`--author=${options.author.name} <${options.author.email}>`];
    // `-c`, not repo config: see COMMIT_USER_NAME. The committer is the repository's identity
    // (Rogo Bot when it names none); `--author` records who asked for it. Without an explicit
    // committer git falls back to the box's global identity, or fails with "Please tell me who
    // you are".
    await git.raw([
      ...NO_HOOKS,
      ...(await this.identity(options.repoId)),
      'commit',
      '-m',
      message,
      ...author,
    ]);
    const head = await git.raw(['rev-parse', 'HEAD']);
    return { committed: true, sha: head.trim() };
  }

  async headSha(repoId: string, branch: string): Promise<string | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      const out = await this.execution
        .client(bare, SAFE_BARE)
        .raw(['rev-parse', '--verify', `${branch}^{commit}`]);
      return out.trim() || null;
    } catch (error) {
      noteGitFailure(error, { op: 'headSha', extra: { repoId, branch } });
      return null;
    }
  }

  async remoteHead(repoId: string, repoUrl: string, branch: string): Promise<string | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const git = this.execution.client(bare, SAFE_BARE);
    // The authed URL as an argument, as a push has it: the token never lands in a config, and the
    // remote is never logged.
    const remote = await authedRemote(this.authProvider, repoUrl, 'origin');
    let out = '';
    try {
      await retryTransientPush(async () => {
        out = await git.raw(['ls-remote', remote, `refs/heads/${branch}`]);
      });
    } catch (error) {
      // Git may echo the remote it was given, token and all: the message keeps no credential, and
      // the original (which a logged cause chain would print) is not carried.
      throw new Error(errorMessage(error).replaceAll(/\/\/[^/@\s]+@/g, '//***@'));
    }
    const sha = out.trim().split(/\s+/)[0] ?? '';
    return /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  }

  async commitInfo(
    repoId: string,
    sha: string,
  ): Promise<{ author: { name: string; email: string }; message: string } | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      const out = await this.execution
        .client(bare, SAFE_BARE)
        .raw(['show', '-s', '--format=%an%n%ae%n%s', sha]);
      const [name = '', email = '', ...rest] = out.split('\n');
      return { author: { name, email }, message: rest.join('\n').trim() };
    } catch (error) {
      noteGitFailure(error, { op: 'commitInfo', extra: { repoId, sha } });
      return null;
    }
  }

  async readCommittedFile(worktreeRoot: string, relPath: string): Promise<string | null> {
    if (relPath.startsWith('/') || relPath.split('/').includes('..')) {
      throw new Error(`readCommittedFile: path escapes the worktree: ${relPath}`);
    }
    try {
      return await this.execution.client(worktreeRoot, SAFE_BARE).raw(['show', `HEAD:${relPath}`]);
    } catch (error) {
      noteGitFailure(error, { op: 'readCommittedFile', extra: { worktreeRoot, relPath } });
      return null; // absent at HEAD
    }
  }

  async listWorktreeFiles(worktreeRoot: string, pathPrefix: string): Promise<string[]> {
    const root = await realpath(worktreeRoot);
    const folder = path.resolve(worktreeRoot, pathPrefix);
    if (!folder.startsWith(path.resolve(worktreeRoot) + path.sep)) {
      throw new Error('Working-tree file listing requires a contained folder');
    }
    let actual: string;
    try {
      actual = await realpath(folder);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    if (!actual.startsWith(root + path.sep)) throw new Error('Document folder escapes worktree');
    const files: string[] = [];
    const visit = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) throw new Error('Cannot retain a symbolic-link document');
        if (entry.isDirectory()) await visit(file);
        else if (entry.isFile()) files.push(path.relative(root, file).split(path.sep).join('/'));
      }
    };
    await visit(actual);
    return files.toSorted((a, b) => a.localeCompare(b));
  }

  async listCommittedFiles(worktreeRoot: string, pathPrefix: string): Promise<string[]> {
    const raw = await this.execution
      .client(worktreeRoot, SAFE_BARE)
      .raw(['ls-tree', '-r', 'HEAD', '--name-only', '--', pathPrefix]);
    return raw.split('\n').filter((line) => line !== '');
  }

  async lastCommits(worktreeRoot: string, pathPrefix: string): Promise<Map<string, PathCommit>> {
    // Newest first, so the first time a path is seen is its last commit.
    const raw = await this.execution
      .client(worktreeRoot, SAFE_BARE)
      .raw([
        '-c',
        'core.quotepath=off',
        'log',
        `--format=${COMMIT_MARK}%H %ct`,
        '--name-only',
        '--no-renames',
        '--',
        pathPrefix,
      ]);
    const out = new Map<string, PathCommit>();
    let current: PathCommit | null = null;
    for (const line of raw.split('\n')) {
      if (line.startsWith(COMMIT_MARK)) {
        const [sha = '', at = '0'] = line.slice(COMMIT_MARK.length).split(' ');
        current = { sha, at: Number.parseInt(at, 10) };
        continue;
      }
      if (line === '' || current === null || out.has(line)) continue;
      out.set(line, current);
    }
    return out;
  }

  async syncFromOrigin(
    repoId: string,
    repoUrl: string,
    crId: string,
    crBranch: string,
  ): Promise<{ updated: boolean; sha: string | null }> {
    const root = await this.resolveRepoRoot(repoId);
    const wt = worktreePath(this.sourceRoot, root, await this.resolveCrKey(crId));
    const branch = crBranch;
    // A one-off authed URL, not a persisted one — see keepOriginClean.
    const remote = await authedRemote(this.authProvider, repoUrl, 'origin');
    const wtGit = this.execution.client(wt, SAFE_BARE);
    const beforeRaw = await wtGit.raw(['rev-parse', 'HEAD']);
    const before = beforeRaw.trim();
    // A restart's branch not pushed yet: origin still has the head the restart dropped, and a
    // fast-forward to it would undo the restart.
    const bareGit = this.execution.client(barePath(this.sourceRoot, root), SAFE_BARE);
    if ((await shaOf(bareGit, pushLeaseRef(branch))) !== null) {
      getLogger().debug({ repoId, branch }, 'git.sync.leased');
      return { updated: false, sha: before };
    }
    try {
      // Into FETCH_HEAD only — never `+refs/heads/b:refs/heads/b`, which would
      // clobber commits the worktree made and origin has not seen.
      await wtGit.raw(['fetch', remote, branch]);
      getLogger().debug({ repoId, branch }, 'git.fetch.done');
    } catch (error) {
      const msg = errorMessage(error);
      if (/couldn't find remote ref|Could not find remote branch|not found/i.test(msg)) {
        getLogger().debug({ repoId, branch }, 'git.fetch.no_remote_branch');
        return { updated: false, sha: before };
      }
      throw error;
    }
    await wtGit.raw(['merge', '--ff-only', 'FETCH_HEAD']);
    const afterRaw = await wtGit.raw(['rev-parse', 'HEAD']);
    const after = afterRaw.trim();
    getLogger().info(
      { repoId, branch, from: before, to: after, updated: after !== before },
      'git.sync.done',
    );
    return { updated: after !== before, sha: after };
  }

  async pushBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    options: PushOptions = {},
  ): Promise<void> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const bareGit = this.execution.client(bare, SAFE_BARE);
    // A freshly-minted authed URL passed as an ARGUMENT — the token never lands
    // in the config a developer can read. See keepOriginClean.
    const remote = await authedRemote(this.authProvider, repoUrl, 'origin', options.retry);
    // A restart's push lease (`pushLeaseRef`): the lease of the first push that brings none.
    const kept = await shaOf(bareGit, pushLeaseRef(branch));
    const lease = options.forceWithLease ?? kept ?? undefined;
    // What is pushed: the branch's own head, or the sha asked for (a redo's reset point, pushed
    // before the worktree is moved to it).
    const source = options.sha ?? `refs/heads/${branch}`;
    const started = Date.now();
    // The remote is never on the line: it can be the authed URL. Once a push lands, origin no
    // longer has the head a kept lease names: it is cleared — and origin has whatever a step
    // could not push (`pushPendingRef`), so that mark goes too.
    const pushed = async (): Promise<void> => {
      getLogger().info(
        {
          repoId,
          branch,
          sha: options.sha ?? (await shaOf(bareGit, `refs/heads/${branch}`)),
          ...(lease !== undefined && { forceWithLease: lease }),
          ...(kept !== null && { pushLease: kept }),
          ms: Date.now() - started,
        },
        'git.push.done',
      );
      if (kept !== null) await dropPushLease(bareGit, branch, kept);
      await dropPushPending(bareGit, branch);
    };
    const plain = (): Promise<void> =>
      retryTransientPush(
        () => bareGit.raw(['push', remote, `${source}:refs/heads/${branch}`]),
        undefined,
        options.retry,
      );
    // A dropped connection is tried again (`retryTransientPush`); a rejection
    // is not (failures-always-visible 1.5).
    if (lease === undefined) {
      await plain();
      await pushed();
      return;
    }
    // A redo's reset (stage 4, 9a), or a restart's first push: forced, but
    // only over the head kept. The expected sha is given outright, so no
    // remote-tracking ref is needed and an authed URL works as the remote. Git
    // answers an origin already at the local tip "up to date" before it looks
    // at the lease, so a retry after a push that landed is a no-op.
    try {
      await retryTransientPush(
        () =>
          bareGit.raw([
            'push',
            `--force-with-lease=refs/heads/${branch}:${lease}`,
            remote,
            `${source}:refs/heads/${branch}`,
          ]),
        undefined,
        options.retry,
      );
    } catch (error) {
      if (!errorMessage(error).includes('stale info')) throw error;
      if (options.forceWithLease !== undefined || kept === null) {
        throw new LeaseRefusedError(branch, lease);
      }
      // A kept lease whose own forced push landed before it was cleared: origin is behind the
      // local tip, and a plain push fast-forwards it. Anyone else's commit on origin refuses it,
      // as the lease would have.
      await plain().catch((plainError: unknown) => {
        throw /\[rejected\]|non-fast-forward|fetch first/.test(errorMessage(plainError))
          ? new LeaseRefusedError(branch, lease)
          : plainError;
      });
    }
    await pushed();
  }

  async squashMerge(
    repoId: string,
    sourceBranch: string,
    targetBranch: string,
    message: string,
  ): Promise<{ sha: string }> {
    const prev = this.mergeChains.get(repoId) ?? Promise.resolve();
    // Run after the previous merge for this repo resolves, regardless of its
    // outcome. The caller still sees this merge's real result/rejection.
    const run = prev.then(
      () => this.doSquashMerge(repoId, sourceBranch, targetBranch, message),
      // silent-catch-ok: `prev` is a settled tail; the previous merge's caller saw its failure
      () => this.doSquashMerge(repoId, sourceBranch, targetBranch, message),
    );
    this.mergeChains.set(
      repoId,
      run.then(
        () => {
          /* settle the stored tail to void */
        },
        () => {
          /* silent-catch-ok: callers see the real result via the returned `run` */
        },
      ),
    );
    return run;
  }

  async deleteRemoteBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    options: Pick<PushOptions, 'retry'> = {},
  ): Promise<void> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const bareGit = this.execution.client(bare, SAFE_BARE);
    // The authed URL as an argument, as a push has it (keepOriginClean).
    const remote = await authedRemote(this.authProvider, repoUrl, 'origin', options.retry);
    const started = Date.now();
    try {
      await retryTransientPush(
        () => bareGit.raw(['push', remote, '--delete', `refs/heads/${branch}`]),
        undefined,
        options.retry,
      );
    } catch (error) {
      const msg = errorMessage(error);
      if (/remote ref does not exist|unable to delete '[^']*': remote ref/i.test(msg)) {
        getLogger().info({ repoId, branch }, 'git.delete_remote_branch.absent');
        return;
      }
      // Git may echo the remote it was given, token and all: the message keeps no credential, and
      // the original (which a logged cause chain would print) is not carried.
      throw new Error(scrubUrlCredentials(msg));
    }
    getLogger().info({ repoId, branch, ms: Date.now() - started }, 'git.delete_remote_branch.done');
  }

  async commitsAhead(repoId: string, baseBranch: string, headBranch: string): Promise<number> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const bareGit = this.execution.client(bare, SAFE_BARE);
    // Against origin's tip of the base (mirrorOrigin), so a base that moved on
    // origin counts as such — the bare's own `refs/heads/<base>` may lag it.
    const out = await bareGit.raw(['rev-list', '--count', `origin/${baseBranch}..${headBranch}`]);
    return Number.parseInt(out.trim(), 10) || 0;
  }

  async diff(repoId: string, crId: string, baseBranch: string): Promise<string> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const git = this.execution.client(wt, SAFE_BARE);
    // The CR's own change: from the merge base of origin's tip of the base
    // (mirrorOrigin — a worktree shares the bare's refs, so `origin/<base>`
    // resolves here) and the branch's HEAD, to the working tree, so committed
    // feature work AND uncommitted edits both show. Diffing against origin's tip
    // itself (two dots) would count every file the base gained since the CR's
    // last merge from it as the CR's (final-review-sends-fixes-to-developer 1.3).
    const found = await git.raw(['merge-base', `origin/${baseBranch}`, 'HEAD']);
    const mergeBase = found.trim();
    if (mergeBase === '') {
      throw new Error(`diff: no merge base between origin/${baseBranch} and HEAD`);
    }
    return git.raw(['diff', mergeBase]);
  }

  async readFile(repoId: string, crId: string, relPath: string): Promise<string | null> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const abs = path.resolve(wt, relPath);
    // Guard traversal: the resolved path must stay inside the worktree.
    if (abs !== wt && !abs.startsWith(wt + path.sep)) return null;
    try {
      const [root, target] = await Promise.all([realpath(wt), realpath(abs)]);
      if (!target.startsWith(root + path.sep)) return null;
      return await readFile(target, 'utf8');
    } catch (error) {
      noteGitFailure(error, { op: 'readFile', changeRequestId: crId, extra: { relPath } });
      return null;
    }
  }

  // ── Per-phase changes (activity-cards-rework Phase 3) ─────────────────

  async commitParent(repoId: string, sha: string): Promise<string | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      const out = await this.execution
        .client(bare, SAFE_BARE)
        .raw(['rev-parse', '--verify', `${sha}^`]);
      return out.trim() || null;
    } catch (error) {
      // A root commit, or a sha the clone does not have: quiet.
      noteGitFailure(error, { op: 'commitParent', extra: { repoId, sha } });
      return null;
    }
  }

  async commitParents(repoId: string, sha: string): Promise<string[] | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      // `<sha> <parent>…`: the commit itself first.
      const out = await this.execution
        .client(bare, SAFE_BARE)
        .raw(['rev-list', '--parents', '-n', '1', sha]);
      const [, ...parents] = out.trim().split(' ');
      return parents.filter((p) => p !== '');
    } catch (error) {
      // A sha the clone does not have: quiet.
      noteGitFailure(error, { op: 'commitParents', extra: { repoId, sha } });
      return null;
    }
  }

  async changedFiles(
    repoId: string,
    crId: string | null,
    from: string,
    to: string | null,
  ): Promise<ChangedFile[]> {
    if (crId === null) return await rangeFiles(await this.commitsOf(repoId, to), [from, to ?? '']);
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const range = to === null ? [from] : [from, to];
    // The worktree is live (a phase is running): read it on a copy of its index.
    return withIndexCopy(
      wt,
      'changedFiles',
      async (git) => {
        const rows = await rangeFiles(git, range);
        if (to === null) {
          // `git diff` never lists an unstaged new file; the working tree does.
          const untracked = await git.raw(['ls-files', '--others', '--exclude-standard']);
          for (const rel of untracked.split('\n')) {
            if (rel === '') continue;
            rows.push({
              path: rel,
              op: 'A',
              additions: await countLines(path.join(wt, rel)),
              deletions: 0,
            });
          }
        }
        return rows;
      },
      this.execution,
    );
  }

  async fileDiff(
    repoId: string,
    crId: string | null,
    from: string,
    to: string | null,
    relPath: string,
  ): Promise<FileDiff> {
    if (relPath.startsWith('/') || relPath.split('/').includes('..')) {
      throw new Error(`fileDiff: path escapes the worktree: ${relPath}`);
    }
    if (crId === null) {
      const git = await this.commitsOf(repoId, to);
      return capLines(await git.raw(['diff', from, to ?? '', '--', relPath]), FILE_DIFF_LINE_CAP);
    }
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const range = to === null ? [from] : [from, to];
    // The worktree is live (a phase is running): read it on a copy of its index.
    let diff = await withIndexCopy(
      wt,
      'fileDiff',
      (git) => git.raw(['diff', ...range, '--', relPath]),
      this.execution,
    );
    if (diff.trim() === '' && to === null) {
      // Untracked: nothing for `git diff` to compare against. `--no-index`
      // exits 1 whenever the files differ, which simple-git reports as a
      // failure — so the "everything added" diff is written here instead.
      diff = await untrackedFileDiff(path.join(wt, relPath), relPath);
    }
    return capLines(diff, FILE_DIFF_LINE_CAP);
  }

  // Two commits compared with no change request's worktree: read in the bare clone.
  private async commitsOf(repoId: string, to: string | null): Promise<SimpleGit> {
    if (to === null) throw new Error('two commits are needed where there is no worktree');
    return this.execution.client(
      barePath(this.sourceRoot, await this.resolveRepoRoot(repoId)),
      SAFE_BARE,
    );
  }

  // ── Branch reads (functionality-map plan) — bare clone, no worktree ─────

  // Origin's tip of the branch as the bare clone last mirrored it — read from
  // disk, no network. The clone is brought current by every CR create
  // (ensureBareClone) and by `rogo-release`. A read fetches only when the clone
  // cannot answer yet: no clone, or no `origin/<branch>` in it. Fetching on
  // every read cost one GitHub round trip per policy file (~0.8 s each; two
  // minutes for a 144-file code map). A caller that needs origin's latest runs
  // ensureBareClone first.

  async listFilesAtBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    pathPrefix?: string,
  ): Promise<string[]> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    if (!(await exists(bare)) || !(await hasOriginBranch(bare, branch, this.execution))) {
      await this.ensureBareClone(repoId, repoUrl);
    }
    const raw = await this.execution
      .client(bare, SAFE_BARE)
      .raw([
        'ls-tree',
        '-r',
        `origin/${branch}`,
        '--name-only',
        ...(pathPrefix === undefined ? [] : ['--', pathPrefix]),
      ]);
    return raw.split('\n').filter((line) => line !== '');
  }

  async readFileAtBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    relPath: string,
  ): Promise<string | null> {
    // Called once per file, so no ref check here: a branch the clone lacks
    // reads as absent, and listFilesAtBranch — which every map read runs
    // first — is what fetches it.
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    if (!(await exists(bare))) await this.ensureBareClone(repoId, repoUrl);
    try {
      return await this.execution
        .client(bare, SAFE_BARE)
        .raw(['show', `origin/${branch}:${relPath}`]);
    } catch (error) {
      // An absent path or an unknown branch: quiet.
      noteGitFailure(error, { op: 'readFileAtBranch', extra: { repoId, branch, relPath } });
      return null;
    }
  }

  private async doSquashMerge(
    repoId: string,
    sourceBranch: string,
    targetBranch: string,
    message: string,
  ): Promise<{ sha: string }> {
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    const tmpWt = path.join(
      worktreesRoot(this.sourceRoot, root),
      `_merge-${targetBranch.replaceAll('/', '-')}`,
    );
    const bareGit = this.execution.client(bare, SAFE_BARE);
    const started = Date.now();
    // --force replaces any stale leftover worktree dir.
    await bareGit.raw(['worktree', 'add', '--force', tmpWt, targetBranch]);
    try {
      const wtGit = this.execution.client(tmpWt, SAFE_BARE_COMMIT);
      // The bare's own `refs/heads/<target>` is Rogo's copy; origin's tip is
      // the mirror (mirrorOrigin). Bring the copy up to origin before merging
      // onto it, or the merge lands on a stale base and the push that follows
      // is refused as non-fast-forward. `--ff-only`: a copy that has somehow
      // diverged from origin is not silently rewound — the merge fails loud.
      await wtGit.raw(['merge', '--ff-only', `origin/${targetBranch}`]);
      // The source's whole change, staged — no commit, no second parent. A conflict throws here;
      // the worktree (its index and half-merged files) goes in `finally`, and the target stays
      // where origin has it.
      // The identity rides on the merge too, not only on the commit: a squash of a branch the
      // target has moved past is a real merge, and git asks for a committer before it stages
      // anything — "Committer identity unknown" in a container with no git user (prod CR-7).
      const who = await this.identity(repoId);
      await wtGit.raw([...NO_HOOKS, ...who, 'merge', '--squash', sourceBranch]);
      // The CR folder lands as the target has it: a branch that still carries step records (one
      // started before they left git) brings none of them onto the target (2.4).
      await keepCrFolderOutOfIndex(wtGit);
      const staged = await wtGit.raw(['diff', '--cached', '--name-only']);
      if (staged.trim() === '') {
        const unchanged = await wtGit.raw(['rev-parse', 'HEAD']);
        const head = unchanged.trim();
        getLogger().info(
          { repoId, sourceBranch, targetBranch, sha: head, ms: Date.now() - started },
          'git.squash_merge.no_change',
        );
        return { sha: head };
      }
      // `-c`, not repo config: see COMMIT_USER_NAME. A worktree of a bare clone
      // has no config of its own, so `git config user.*` here would land in the
      // BARE's shared config and become the identity of every worktree of the
      // repo — a dev's included. The one commit still needs an author and a
      // committer, so the identity rides on this one command only.
      await wtGit.raw([...NO_HOOKS, ...who, 'commit', '-m', message]);
      const committed = await wtGit.raw(['rev-parse', 'HEAD']);
      const head = committed.trim();
      getLogger().info(
        { repoId, sourceBranch, targetBranch, sha: head, ms: Date.now() - started },
        'git.squash_merge.done',
      );
      return { sha: head };
    } finally {
      try {
        await bareGit.raw(['worktree', 'remove', '--force', tmpWt]);
      } catch (error) {
        // Best-effort cleanup; a leftover dir is handled by --force next time.
        noteGitFailure(error, { op: 'doSquashMerge.cleanup', extra: { worktreePath: tmpWt } });
      }
    }
  }

  // ── Seeds (cr:test seeds) ─────────────────────────────────────────────

  async mergeBase(repoId: string, a: string, b: string): Promise<string | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      const out = await this.execution.client(bare, SAFE_BARE).raw(['merge-base', a, b]);
      return out.trim() || null;
    } catch (error) {
      noteGitFailure(error, { op: 'mergeBase', extra: { repoId, a, b } });
      return null;
    }
  }

  async createBundle(
    repoId: string,
    bundlePath: string,
    baseSha: string,
    tipSha: string,
    refName: string,
  ): Promise<void> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const git = this.execution.client(bare, SAFE_BARE);
    await mkdir(path.dirname(bundlePath), { recursive: true });
    // A bundle needs a ref at its tip; a bare sha is not one. The temp ref is
    // deleted right after, whatever happens.
    await git.raw(['update-ref', refName, tipSha]);
    try {
      await git.raw(['bundle', 'create', bundlePath, `${baseSha}..${refName}`]);
    } finally {
      await git.raw(['update-ref', '-d', refName]).catch((error: unknown) => {
        // the temp ref is already gone
        noteGitFailure(error, { op: 'createBundle.dropRef', extra: { refName } });
      });
    }
  }

  async fetchBundle(repoId: string, bundlePath: string, refName: string): Promise<string> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const git = this.execution.client(bare, SAFE_BARE);
    await git.raw(['fetch', bundlePath, `+${refName}:${refName}`]);
    const out = await git.raw(['rev-parse', '--verify', `${refName}^{commit}`]);
    getLogger().debug({ repoId, refName, sha: out.trim() }, 'git.fetch.bundle_done');
    return out.trim();
  }

  async resetWorktree(
    repoId: string,
    crId: string,
    sha: string,
    options: { clean?: boolean } = {},
  ): Promise<void> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const git = this.execution.client(wt, SAFE_BARE);
    await git.raw(['reset', '--hard', sha]);
    // Untracked files only: ignored ones stay (`-x` is not passed), and so do
    // the repo's env file and Rogo's provisioned tooling, which are ignored.
    if (options.clean === true) await git.raw(['clean', '-fd']);
    getLogger().info({ repoId, sha, clean: options.clean === true }, 'git.worktree.reset');
  }

  // ── Redo (stage 4, 9a) ────────────────────────────────────────────────

  async worktreeHead(repoId: string, crId: string): Promise<string | null> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    if (!(await exists(wt))) return null;
    try {
      const out = await this.execution.client(wt, SAFE_BARE).raw(['rev-parse', '--verify', 'HEAD']);
      return out.trim() || null;
    } catch (error) {
      noteGitFailure(error, { op: 'worktreeHead', changeRequestId: crId });
      return null;
    }
  }

  // ── Subscription failover (subscription-fallback D6, Q10) ─────────────

  async snapshotWorktree(repoId: string, crId: string): Promise<WorktreeSnapshot> {
    const wt = await this.resolveWorktreePath(repoId, crId);
    const git = this.execution.client(wt, SAFE_BARE);
    const head = await git.raw(['rev-parse', '--verify', 'HEAD']);
    const index = await git.raw(['write-tree']);
    return {
      head: head.trim(),
      index: index.trim(),
      tree: await workingTreeOf(wt, undefined, this.execution),
    };
  }

  async restoreWorktree(repoId: string, crId: string, snapshot: WorktreeSnapshot): Promise<void> {
    const wt = await this.resolveWorktreePath(repoId, crId);
    const git = this.execution.client(wt, SAFE_BARE);
    const headNow = await git.raw(['rev-parse', '--verify', 'HEAD']);
    const head = headNow.trim();
    if (head !== snapshot.head) throw new WorktreeHeadMovedError(snapshot.head, head);
    const now = await workingTreeOf(wt, undefined, this.execution);
    const changes = parseNameStatusZ(
      await git.raw(['diff', '--name-status', '--no-renames', '-z', snapshot.tree, now]),
    );
    // What the attempt changed, deleted or retyped comes back from the start
    // tree; what it created goes. No `reset --hard`, no `clean`: only the
    // attempt's own paths are touched, and ignored files are out of scope.
    const back = changes.filter((c) => c.status !== 'A').map((c) => c.path);
    for (let at = 0; at < back.length; at += RESTORE_BATCH) {
      await git.raw([
        'restore',
        `--source=${snapshot.tree}`,
        '--worktree',
        '--',
        ...back.slice(at, at + RESTORE_BATCH),
      ]);
    }
    for (const created of changes.filter((c) => c.status === 'A')) {
      await rm(path.join(wt, created.path), { force: true });
    }
    await git.raw(['read-tree', snapshot.index]);
    getLogger().info(
      { repoId, head, restored: back.length, removed: changes.length - back.length },
      'git.worktree.restored',
    );
  }

  // ── Delivered trees (obligation-list-review-and-scoped-revision 3.5) ──

  async snapshotWorkingTree(
    worktreePath: string,
    options?: { exclude?: readonly string[] },
  ): Promise<string> {
    return workingTreeOf(worktreePath, options?.exclude, this.execution);
  }

  async snapshotDeliveredTree(
    worktreePath: string,
    crId: string,
    recordId: string,
    options?: { exclude?: readonly string[] },
  ): Promise<string> {
    const ref = deliveredTreeRef(crId, recordId);
    const tree = await workingTreeOf(worktreePath, options?.exclude, this.execution);
    // A ref may name a tree: reachable, so `gc` keeps it (and its blobs).
    await this.execution.client(worktreePath, SAFE_BARE).raw(['update-ref', ref, tree]);
    return tree;
  }

  async diffTrees(worktreePath: string, from: string, to: string): Promise<TreeChange[]> {
    const out = await this.execution
      .client(worktreePath, SAFE_BARE)
      .raw(['diff-tree', '-r', '-M', '--name-status', '-z', from, to]);
    return parseTreeChangesZ(out);
  }

  async treeEvidence(
    repoId: string,
    from: string,
    to: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ diff: string; changes: PathBlobChange[] }> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const context = {
      ...options,
      repository: await gitRepositoryOf(bare),
      operation: 'treeEvidence',
    };
    const read = (args: readonly string[]) =>
      this.execution.execute({
        ...context,
        cwd: bare,
        args: [...SAFE_BARE.config.flatMap((value) => ['-c', value]), ...args],
      });
    const [diffReply, rawReply] = await Promise.all([
      read(['diff', '--no-ext-diff', '--no-renames', from, to, '--']),
      read(['diff', '--raw', '--no-abbrev', '--no-renames', '-z', from, to, '--']),
    ]);
    const diff = diffReply.stdout.toString('utf8');
    const paths = parsePathBlobChangesZ(rawReply.stdout.toString('utf8'));
    const requests = paths.flatMap((change) => [
      { object: change.before ?? `${from}:${change.path}`, show: `${from}:${change.path}` },
      { object: change.after ?? `${to}:${change.path}`, show: `${to}:${change.path}` },
    ]);
    const values = await readGitBlobBatch(this.execution, bare, requests, context);
    return {
      diff,
      changes: paths.map((change, index) => ({
        path: change.path,
        before: values.at(index * 2) ?? null,
        after: values.at(index * 2 + 1) ?? null,
      })),
    };
  }

  async pathChurn(
    repoId: string,
    head: string,
    paths: readonly string[],
    since: Date,
    options: { signal?: AbortSignal } = {},
  ): Promise<{ path: string; commits90d: number }[]> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const context = { ...options, repository: await gitRepositoryOf(bare), operation: 'pathChurn' };
    return batchedPathChurn(this.execution, bare, head, paths, since, context);
  }

  async diffTreeBlobs(worktreePath: string, from: string, to: string): Promise<PathBlobChange[]> {
    const out = await this.execution
      .client(worktreePath, SAFE_BARE)
      .raw(['diff-tree', '-r', '--no-renames', '--raw', '--no-abbrev', '-z', from, to]);
    return parsePathBlobChangesZ(out);
  }

  async originMerges(worktreePath: string, limit: number): Promise<BranchMerge[]> {
    const git = this.execution.client(worktreePath, SAFE_BARE);
    const out = await git.raw([
      'rev-list',
      '--first-parent',
      '--merges',
      '--parents',
      `--max-count=${String(limit)}`,
      'HEAD',
    ]);
    const onOrigin = async (parent: string): Promise<boolean> => {
      const refs = await git.raw([
        'for-each-ref',
        '--count=1',
        '--format=%(refname)',
        `--contains=${parent}`,
        'refs/remotes/origin/',
      ]);
      return refs.trim() !== '';
    };
    const merges = await Promise.all(
      splitLines(out).map(async (line): Promise<BranchMerge | null> => {
        const [sha, firstParent, ...mergedIn] = line.trim().split(' ');
        if (sha === undefined || firstParent === undefined || mergedIn.length === 0) return null;
        const known = await Promise.all(mergedIn.map((parent) => onOrigin(parent)));
        return known.every(Boolean) ? { sha, firstParent } : null;
      }),
    );
    return merges.filter((merge): merge is BranchMerge => merge !== null);
  }

  // ── Look-only copies (codex-look-only-steps.md) ───────────────────────

  async openLookOnlyCopy(repoId: string, crId: string, copyId: string): Promise<LookOnlyCopy> {
    const root = await this.resolveRepoRoot(repoId);
    const copyPath = lookOnlyCopyPath(this.sourceRoot, root, await this.resolveCrKey(crId), copyId);
    const bare = barePath(this.sourceRoot, root);
    const start = await this.snapshotWorktree(repoId, crId);
    await rm(copyPath, { recursive: true, force: true });
    await mkdir(path.dirname(copyPath), { recursive: true });
    try {
      await this.execution
        .client(path.dirname(copyPath), SAFE_BARE)
        .raw(['init', '--quiet', copyPath]);
      // The clone's objects, read in place: the snapshot's trees are in them
      // too (a worktree writes into its clone's store). Nothing is copied.
      const info = path.join(copyPath, '.git', 'objects', 'info');
      await mkdir(info, { recursive: true });
      await writeFile(path.join(info, 'alternates'), `${path.join(bare, 'objects')}\n`);
      const git = this.execution.client(copyPath, SAFE_BARE);
      await git.raw(['update-ref', '--no-deref', 'HEAD', start.head]);
      // Every object is already there through the alternates, so nothing is
      // transferred: only the refs are written.
      await git.raw([
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        bare,
        ...COPY_REFSPECS,
      ]);
      // The working tree from the snapshot's tree, then the index from its own.
      await git.raw(['read-tree', '--reset', '-u', start.tree]);
      await git.raw(['read-tree', start.index]);
      await copyRequestFiles(await this.resolveWorktreePath(repoId, crId), copyPath);
      // Stat data for the index, so `git status` there need not hash every
      // file. A file that differs from the index is left to status to find.
      await git
        .raw(['update-index', '-q', '--refresh'])
        .catch(gitFallback(null, { op: 'openLookOnlyCopy.refresh' }));
      return { path: copyPath, start, refs: await refsDigest(git) };
    } catch (error) {
      await rm(copyPath, { recursive: true, force: true });
      throw error;
    }
  }

  async openBaseCheckout(repoId: string, crId: string, sha: string): Promise<BaseCheckout> {
    if (!BASE_SHA_RE.test(sha)) throw new Error(`openBaseCheckout: "${sha}" is not a commit id`);
    const root = await this.resolveRepoRoot(repoId);
    const dir = baseCheckoutPath(this.sourceRoot, root, await this.resolveCrKey(crId));
    const bareGit = this.execution.client(barePath(this.sourceRoot, root), SAFE_BARE);
    await this.dropBaseCheckout(bareGit, dir, crId);
    try {
      await bareGit.raw(['worktree', 'add', '--detach', ...this.ownerLock(crId), dir, sha]);
    } catch (error) {
      await this.dropBaseCheckout(bareGit, dir, crId);
      throw error;
    }
    getLogger().info({ path: dir, sha }, 'git.base_checkout.opened');
    return { path: dir, sha };
  }

  async removeBaseCheckout(repoId: string, crId: string): Promise<void> {
    const root = await this.resolveRepoRoot(repoId);
    const bare = barePath(this.sourceRoot, root);
    const dir = baseCheckoutPath(this.sourceRoot, root, await this.resolveCrKey(crId));
    if (await exists(bare)) {
      await this.dropBaseCheckout(this.execution.client(bare, SAFE_BARE), dir, crId);
      return;
    }
    await rm(dir, { recursive: true, force: true });
  }

  private async dropBaseCheckout(bareGit: SimpleGit, dir: string, crId: string): Promise<void> {
    if (await exists(dir))
      await bareGit.raw(['worktree', 'remove', '--force', '--force', dir]).catch(
        gitFallback(null, {
          op: 'dropBaseCheckout.worktree',
          changeRequestId: crId,
          expected: [/is not a working tree/i],
        }),
      );
    await rm(dir, { recursive: true, force: true });
    await bareGit
      .raw(['worktree', 'prune'])
      .catch(gitFallback(null, { op: 'dropBaseCheckout.prune', changeRequestId: crId }));
  }

  async lookOnlyCopyChanges(copy: LookOnlyCopy): Promise<LookOnlyChanges> {
    const git = this.execution.client(copy.path, SAFE_BARE);
    const now = await workingTreeOf(copy.path, undefined, this.execution);
    const paths = parseNameStatusZ(
      await git.raw(['diff', '--name-status', '--no-renames', '-z', copy.start.tree, now]),
    )
      .map((c) => c.path)
      .toSorted((a, b) => a.localeCompare(b));
    // An index that cannot be written as a tree (a conflicted merge) moved.
    const index = await git.raw(['write-tree']).then(
      (out) => out.trim(),
      gitFallback(null, {
        op: 'lookOnlyCopyChanges.index',
        expected: [/unmerged/i, /error building trees/i],
      }),
    );
    const refs = await refsDigest(git).catch(gitFallback(null, { op: 'lookOnlyCopyChanges.refs' }));
    return { paths, indexMoved: index !== copy.start.index, headMoved: refs !== copy.refs };
  }

  async removeLookOnlyCopy(copy: LookOnlyCopy): Promise<void> {
    await rm(copy.path, { recursive: true, force: true });
    // The CR's copies folder goes with its last copy; another run's copy
    // keeps it (ENOTEMPTY), and so does a race with one being opened.
    await rmdir(path.dirname(copy.path)).catch(
      gitFallback(null, { op: 'removeLookOnlyCopy.folder', expected: [/ENOTEMPTY|EEXIST/] }),
    );
  }

  async mergeInLookOnlyCopy(
    copy: LookOnlyCopy,
    ours: string,
    theirs: string,
    paths: readonly ResolvedPath[],
  ): Promise<WorktreeMerge> {
    const git = this.execution.client(copy.path, SAFE_BARE_COMMIT);
    const identity = [
      ...NO_HOOKS,
      '-c',
      `user.name=${COMMIT_USER_NAME}`,
      '-c',
      `user.email=${COMMIT_USER_EMAIL}`,
    ];
    for (const entry of paths) insideWorktree(copy.path, entry.path);
    // The copy is thrown away: its tree is put at `ours` outright, uncommitted changes and all.
    await git.raw(['reset', '--hard', '--quiet', ours]);
    let failure: Error | null = null;
    try {
      await git.raw([...identity, 'merge', '--no-ff', '--no-commit', theirs]);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    const merging = await git
      .raw(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
      .then((out) => out.trim() !== '')
      .catch(gitFallback(false, { op: 'mergeInLookOnlyCopy.mergeHead' }));
    if (!merging) {
      if (failure !== null) throw failure;
      return { merged: true, sha: ours };
    }
    for (const entry of paths) await settlePath(git, copy.path, entry);
    const unmerged = await git.raw(['diff', '--name-only', '--diff-filter=U']);
    const conflicts = unmerged.split('\n').filter((line) => line !== '');
    return conflicts.length > 0 ? { merged: false, conflicts } : { merged: true, sha: ours };
  }

  async logRange(
    repoId: string,
    from: string | null,
    to: string,
    limit: number,
  ): Promise<CommitRange> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const git = this.execution.client(bare, SAFE_BARE);
    const range = from === null ? to : `${from}..${to}`;
    const counted = await git.raw(['rev-list', '--count', range]);
    const count = Number.parseInt(counted.trim(), 10) || 0;
    if (count === 0 || limit <= 0) return { count, commits: [] };
    const out = await git.raw(['log', '-n', String(limit), '--format=%H%x09%s', range]);
    const commits = out
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const tab = line.indexOf('\t');
        return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
      });
    return { count, commits };
  }

  async mergeCheck(repoId: string, ours: string, theirs: string): Promise<MergeCheck> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    // The tree's oid on the first line; the conflicted files after it, once
    // each. A conflict exits 1 with nothing on stderr (`--no-messages`), which
    // simple-git does not treat as a failure — the output is the answer.
    const out = await this.execution
      .client(bare, SAFE_BARE)
      .raw(['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs]);
    const [, ...files] = out.split('\n').filter((line) => line !== '');
    return files.length === 0 ? { clean: true } : { clean: false, conflicts: [...new Set(files)] };
  }

  async mergeConflicts(repoId: string, ours: string, theirs: string): Promise<MergeConflicts> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const git = this.execution.client(bare, SAFE_BARE);
    // `-z`: the tree, each conflicted stage (`<mode> <oid> <stage>\t<path>`), an empty field,
    // then each message as `<n>`, its n paths, a stable type (`CONFLICT (contents)`, …) and
    // the text. diff3 markers, so each conflict carries its base. A conflict exits 1 with
    // nothing on stderr, which simple-git does not treat as a failure.
    const out = await git.raw([
      '-c',
      'merge.conflictStyle=diff3',
      'merge-tree',
      '--write-tree',
      '-z',
      ours,
      theirs,
    ]);
    const parsed = parseMergeTree(out);
    if (parsed.stages.size === 0) return { clean: true };
    const blob = async (oid: string | undefined): Promise<string | null> =>
      oid === undefined ? null : git.raw(['cat-file', 'blob', oid]);
    const files: MergeConflictFile[] = [];
    for (const conflict of classifyConflicts(parsed)) {
      const { path: file, kind } = conflict;
      const at = (p: string | null): Map<number, string> =>
        (p === null ? undefined : parsed.stages.get(p)) ?? new Map<number, string>();
      const unread = kind === 'binary' || kind === 'added_both';
      files.push({
        path: file,
        kind,
        oursPath: conflict.oursPath,
        theirsPath: conflict.theirsPath,
        base: unread ? null : await blob(at(file).get(1)),
        ours: unread ? null : await blob(at(conflict.oursPath ?? file).get(2)),
        theirs: unread ? null : await blob(at(conflict.theirsPath ?? file).get(3)),
        marked:
          kind === 'content' ? await git.raw(['cat-file', 'blob', `${parsed.tree}:${file}`]) : null,
      });
    }
    return { clean: false, files };
  }

  commitMergeResolution(
    repoId: string,
    crId: string,
    theirs: string,
    paths: readonly ResolvedPath[],
    message: string,
  ): Promise<WorktreeMerge> {
    return this.resolveWorktreePath(repoId, crId).then((wt) =>
      this.underWorktreeLock(wt, () => this.doMergeResolution(repoId, wt, theirs, paths, message)),
    );
  }

  private async doMergeResolution(
    repoId: string,
    wt: string,
    theirs: string,
    paths: readonly ResolvedPath[],
    message: string,
  ): Promise<WorktreeMerge> {
    const git = this.execution.client(wt, SAFE_BARE_COMMIT);
    const identity = [...NO_HOOKS, ...(await this.identity(repoId))];
    for (const entry of paths) insideWorktree(wt, entry.path);
    const before = await revParse(git, 'HEAD');
    // Uncommitted changes git would refuse to merge over, put aside until the merge is written.
    const aside = await setAsideTouched(git, wt, theirs);
    // A conflicted merge exits non-zero and stays in progress; one that could not start (a
    // dirty tree in the way) leaves no MERGE_HEAD, and its error is the answer.
    let failure: Error | null = null;
    try {
      await git.raw([...identity, 'merge', '--no-ff', '--no-commit', theirs]);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    const merging = await git
      .raw(['rev-parse', '-q', '--verify', 'MERGE_HEAD'])
      .then((out) => out.trim() !== '')
      .catch(gitFallback(false, { op: 'doMergeResolution.mergeHead' }));
    if (!merging) {
      await putBack(wt, aside);
      if (failure !== null) throw failure;
      // Already contains `theirs`: nothing to merge.
      return { merged: true, sha: before };
    }
    for (const entry of paths) await settlePath(git, wt, entry);
    const unmerged = await git.raw(['diff', '--name-only', '--diff-filter=U']);
    const conflicts = unmerged.split('\n').filter((line) => line !== '');
    if (conflicts.length > 0) {
      await git.raw(['merge', '--abort']);
      await putBack(wt, aside);
      return { merged: false, conflicts };
    }
    await git.raw([...identity, 'commit', '--no-edit', '-m', message]);
    const head = await revParse(git, 'HEAD');
    return { merged: true, sha: head, setAside: await carryAcross(git, wt, aside, before, head) };
  }

  async mergeIntoWorktree(
    repoId: string,
    crId: string,
    ref: string,
    message: string,
  ): Promise<WorktreeMerge> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const git = this.execution.client(wt, SAFE_BARE_COMMIT);
    // `-c`, not repo config: see COMMIT_USER_NAME. A conflicted merge prints
    // its CONFLICT lines on stdout and may resolve here, so the unmerged files
    // are what says whether it merged, not the exit.
    let failure: Error | null = null;
    try {
      await git.raw([
        ...NO_HOOKS,
        ...(await this.identity(repoId)),
        'merge',
        '--no-ff',
        '--no-edit',
        '-m',
        message,
        ref,
      ]);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    const unmerged = await git.raw(['diff', '--name-only', '--diff-filter=U']);
    const conflicts = unmerged.split('\n').filter((line) => line !== '');
    if (conflicts.length > 0) {
      await git.raw(['merge', '--abort']);
      getLogger().info({ repoId, ref, conflicts: conflicts.length }, 'git.merge.conflicted');
      return { merged: false, conflicts };
    }
    if (failure !== null) throw failure;
    const head = await git.raw(['rev-parse', 'HEAD']);
    getLogger().info({ repoId, ref, sha: head.trim() }, 'git.merge.done');
    return { merged: true, sha: head.trim() };
  }

  async fastForwardWorktree(repoId: string, crId: string, ref: string): Promise<string> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const git = this.execution.client(wt, SAFE_BARE);
    await git.raw([...NO_HOOKS, 'merge', '--ff-only', ref]);
    const raw = await git.raw(['rev-parse', 'HEAD']);
    const head = raw.trim();
    getLogger().info({ repoId, ref, sha: head }, 'git.fast_forward.done');
    return head;
  }

  async keepRef(repoId: string, ref: string, sha: string): Promise<string> {
    const existing = await this.headSha(repoId, ref);
    if (existing !== null) return existing;
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      // The empty old value: create only, never move a ref that exists.
      await this.execution.client(bare, SAFE_BARE).raw(['update-ref', ref, sha, '']);
    } catch (error) {
      const now = await this.headSha(repoId, ref);
      if (now === null) throw error;
      return now;
    }
    return sha;
  }

  async moveInWorktree(
    repoId: string,
    crId: string,
    fromRel: string,
    toRel: string,
  ): Promise<void> {
    const wt = worktreePath(
      this.sourceRoot,
      await this.resolveRepoRoot(repoId),
      await this.resolveCrKey(crId),
    );
    const git = this.execution.client(wt, SAFE_BARE);
    const from = fromRel.replace(/\/$/, '');
    const to = toRel.replace(/\/$/, '');
    // `git mv dir existing-dir` NESTS the source inside the destination. The
    // destination usually exists here (the CR create path wrote its
    // `requirements.md` there), so move the entries, then drop the husk.
    if (await exists(path.join(wt, to))) {
      const children = await readdir(path.join(wt, from));
      for (const child of children.toSorted((a, b) => a.localeCompare(b))) {
        await git.raw(['mv', '-f', `${from}/${child}`, `${to}/${child}`]);
      }
      await rm(path.join(wt, from), { recursive: true, force: true });
      return;
    }
    await mkdir(path.dirname(path.join(wt, to)), { recursive: true });
    await git.raw(['mv', from, to]);
  }

  async listFilesAtSha(repoId: string, sha: string, pathPrefix: string): Promise<string[]> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const prefix = pathPrefix.replace(/\/$/, '');
    try {
      const out = await this.execution
        .client(bare, SAFE_BARE)
        .raw(['ls-tree', '-r', '--name-only', sha, ...(prefix === '' ? [] : ['--', prefix])]);
      return out
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
    } catch (error) {
      noteGitFailure(error, { op: 'listFilesAtSha', extra: { repoId, sha, pathPrefix } });
      return [];
    }
  }

  async readFilesAtSha(
    repoId: string,
    sha: string,
    paths: readonly string[],
    options: { signal?: AbortSignal } = {},
  ) {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    const context = {
      ...options,
      repository: await gitRepositoryOf(bare),
      operation: 'readFilesAtSha',
    };
    const values = await readGitBlobBatch(
      this.execution,
      bare,
      paths.map((file) => ({ object: `${sha}:${file}`, show: `${sha}:${file}` })),
      context,
    );
    return paths.map((file, index) => ({ path: file, content: values.at(index) ?? null }));
  }

  async readFileAtSha(repoId: string, sha: string, relPath: string): Promise<string | null> {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    try {
      return await this.execution.client(bare, SAFE_BARE).raw(['show', `${sha}:${relPath}`]);
    } catch (error) {
      noteGitFailure(error, { op: 'readFileAtSha', extra: { repoId, sha, relPath } });
      return null;
    }
  }

  async searchAtSha(repoId: string, sha: string, text: string, limit: number) {
    const bare = barePath(this.sourceRoot, await this.resolveRepoRoot(repoId));
    let out: string;
    try {
      out = await this.execution
        .client(bare, SAFE_BARE)
        .raw(['grep', '-I', '-n', '-i', '-F', '--full-name', '-z', '-e', text, sha, '--']);
    } catch (error) {
      if (error instanceof Error && error.message.trim() === '') return [];
      noteGitFailure(error, { op: 'searchAtSha', extra: { repoId, sha } });
      return [];
    }
    return codeMatchesOf(out, sha, limit);
  }
}

async function rangeFiles(git: Pick<SimpleGit, 'raw'>, range: string[]): Promise<ChangedFile[]> {
  // Two reads of the same range: `--numstat` for the counts, `--name-status
  // -M` for the op letter (numstat alone cannot tell a rename from a
  // delete + add). Joined by path — a rename's path is its NEW one.
  const [numstat, nameStatus] = await Promise.all([
    git.raw(['diff', '--numstat', ...range]),
    git.raw(['diff', '--name-status', '-M', ...range]),
  ]);
  const counts = parseNumstat(numstat);
  const rows: ChangedFile[] = [];
  for (const line of nameStatus.split('\n')) {
    const parsed = parseNameStatus(line);
    if (parsed === null) continue;
    const n = counts.get(parsed.path) ?? { additions: 0, deletions: 0 };
    rows.push({
      path: parsed.path,
      op: parsed.op,
      ...n,
      ...(parsed.from !== undefined && { from: parsed.from }),
    });
  }
  return rows;
}

function codeMatchesOf(out: string, sha: string, limit: number): CodeMatch[] {
  const matches: CodeMatch[] = [];
  for (const record of out.split('\n')) {
    if (matches.length >= limit) break;
    const [name, line, ...rest] = record.split('\0');
    if (name === undefined || line === undefined || rest.length === 0) continue;
    matches.push({
      path: name.startsWith(`${sha}:`) ? name.slice(sha.length + 1) : name,
      line: Number(line),
      text: rest.join('\0'),
    });
  }
  return matches;
}

// `git merge-tree --write-tree -z`'s output: the tree, every conflicted path's stages
// (1 base, 2 ours, 3 theirs → oid), and each message's paths and stable type.
interface MergeTreeOut {
  tree: string;
  stages: Map<string, Map<number, string>>;
  messages: { paths: string[]; type: string }[];
}

function parseMergeTree(out: string): MergeTreeOut {
  const fields = out.split('\0');
  const tree = (fields[0] ?? '').trim();
  const stages = new Map<string, Map<number, string>>();
  let i = 1;
  for (; i < fields.length; i++) {
    const field = fields.at(i) ?? '';
    if (field === '') break;
    const tab = field.indexOf('\t');
    const [, oid, stage] = field.slice(0, tab).split(' ');
    const file = field.slice(tab + 1);
    if (oid === undefined || stage === undefined) continue;
    const byStage = stages.get(file) ?? new Map<number, string>();
    byStage.set(Number.parseInt(stage, 10), oid);
    stages.set(file, byStage);
  }
  const messages: MergeTreeOut['messages'] = [];
  for (i += 1; i < fields.length; ) {
    const n = Number.parseInt(fields.at(i) ?? '', 10);
    if (!Number.isFinite(n)) break;
    const paths = fields.slice(i + 1, i + 1 + n);
    const type = fields.at(i + 1 + n) ?? '';
    messages.push({ paths, type });
    i += n + 3;
  }
  return { tree, stages, messages };
}

interface ClassifiedConflict {
  path: string;
  kind: MergeConflictKind;
  oursPath: string | null;
  theirsPath: string | null;
}

const RENAME_TYPES = new Set([
  'CONFLICT (rename/rename)',
  'CONFLICT (rename/delete)',
  'CONFLICT (rename involved in collision)',
]);

// One conflict per conflicted path, a rename's paths taken together; in the order the merge
// named the paths.
function classifyConflicts({ stages, messages }: MergeTreeOut): ClassifiedConflict[] {
  const binary = new Set(
    messages.filter((m) => m.type === 'CONFLICT (binary)').flatMap((m) => m.paths),
  );
  const out: ClassifiedConflict[] = [];
  const done = new Set<string>();
  for (const message of messages) {
    if (!RENAME_TYPES.has(message.type)) continue;
    const involved = message.paths.filter((p) => stages.has(p) && !done.has(p));
    if (involved.length === 0) continue;
    const [first] = message.paths;
    const original = message.paths.find((p) => stages.get(p)?.has(1) === true) ?? first ?? '';
    const ours = message.paths.find((p) => stages.get(p)?.has(2) === true) ?? null;
    const theirs = message.paths.find((p) => stages.get(p)?.has(3) === true) ?? null;
    out.push({
      path: original,
      kind: 'rename',
      oursPath: ours === original ? null : ours,
      theirsPath: theirs === original ? null : theirs,
    });
    for (const p of message.paths) done.add(p);
  }
  const others = new Set(
    messages
      .filter(
        (m) =>
          m.type.startsWith('CONFLICT (') &&
          !RENAME_TYPES.has(m.type) &&
          !['CONFLICT (contents)', 'CONFLICT (binary)', 'CONFLICT (modify/delete)'].includes(
            m.type,
          ),
      )
      .flatMap((m) => m.paths),
  );
  for (const [file, byStage] of stages) {
    if (done.has(file)) continue;
    done.add(file);
    out.push({
      path: file,
      kind: kindOf(byStage, binary.has(file), others.has(file)),
      oursPath: null,
      theirsPath: null,
    });
  }
  return out;
}

function kindOf(byStage: Map<number, string>, binary: boolean, other: boolean): MergeConflictKind {
  const [base, ours, theirs] = [byStage.has(1), byStage.has(2), byStage.has(3)];
  if (other) return 'other';
  if (ours && theirs) {
    if (binary) return base ? 'binary' : 'added_both';
    return 'content';
  }
  if (theirs && !ours) return 'deleted_ours';
  if (ours && !theirs) return 'deleted_theirs';
  return 'other';
}

// A path a resolution names must resolve inside the worktree.
function insideWorktree(wt: string, relPath: string): string {
  const full = path.resolve(wt, relPath);
  if (full !== wt && !full.startsWith(`${wt}${path.sep}`)) {
    throw new Error(`commitMergeResolution: ${relPath} is outside the worktree`);
  }
  return full;
}

// One uncommitted change put aside for a merge: the file as the worktree held it (null: the
// worktree had deleted it).
interface AsideChange {
  readonly path: string;
  readonly content: Buffer | null;
}

function lines(out: string): string[] {
  return splitLines(out).filter((line) => line !== '');
}

// The worktree's uncommitted changes to files the merge of `theirs` writes — every file `theirs`
// changed since the merge base — read and put back to HEAD, so git merges over a clean file.
// Nothing is left staged: the merge commits none of the worktree's own changes.
async function setAsideTouched(git: SimpleGit, wt: string, theirs: string): Promise<AsideChange[]> {
  await git.raw(['reset', '-q']);
  const dirty = new Set([
    ...lines(await git.raw(['diff', '--name-only', '--no-renames', 'HEAD'])),
    ...lines(await git.raw(['ls-files', '--others', '--exclude-standard'])),
  ]);
  if (dirty.size === 0) return [];
  const touched = lines(await git.raw(['diff', '--name-only', '--no-renames', `HEAD...${theirs}`]));
  const aside: AsideChange[] = [];
  for (const file of touched.filter((p) => dirty.has(p))) {
    const full = insideWorktree(wt, file);
    const content = await readFile(full).catch(gitFallback(null, { op: 'setAsideTouched.read' }));
    aside.push({ path: file, content });
    const listed = await git.raw(['ls-tree', '--name-only', 'HEAD', '--', file]);
    await (listed.trim() === ''
      ? rm(full, { force: true })
      : git.raw(['checkout', 'HEAD', '--', file]));
  }
  return aside;
}

async function revParse(git: SimpleGit, ref: string): Promise<string> {
  const out = await git.raw(['rev-parse', ref]);
  return out.trim();
}

// The changes put aside, written back as the worktree held them.
async function putBack(wt: string, aside: readonly AsideChange[]): Promise<void> {
  for (const change of aside) {
    const full = insideWorktree(wt, change.path);
    if (change.content === null) {
      await rm(full, { force: true });
      continue;
    }
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, change.content);
  }
}

// A file's blob at `sha`; '' when it has none there.
async function blobAt(git: SimpleGit, sha: string, file: string): Promise<string> {
  const out = await git
    .raw(['rev-parse', '-q', '--verify', `${sha}:${file}`])
    .catch(gitFallback('', { op: 'blobAt' }));
  return out.trim();
}

// After the merge: each change put aside goes back when the merge left its file as it was —
// the change still applies to what it was made against; where the merge changed the file, its
// version stands. The paths whose change was replaced.
async function carryAcross(
  git: SimpleGit,
  wt: string,
  aside: readonly AsideChange[],
  before: string,
  after: string,
): Promise<string[]> {
  const replaced: string[] = [];
  for (const change of aside) {
    if ((await blobAt(git, before, change.path)) === (await blobAt(git, after, change.path))) {
      await putBack(wt, [change]);
    } else {
      replaced.push(change.path);
    }
  }
  return replaced;
}

async function settlePath(git: SimpleGit, wt: string, entry: ResolvedPath): Promise<void> {
  const full = insideWorktree(wt, entry.path);
  if ('content' in entry) {
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, entry.content, 'utf8');
    await git.raw(['add', '--', entry.path]);
    return;
  }
  if ('take' in entry) {
    const stage = entry.take === 'ours' ? '2' : '3';
    const staged = await git.raw(['ls-files', '-u', '--', entry.path]);
    const present = staged.split('\n').some((line) => line.split('\t')[0]?.split(' ')[2] === stage);
    if (present) {
      await git.raw(['checkout', `--${entry.take}`, '--', entry.path]);
      await git.raw(['add', '--', entry.path]);
      return;
    }
  }
  // Removed, or the side it takes has no such file.
  await git.raw(['rm', '-q', '-f', '--ignore-unmatch', '--', entry.path]);
  await rm(full, { force: true });
}

// `<additions>\t<deletions>\t<path>` per line; a binary file prints `-\t-`.
// A rename prints its path as `old => new` or `dir/{old => new}/rest` — the
// NEW side is what the name-status row is keyed by.
function parseNumstat(out: string): Map<string, { additions: number; deletions: number }> {
  const counts = new Map<string, { additions: number; deletions: number }>();
  for (const line of out.split('\n')) {
    const [add, del, ...rest] = line.split('\t');
    if (add === undefined || del === undefined || rest.length === 0) continue;
    const rawPath = rest.join('\t');
    counts.set(renamedTo(rawPath), {
      additions: add === '-' ? 0 : Number.parseInt(add, 10) || 0,
      deletions: del === '-' ? 0 : Number.parseInt(del, 10) || 0,
    });
  }
  return counts;
}

function renamedTo(rawPath: string): string {
  const braced = /\{([^{}]*) => ([^{}]*)\}/.exec(rawPath);
  if (braced !== null) {
    return rawPath.replace(braced[0], braced[2] ?? '').replaceAll('//', '/');
  }
  const arrow = rawPath.indexOf(' => ');
  return arrow === -1 ? rawPath : rawPath.slice(arrow + 4);
}

// `M\tpath`, `A\tpath`, `D\tpath`, `R100\told\tnew` (with -M). Copies and
// type changes read as modifications — a reader wants "changed", not git's
// full status alphabet.
function parseNameStatus(
  line: string,
): { op: ChangedFile['op']; path: string; from?: string } | null {
  const [status, first, second] = line.split('\t');
  if (status === undefined || first === undefined || status === '') return null;
  const letter = status.charAt(0);
  if (letter === 'R') {
    return second === undefined ? { op: 'R', path: first } : { op: 'R', path: second, from: first };
  }
  if (letter === 'A') return { op: 'A', path: first };
  if (letter === 'D') return { op: 'D', path: first };
  return { op: 'M', path: second ?? first };
}

async function countLines(absPath: string): Promise<number> {
  try {
    const content = await readFile(absPath, 'utf8');
    if (content === '') return 0;
    return splitLines(content).length;
  } catch (error) {
    noteGitFailure(error, { op: 'countLines', extra: { path: absPath } });
    return 0;
  }
}

async function untrackedFileDiff(absPath: string, relPath: string): Promise<string> {
  let content: string;
  try {
    content = await readFile(absPath, 'utf8');
  } catch (error) {
    noteGitFailure(error, { op: 'untrackedFileDiff', extra: { path: absPath } });
    return '';
  }
  const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n');
  const body = lines.map((l) => `+${l}`).join('\n');
  return [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${String(lines.length)} @@`,
    body,
    '',
  ].join('\n');
}

function capLines(diff: string, cap: number): FileDiff {
  const lines = diff.split('\n');
  if (lines.length <= cap) return { diff, truncated: false };
  return { diff: lines.slice(0, cap).join('\n'), truncated: true };
}

// `git status --porcelain=v1 -z` → staged / unstaged / untracked counts. Each
// entry is `XY <path>`, NUL-terminated; a rename or copy carries its source
// path as one more NUL-terminated field, skipped here.
function statusCounts(status: string): { staged: number; unstaged: number; untracked: number } {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  const fields = status.split('\0');
  for (let i = 0; i < fields.length; i++) {
    // eslint-disable-next-line security/detect-object-injection -- bounded loop index
    const entry = fields[i] ?? '';
    if (entry.length < 3) continue;
    const x = entry[0];
    const y = entry[1];
    if (x === '?' && y === '?') {
      untracked += 1;
      continue;
    }
    if (x === '!' && y === '!') continue;
    if (x !== ' ') staged += 1;
    if (y !== ' ') unstaged += 1;
    if (x === 'R' || x === 'C') i += 1;
  }
  return { staged, unstaged, untracked };
}

// The lock reason of the worktree at `wanted` (already resolved) in a
// `git worktree list --porcelain` listing: '' for a bare `locked`, null when
// that worktree is unlocked or not listed.
async function lockReasonIn(
  list: string,
  wanted: string,
  resolve: (p: string) => Promise<string>,
): Promise<string | null> {
  for (const block of list.split(/\n\n+/)) {
    const lines = block.split('\n');
    const head = lines[0] ?? '';
    if (!head.startsWith('worktree ')) continue;
    if ((await resolve(head.slice('worktree '.length))) !== wanted) continue;
    const locked = lines.find((line) => line === 'locked' || line.startsWith('locked '));
    if (locked === undefined) return null;
    return locked === 'locked' ? '' : locked.slice('locked '.length);
  }
  return null;
}

// The CR folder (`_rogo/change-requests/`): Rogo's bookkeeping, kept in its store and written into a
// worktree for the agents to read — never part of a commit (_plans/cr-lands-as-one-commit.md 1.3).
const CR_FOLDER_PREFIX = `${CHANGE_REQUESTS_DIR}/`;

function isCrFolderPath(repoPath: string): boolean {
  return repoPath === CHANGE_REQUESTS_DIR || repoPath.startsWith(CR_FOLDER_PREFIX);
}

// The index's CR folder put back to HEAD's — whatever an `add` (an agent's `add -f`, a tracked step
// record of an older change request edited in place) staged there is unstaged — then the guard: a
// staged CR-folder path left now refuses the commit.
async function keepCrFolderOutOfIndex(git: SimpleGit): Promise<void> {
  const staged = await git.raw(['diff', '--cached', '--name-only', '--', CHANGE_REQUESTS_DIR]);
  if (staged.trim() === '') return;
  await git.raw(['reset', '-q', 'HEAD', '--', CHANGE_REQUESTS_DIR]);
  const left = await git.raw(['diff', '--cached', '--name-only', '--', CHANGE_REQUESTS_DIR]);
  if (left.trim() !== '') {
    throw new Error(
      `refusing to commit Rogo's CR folder: ${splitLines(left.trim()).slice(0, 5).join(', ')}`,
    );
  }
}

// Rogo's provisioned tooling (`/rogo-verdict`) is written into every worktree
// but is never part of the change. `<bare>/info/exclude` is the one ignore
// file every worktree of the bare shares and no commit ever carries, so a
// whole-tree commit (the phase committer) cannot sweep the tooling into the
// CR branch. Idempotent: entries are added once.
async function excludeProvisionedTooling(bare: string): Promise<void> {
  const excludeFile = path.join(bare, 'info', 'exclude');
  await mkdir(path.dirname(excludeFile), { recursive: true });
  let current = '';
  try {
    current = await readFile(excludeFile, 'utf8');
  } catch (error) {
    // no exclude file yet
    noteGitFailure(error, { op: 'excludeProvisionedTooling', extra: { path: excludeFile } });
  }
  const present = new Set(current.split('\n').map((line) => line.trim()));
  // The CR folder too, anchored at the root: no whole-tree `add` stages it (1.3).
  const missing = [...PROVISIONED_TOOLING_PATHS, `/${CR_FOLDER_PREFIX}`].filter(
    (p) => !present.has(p),
  );
  if (missing.length === 0) return;
  const prefix = current.length === 0 || current.endsWith('\n') ? '' : '\n';
  await writeFile(excludeFile, `${current}${prefix}${missing.join('\n')}\n`, 'utf8');
}

// `extensions.worktreeConfig` takes away git's special case for `core.bare`.
//
// Normally a bare clone's `core.bare = true` is ignored inside its LINKED
// worktrees — that exception is the only reason `git worktree add` from a bare
// repo produces a usable checkout at all. Turning on `extensions.worktreeConfig`
// (which `createDevWorktree` does, to scope the dev's SSH `pushurl` to their own
// directory) removes it: every linked worktree of that bare then reads
// `core.bare = true` from the shared config and any command needing a work tree
// dies with `fatal: this operation must be run in a work tree`. That is
// `git status`, so it takes down the dev-worktree refresh, Rogo's own commit
// path and every read that shells out to status — for the whole repo, not just
// the dev who clicked.
//
// The documented fix is to move `core.bare` into the MAIN worktree's own file
// (`<bare>/config.worktree`), where it still marks the bare as bare and no
// linked worktree ever sees it. Idempotent, and run on every bare-clone pass so
// a repo left broken by an earlier Rogo repairs itself.
// Verified against real git, 2026-09-11.
async function keepBareFlagOutOfWorktrees(bareGit: SimpleGit): Promise<void> {
  const enabled = await bareGit
    .raw(['config', '--local', '--get', 'extensions.worktreeConfig'])
    .then((out) => out.trim() === 'true')
    .catch(gitFallback(false, { op: 'keepBareFlagOutOfWorktrees.worktreeConfig' }));
  if (!enabled) return;
  const shared = await bareGit
    .raw(['config', '--local', '--get', 'core.bare'])
    .then((out) => out.trim())
    .catch(gitFallback('', { op: 'keepBareFlagOutOfWorktrees.coreBare' }));
  if (shared === '') return;
  // Write before unsetting: between the two the repo must never stop being bare,
  // or the `--worktree` write itself has no main worktree to land in.
  await bareGit.raw(['config', '--worktree', 'core.bare', shared]);
  await bareGit.raw(['config', '--local', '--unset', 'core.bare']);
}

async function copyRequestFiles(worktree: string, copy: string): Promise<void> {
  const parent = path.join(worktree, CHANGE_REQUESTS_DIR);
  if (!(await exists(parent))) return;
  await mkdir(path.join(copy, '.git', 'info'), { recursive: true });
  await appendFile(
    path.join(copy, '.git', 'info', 'exclude'),
    `\n/${CHANGE_REQUESTS_DIR}/*/${REQUEST_FILES_DIR}/\n`,
  );
  for (const folder of await readdir(parent)) {
    const from = path.join(parent, folder, REQUEST_FILES_DIR);
    if (await exists(from))
      await copyReadOnly(from, path.join(copy, CHANGE_REQUESTS_DIR, folder, REQUEST_FILES_DIR));
  }
}

async function copyReadOnly(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) await copyReadOnly(source, target);
    if (!entry.isFile()) continue;
    await copyFile(source, target);
    await chmod(target, 0o444);
  }
}
