// Read-only checkouts of repositories at pinned commits (_plans/chats-read-code.md, 1.3): a
// detached worktree of each repository's bare clone under `<baseDir>/<id>/<repository>`, and
// nothing under that root writable. Taken out of change request intake's ReadOnlyCheckouts, the
// way GitRunCheckouts made its own for run analysis, so intake and the base conversation's
// workspace check code out the same way under their own base folder and owner.
//
// Ownership (`_docs/environments.md`, "Ownership — labels and locks, never names"): every
// checkout is locked at creation with `owner(id)` as its reason, and a removal reads that
// reason first. Ours goes; another reason is kept and logged; an unlocked checkout — one made
// before the locks — goes as it always did. A lock that cannot be read (`git worktree list`
// failed) is kept and logged too: unknown is never read as "not registered". A registration
// whose folder is already gone is forgotten only when its lock is ours. Never a bare-wide `git worktree prune`: local and
// develop share the bares, and a prune from one drops the other's registrations.
//
// The bare clones are the ones SimpleGitService keeps under SOURCE_ROOT, fetched through it
// (`ensureBareClone`: the App token is an argument, never stored).
//
// Every path is composed: from the id, refused unless it is a plain name, and the repository's
// name, made one; each is checked to sit directly under its parent.
/* eslint-disable security/detect-non-literal-fs-filename */

import { chmod, lstat, lutimes, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

import type { Logger } from 'pino';
import { barePath } from '../../../change-requests/core/domain/worktree-layout.js';
import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../core/domain/types.js';
import type { GitRawExecution } from '../../core/ports/GitRawExecution.port.js';
import type { IGitService } from '../../core/ports/GitService.port.js';
import { processGitExecution } from './GitExecution.js';
import { fsFallback, gitErrorForLog, gitFallback } from './git-failure.js';
import { SAFE_BARE } from './safe-bare.js';

// The checkout is made with the repository's hooks off, as Rogo's own commits
// are (SimpleGitService's NO_HOOKS): a tree that is only read has no business
// running its `post-checkout`, which would run before it is made read-only.
// Its symlinks are checked out as plain files holding their target, so no path
// under the root leads out of it. simple-git refuses `core.hooksPath` unless
// the instance opts in; the opt-in sets nothing.
const CHECKOUT = {
  config: [...SAFE_BARE.config, 'core.hooksPath=/dev/null', 'core.symlinks=false'],
  unsafe: { allowUnsafeHooksPath: true },
};

// A plain name, as a uuid is; anything else is refused before it reaches a path.
const CHECKOUT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
// A pin reaches git as a revision argument, so it is a full commit id and
// nothing else (sha-1 or sha-256).
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// A branch name reaches git under `refs/heads/` or `refs/remotes/origin/`: plain
// segments, never a parent, never an option.
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}(?<![./])$/;
const NAME_LENGTH = 100;

export interface WorktreePin {
  repositoryId: string;
  sha: string;
  // A second revision of one repository checked out beside its ordinary checkout.
  checkoutKey?: string;
}

export interface BranchPin {
  sha: string;
  // The branch the sha was read from: the one asked for, the fallback or the default.
  branch: string;
  // A branch was asked for and another one was used.
  fellBack: boolean;
}

export interface WorktreeDir {
  repositoryId: string;
  checkoutKey?: string;
  // The folder's name under the root: the repository's name, made safe for a
  // path and unique among the id's repositories.
  name: string;
  path: string;
}

export interface ReadOnlyWorktreesOptions {
  execution?: GitRawExecution;
  // Absolute; e.g. `$DATA_DIR/worktrees/conversations`. One folder per id under it.
  baseDir: string;
  // The lock reason of an id's checkouts, e.g. `rogo:<stack>:conversation:<id>`.
  owner: (id: string) => string;
  // Where a repository's bare clone is: `<sourceRoot>/<clone root>.git`.
  sourceRoot: string;
  resolveRepoRoot: (repositoryId: string) => Promise<string>;
  git: Pick<IGitService, 'ensureBareClone' | 'headSha'>;
  repositories: Pick<IRepositoryService, 'findById'>;
  logger?: Pick<Logger, 'warn'>;
}

export interface PrepareOptions<T> {
  // Names under the root that are left as they are (and that no repository's folder may take).
  keep?: readonly string[];
  // Run in the chain while the root is writable, after the checkouts; its result is returned.
  inside?: (root: string) => Promise<T>;
}

export interface PreparedWorktrees<T> {
  root: string;
  // In the order the pins were given.
  dirs: WorktreeDir[];
  inside: T | undefined;
}

interface Planned {
  pin: WorktreePin;
  repo: Repository;
  dir: WorktreeDir;
}

export class ReadOnlyWorktrees {
  // One prepare or release of an id at a time: a session parking while it
  // reopens must not remove what is being made.
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(private readonly options: ReadOnlyWorktreesOptions) {}

  private get execution(): GitRawExecution {
    return this.options.execution ?? processGitExecution;
  }

  private get base(): string {
    return path.resolve(this.options.baseDir);
  }

  private get logger(): Pick<Logger, 'warn'> {
    return this.options.logger ?? getLogger();
  }

  // The repository fetched once, then the sha of `branch` — Rogo's own branch in
  // the bare first, then origin's — or of `fallback` on origin, or of the default
  // branch on origin. The bare's own copy of a fallback or the default can be
  // stale, so neither is read from it. Throws when none resolves.
  async pinBranch(repositoryId: string, branch?: string, fallback?: string): Promise<BranchPin> {
    for (const name of [branch, fallback]) {
      if (name !== undefined && !BRANCH.test(name)) {
        throw new Error(`"${name}" is not a branch name`);
      }
    }
    const repo = await this.repository(repositoryId);
    await this.options.git.ensureBareClone(repo.id, repo.repoUrl);
    const tries: { ref: string; name: string }[] = [
      ...(branch === undefined
        ? []
        : [
            { ref: `refs/heads/${branch}`, name: branch },
            { ref: `refs/remotes/origin/${branch}`, name: branch },
          ]),
      ...(fallback === undefined
        ? []
        : [{ ref: `refs/remotes/origin/${fallback}`, name: fallback }]),
      { ref: `refs/remotes/origin/${repo.defaultBranch}`, name: repo.defaultBranch },
    ];
    for (const { ref, name } of tries) {
      const sha = await this.options.git.headSha(repo.id, ref);
      if (sha !== null) {
        return { sha, branch: name, fellBack: branch !== undefined && name !== branch };
      }
    }
    const asked = [branch, fallback, repo.defaultBranch].filter((n) => n !== undefined);
    throw new Error(`${repo.name}: none of ${asked.join(', ')} resolves`);
  }

  // A detached checkout per pin at its commit, none of it writable, and nothing
  // else under the root but `keep`: a checkout at another commit is made again,
  // one of a repository not given is removed, a folder already at its pin stays.
  // Then `inside(root)` while the root is writable; the root is locked again
  // whatever happens. All of it in the id's chain.
  async prepare<T = undefined>(
    id: string,
    pins: readonly WorktreePin[],
    opts: PrepareOptions<T> = {},
  ): Promise<PreparedWorktrees<T>> {
    // Nothing awaited before the chain is entered: an async function runs
    // synchronously up to its first await, so the enqueue is in call order.
    const root = this.rootOf(id);
    const keep = new Set(opts.keep);
    const owner = this.options.owner(id);
    return this.serial(id, async () => {
      const planned = await this.plan(root, pins, keep);
      await mkdir(root, { recursive: true });
      await chmodOne(root, writable);
      let inside: T | undefined;
      try {
        const names = new Set([...planned.map((p) => p.dir.name), ...keep]);
        for (const entry of await entriesOf(root)) {
          if (!names.has(entry)) await this.removeEntry(path.join(root, entry), owner);
        }
        for (const p of planned) await this.checkOut(p, owner);
        if (opts.inside !== undefined) inside = await opts.inside(root);
      } finally {
        await chmodOne(root, readOnly);
      }
      return { root, dirs: planned.map((p) => p.dir), inside };
    });
  }

  // Removes the root and every checkout of ours under it. Nothing prepared is a
  // no-op. Enters the chain synchronously: a caller that does not await is
  // still ordered after the prepare before it.
  async release(id: string): Promise<void> {
    // Nothing awaited before the chain is entered: an async function runs
    // synchronously up to its first await, so the enqueue is in call order.
    const root = this.rootOf(id);
    const owner = this.options.owner(id);
    return this.serial(id, () => this.removeRoot(root, owner));
  }

  heartbeat(id: string, intervalMs: number): () => void {
    const root = this.rootOf(id);
    const timer = setInterval(() => {
      const now = new Date();
      void lutimes(root, now, now).catch(fsFallback(undefined, { op: 'heartbeat', path: root }));
    }, intervalMs);
    timer.unref();
    return () => {
      clearInterval(timer);
    };
  }

  async releaseIdle(id: string, cutoffMs: number): Promise<void> {
    const root = this.rootOf(id);
    const owner = this.options.owner(id);
    await this.serial(id, async () => {
      const idle = async () => {
        const stat = await lstat(root).catch(
          fsFallback(null, { op: 'releaseIdle.stat', path: root }),
        );
        return stat?.isDirectory() && stat.mtimeMs < cutoffMs;
      };
      if (!(await idle())) return;
      const entries = await entriesOf(root);
      const [name] = entries;
      if (entries.length !== 1 || !name) return;
      const dir = childOf(root, name);
      const stat = await lstat(dir).catch(fsFallback(null, { op: 'releaseIdle.entry', path: dir }));
      if (!stat?.isDirectory()) return;
      const bare = await commonDir(dir, this.execution);
      if (bare === null) return;
      const registration = await registrationOf(bare, dir, this.execution).catch(
        gitFallback(null, { op: 'releaseIdle.registration' }),
      );
      if (registration?.locked !== owner || !(await idle())) return;
      await this.removeRoot(root, owner, true);
    });
  }

  // One run per id at a time, in call order. Enqueued synchronously.
  serial<T>(id: string, run: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(id) ?? Promise.resolve();
    const next = previous.then(run, run);
    const settled = next.then(
      () => {
        /* the tail only orders the next run */
      },
      () => {
        /* silent-catch-ok: the caller sees the failure through `next` */
      },
    );
    this.chains.set(id, settled);
    void settled.then(() => {
      if (this.chains.get(id) === settled) this.chains.delete(id);
    });
    return next;
  }

  // The ids with a folder under the base — only names this engine could have
  // made. For intake's folder sweep alone.
  async ids(): Promise<string[]> {
    const entries = await entriesOf(this.base);
    return entries.filter((entry) => CHECKOUT_ID.test(entry));
  }

  private rootOf(id: string): string {
    if (!CHECKOUT_ID.test(id)) throw new Error(`"${id}" is not a checkout id`);
    return childOf(this.base, id);
  }

  private async bareOf(repositoryId: string): Promise<string> {
    return barePath(this.options.sourceRoot, await this.options.resolveRepoRoot(repositoryId));
  }

  private async repository(repositoryId: string): Promise<Repository> {
    const repo = await this.options.repositories.findById(repositoryId);
    if (repo === null) throw new Error(`no repository ${repositoryId}`);
    return repo;
  }

  // Each pin's folder: the repository's name, or, when two of the id's
  // repositories share one, the name and the start of the id.
  private async plan(
    root: string,
    pins: readonly WorktreePin[],
    keep: ReadonlySet<string>,
  ): Promise<Planned[]> {
    const rows: { pin: WorktreePin; repo: Repository; name: string }[] = [];
    for (const pin of pins) {
      assertCommit(pin.sha);
      if (pin.checkoutKey !== undefined && !CHECKOUT_ID.test(pin.checkoutKey)) {
        throw new Error(`"${pin.checkoutKey}" is not a checkout key`);
      }
      if (
        rows.some(
          (r) => r.pin.repositoryId === pin.repositoryId && r.pin.checkoutKey === pin.checkoutKey,
        )
      ) {
        throw new Error(
          `repository ${pin.repositoryId} checkout ${pin.checkoutKey ?? 'default'} is pinned twice`,
        );
      }
      const repo = await this.repository(pin.repositoryId);
      rows.push({
        pin,
        repo,
        name: folderName(
          pin.checkoutKey === undefined ? repo.name : `${repo.name}-${pin.checkoutKey}`,
        ),
      });
    }
    const shared = (name: string): boolean => rows.filter((r) => r.name === name).length > 1;
    const planned = rows.map(({ pin, repo, name }) => {
      const unique = shared(name) ? folderName(`${name}-${pin.repositoryId.slice(0, 8)}`) : name;
      const dir = {
        repositoryId: pin.repositoryId,
        ...(pin.checkoutKey !== undefined && { checkoutKey: pin.checkoutKey }),
        name: unique,
        path: childOf(root, unique),
      };
      return { pin, repo, dir };
    });
    const taken = planned.find((p) => keep.has(p.dir.name));
    if (taken !== undefined) {
      throw new Error(`a repository's folder would be ${taken.dir.name}, which is kept`);
    }
    if (new Set(planned.map((p) => p.dir.name)).size !== planned.length) {
      throw new Error(`two repositories of ${path.basename(root)} share a folder name`);
    }
    return planned;
  }

  private async checkOut({ pin, repo, dir }: Planned, owner: string): Promise<void> {
    if ((await checkedOutAt(dir.path, this.execution)) === pin.sha) {
      // Locked again: a run stopped between the checkout and the lock left it open.
      await chmodTree(dir.path, readOnly);
      return;
    }
    if (!(await this.removeEntry(dir.path, owner))) {
      throw new Error(
        `${dir.path} is locked by another owner, or its lock could not be read; it is kept`,
      );
    }
    const bare = await this.bareOf(repo.id);
    // Fetched only when the clone cannot answer: the pin was read off it.
    if (!(await exists(bare)) || !(await hasCommit(bare, pin.sha, this.execution))) {
      await this.options.git.ensureBareClone(repo.id, repo.repoUrl);
    }
    // A registration of ours whose folder went (removed by hand, a run stopped
    // midway) is locked, and `--force` once does not take a locked path back.
    await forgetGoneOwned(bare, owner);
    // `--force` takes the path back from an unlocked checkout its bare still
    // lists although its folder is gone.
    await this.execution
      .client(bare, CHECKOUT)
      .raw([
        'worktree',
        'add',
        '--lock',
        '--reason',
        owner,
        '--force',
        '--detach',
        dir.path,
        pin.sha,
      ]);
    await chmodTree(dir.path, readOnly);
  }

  // The root and every checkout under it; a checkout another owner locked is
  // kept, and so is the root around it.
  private async removeRoot(root: string, owner: string, requireOwner = false): Promise<void> {
    const st = await lstat(root).catch(fsFallback(null, { op: 'removeRoot.lstat', path: root }));
    if (st === null) return;
    if (!st.isDirectory()) {
      if (requireOwner) return;
      await rm(root, { force: true });
      return;
    }
    await chmodOne(root, writable);
    let kept = false;
    for (const entry of await entriesOf(root)) {
      if (!(await this.removeEntry(path.join(root, entry), owner, requireOwner))) kept = true;
    }
    if (kept) {
      await chmodOne(root, readOnly);
      return;
    }
    await rm(root, { recursive: true, force: true });
  }

  // A checkout and its registration in its bare, or anything else found where
  // one does not belong; false when it is a checkout locked by another owner,
  // or one whose bare could not list its worktrees — both left untouched. Write
  // permission comes back first: nothing in a read-only folder can be removed.
  private async removeEntry(entry: string, owner: string, requireOwner = false): Promise<boolean> {
    const st = await lstat(entry).catch(fsFallback(null, { op: 'removeEntry.lstat', path: entry }));
    if (st === null) return true;
    if (!st.isDirectory()) {
      if (requireOwner) return false;
      await rm(entry, { force: true });
      return true;
    }
    const bare = await commonDir(entry, this.execution);
    let lock: { locked: string | null } | null = null;
    try {
      if (bare !== null) lock = await registrationOf(bare, entry, this.execution);
    } catch (error) {
      // Unknown is not "not registered": another owner's checkout would be rm -rf'd.
      this.logger.warn(
        { path: entry, bare, owner, err: gitErrorForLog(error) },
        'git.worktree.removal_refused',
      );
      return false;
    }
    if (lock !== null && lock.locked !== null && lock.locked !== owner) {
      this.logger.warn(
        { path: entry, lockReason: lock.locked, owner },
        'git.worktree.foreign_lock_kept',
      );
      return false;
    }
    if (requireOwner && lock?.locked !== owner) return false;
    await chmodTree(entry, writable);
    if (bare !== null && lock !== null) {
      // A locked worktree needs `--force` twice; an unlocked one (made before
      // the locks) goes as it did.
      const force = lock.locked === null ? ['--force'] : ['--force', '--force'];
      await this.execution
        .client(bare, SAFE_BARE)
        .raw(['worktree', 'remove', ...force, entry])
        // Removed below by hand; a registration of ours left behind is forgotten next.
        .catch(
          gitFallback(undefined, { op: 'removeEntry.worktreeRemove', extra: { path: entry } }),
        );
    }
    await rm(entry, { recursive: true, force: true });
    if (bare !== null) await forgetGoneOwned(bare, owner);
    return true;
  }
}

function assertCommit(sha: string): void {
  if (!COMMIT_ID.test(sha)) throw new Error(`"${sha}" is not a commit id`);
}

// Letters, digits, `.`, `_` and `-`; a run of anything else is one `-`, and
// leading dots and dashes go, so `..` or `../x` can never name a parent.
function folderName(name: string): string {
  const safe = name
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, NAME_LENGTH);
  if (safe === '') throw new Error(`"${name}" makes no folder name`);
  return safe;
}

// `name` as a folder directly under `parent`, or refused.
function childOf(parent: string, name: string): string {
  const full = path.resolve(parent, name);
  if (path.dirname(full) !== path.resolve(parent) || path.basename(full) !== name) {
    throw new Error(`"${name}" is not a folder of ${parent}`);
  }
  return full;
}

const readOnly = (mode: number): number => mode & ~0o222;
const writable = (mode: number): number => mode | 0o200;

async function chmodOne(entry: string, change: (mode: number) => number): Promise<void> {
  const st = await lstat(entry);
  await chmod(entry, change(st.mode & 0o7777));
}

// `entry` and everything under it. A symlink is left alone: chmod follows it,
// and one pointing out of the tree would change what it points at.
async function chmodTree(entry: string, change: (mode: number) => number): Promise<void> {
  const st = await lstat(entry);
  if (st.isSymbolicLink()) return;
  await chmod(entry, change(st.mode & 0o7777));
  if (!st.isDirectory()) return;
  const children = await readdir(entry);
  await Promise.all(children.map((child) => chmodTree(path.join(entry, child), change)));
}

// The worktrees `git worktree list --porcelain` reports, each with its lock
// reason: null when unlocked, '' when locked without one.
function worktreeLocks(list: string): { path: string; locked: string | null }[] {
  const out: { path: string; locked: string | null }[] = [];
  for (const block of list.split(/\n\n+/)) {
    const lines = block.split('\n');
    const head = lines[0] ?? '';
    if (!head.startsWith('worktree ')) continue;
    const locked = lines.find((line) => line === 'locked' || line.startsWith('locked '));
    out.push({
      path: head.slice('worktree '.length),
      locked: locked === undefined ? null : locked.slice('locked'.length).trimStart(),
    });
  }
  return out;
}

// How the bare lists `dir`: its lock reason, or null when it does not list it.
// A failed `git worktree list` throws: what the bare lists is then unknown, and
// unknown must never read as "not registered" (run-logging 10.1). Paths compare
// after symlinks resolve — git reports them resolved (macOS `/var` →
// `/private/var`).
async function registrationOf(
  bare: string,
  dir: string,
  execution: GitRawExecution,
): Promise<{ locked: string | null } | null> {
  const list = await execution.client(bare, SAFE_BARE).raw(['worktree', 'list', '--porcelain']);
  const wanted = await realpath(dir).catch(
    fsFallback(path.resolve(dir), { op: 'registrationOf.realpath', path: dir }),
  );
  for (const entry of worktreeLocks(list)) {
    const listed = await realpath(entry.path).catch(
      fsFallback(entry.path, { op: 'registrationOf.realpathListed', path: entry.path }),
    );
    if (listed === wanted) return { locked: entry.locked };
  }
  return null;
}

// Each registration in the bare whose folder is gone and whose lock reads
// exactly `owner`: its admin folder under `<bare>/worktrees/` is removed. Any
// other — another owner's, unlocked, or one whose folder is there — is left.
async function forgetGoneOwned(bare: string, owner: string): Promise<void> {
  const admin = path.join(bare, 'worktrees');
  for (const name of await entriesOf(admin)) {
    const dir = path.join(admin, name);
    const lockedFile = path.join(dir, 'locked');
    const reason = await readFile(lockedFile, 'utf8').catch(
      fsFallback(null, { op: 'forgetGoneOwned.locked', path: lockedFile }),
    );
    if (reason?.trim() !== owner) continue;
    const gitdirFile = path.join(dir, 'gitdir');
    const gitdir = await readFile(gitdirFile, 'utf8').catch(
      fsFallback(null, { op: 'forgetGoneOwned.gitdir', path: gitdirFile }),
    );
    if (gitdir === null || gitdir.trim() === '') continue;
    // Absolute as git writes it; relative (`worktree.useRelativePaths`) to the admin folder.
    if (await exists(path.dirname(path.resolve(dir, gitdir.trim())))) continue;
    await rm(dir, { recursive: true, force: true });
  }
}

// A linked worktree has a `.git` FILE. Checked before git runs in a folder:
// git run where there is none looks for a repository in every folder above.
async function isCheckout(dir: string): Promise<boolean> {
  const dotGit = path.join(dir, '.git');
  const marker = await lstat(dotGit).catch(fsFallback(null, { op: 'isCheckout', path: dotGit }));
  return marker?.isFile() === true;
}

async function checkedOutAt(dir: string, execution: GitRawExecution): Promise<string | null> {
  if (!(await isCheckout(dir))) return null;
  return execution
    .client(dir, SAFE_BARE)
    .raw(['rev-parse', '--verify', 'HEAD'])
    .then((out) => out.trim())
    .catch(gitFallback(null, { op: 'checkedOutAt', extra: { path: dir } }));
}

// The bare clone a checkout belongs to.
async function commonDir(dir: string, execution: GitRawExecution): Promise<string | null> {
  if (!(await isCheckout(dir))) return null;
  const out = await execution
    .client(dir, SAFE_BARE)
    .raw(['rev-parse', '--path-format=absolute', '--git-common-dir'])
    .catch(gitFallback('', { op: 'commonDir', extra: { path: dir } }));
  const bare = out.trim();
  return bare === '' || !(await exists(bare)) ? null : bare;
}

async function hasCommit(bare: string, sha: string, execution: GitRawExecution): Promise<boolean> {
  return execution
    .client(bare, SAFE_BARE)
    .raw(['cat-file', '-e', `${sha}^{commit}`])
    .then(() => true)
    .catch(gitFallback(false, { op: 'hasCommit', extra: { bare, sha } }));
}

async function exists(p: string): Promise<boolean> {
  return (await lstat(p).catch(fsFallback(null, { op: 'exists', path: p }))) !== null;
}

async function entriesOf(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
