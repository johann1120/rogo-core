// RunCheckouts over the repositories' bare clones (_plans/cr-retro/run-analysis-service.md, 6.2):
// a neutral checkout class with a base folder of its own, `$DATA_DIR/worktrees/run-analysis/`.
// Intake's checkouts, their port and their sweep are untouched. Each analysis's fetched bundles
// are kept under `refs/rogo/run-analysis/<id>/<n>` while it runs, and removed with it. It is also
// the clones' commit log (RepositoryLog, top-improvements-tool 2.4): the same bare clones, read only.

/* eslint-disable security/detect-non-literal-fs-filename -- paths under this class's own base */

import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { errorMessage, splitLines } from '@rogo/api-schemas/primitives';
import { barePath } from '../../../../change-requests/core/domain/worktree-layout.js';
import type {
  LookOnlyChanges,
  LookOnlyCopy,
  LookOnlyCopyAccess,
} from '../../../../models/core/domain/subscriptions/look-only-copy.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../../shared/infrastructure/git/GitExecution.js';
import {
  fsFallback,
  gitFallback,
  noteGitFailure,
} from '../../../../shared/infrastructure/git/git-failure.js';
import { SAFE_BARE } from '../../../../shared/infrastructure/git/safe-bare.js';
import type {
  RepositoryCommit,
  RepositoryLog,
  RepositoryLogRange,
} from '../../../core/run-analysis/ports/RepositoryLog.port.js';
import type {
  CheckoutPlan,
  PreparedCheckout,
  PreparedRunCheckouts,
  RunCheckouts,
} from '../../../core/run-analysis/ports/RunCheckouts.port.js';

const CHECKOUT = {
  config: [...SAFE_BARE.config, 'core.hooksPath=/dev/null', 'core.symlinks=false'],
  unsafe: { allowUnsafeHooksPath: true },
};
const ANALYSIS_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const COPIES = '.look-only';

export interface GitRunCheckoutsOptions {
  execution?: GitExecutionClient;
  dataDir: string;
  sourceRoot: string;
  resolveRepoRoot: (repositoryId: string) => Promise<string>;
}

// One field separator and one record start a commit's header line cannot hold.
const FIELD = '\u001F';
const RECORD = '\u001E';
const SHA = /^[0-9a-f]{4,64}$/i;

export class GitRunCheckouts implements RunCheckouts, RepositoryLog {
  // What each analysis prepared, for its look-only copies: the copy is made in the process that
  // prepared it, the worker running the analysis.
  private readonly prepared = new Map<string, PreparedCheckout[]>();

  constructor(private readonly options: GitRunCheckoutsOptions) {}

  private get execution(): GitExecutionClient {
    return this.options.execution ?? processGitExecution;
  }

  private get base(): string {
    return path.resolve(this.options.dataDir, 'worktrees', 'run-analysis');
  }

  async prepare(analysisId: string, plans: readonly CheckoutPlan[]): Promise<PreparedRunCheckouts> {
    const root = this.rootOf(analysisId);
    await removeTree(root, this.bareOfDir, this.execution);
    await mkdir(root, { recursive: true });
    const dirs: PreparedCheckout[] = [];
    for (const plan of plans) dirs.push(await this.checkOut(analysisId, root, plan));
    await chmod(root, 0o555);
    this.prepared.set(analysisId, dirs);
    return { root, dirs };
  }

  async release(analysisId: string): Promise<void> {
    const root = this.rootOf(analysisId);
    const dirs = this.prepared.get(analysisId) ?? [];
    this.prepared.delete(analysisId);
    await removeTree(root, this.bareOfDir, this.execution);
    const repositoryIds = new Set(dirs.map((d) => d.repositoryId));
    for (const repositoryId of repositoryIds) await this.dropRefs(repositoryId, analysisId);
  }

  lookOnlyCopy(analysisId: string): LookOnlyCopyAccess {
    return {
      open: () => this.openCopy(analysisId),
      changes: (copy) => this.copyChanges(analysisId, copy),
      remove: (copy) => removeTree(copy.path, this.bareOfDir, this.execution),
    };
  }

  async files(repositoryId: string, sha: string): Promise<ReadonlySet<string> | null> {
    const git = this.execution.client(await this.bareOf(repositoryId), SAFE_BARE);
    try {
      const out = await git.raw(['ls-tree', '-r', '--name-only', sha]);
      return new Set(out.split('\n').filter((line) => line !== ''));
    } catch (error) {
      // A sha the clone does not have: quiet. A lock, a permission or a corrupt object: logged.
      noteGitFailure(error, { op: 'runCheckouts.files', extra: { repositoryId, sha } });
      return null;
    }
  }

  async diff(
    repositoryId: string,
    range: { fromSha?: string; toSha: string; path?: string },
  ): Promise<string> {
    const git = this.execution.client(await this.bareOf(repositoryId), SAFE_BARE);
    const from = range.fromSha ?? `${range.toSha}^`;
    return git.raw([
      'diff',
      from,
      range.toSha,
      ...(range.path === undefined ? [] : ['--', range.path]),
    ]);
  }

  async log(repositoryId: string, range: RepositoryLogRange): Promise<RepositoryCommit[] | null> {
    const { fromSha, toSha } = range;
    if ([fromSha, toSha].some((sha) => sha !== undefined && !SHA.test(sha))) return null;
    try {
      const git = this.execution.client(await this.bareOf(repositoryId), SAFE_BARE);
      for (const sha of [fromSha, toSha]) {
        if (sha === undefined) continue;
        // A sha the clone does not have answers null: "could not look".
        await git.raw(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
      }
      const to = toSha ?? 'HEAD';
      const limit = Math.max(1, Math.trunc(range.limit));
      const out = await git.raw([
        'log',
        `--max-count=${String(limit)}`,
        `--format=${RECORD}%H${FIELD}%cI${FIELD}%s`,
        '--name-only',
        fromSha === undefined ? to : `${fromSha}..${to}`,
        '--',
        ...(range.paths ?? []),
      ]);
      return parseLog(out);
    } catch (error) {
      noteGitFailure(error, { op: 'runCheckouts.log', extra: { repositoryId, fromSha, toSha } });
      return null;
    }
  }

  async sweep(openAnalysisIds: readonly string[]): Promise<string[]> {
    const open = new Set(openAnalysisIds);
    const removed: string[] = [];
    const entries = await readdir(this.base).catch(
      fsFallback([] as string[], { op: 'runCheckouts.sweep.readdir', path: this.base }),
    );
    for (const entry of entries) {
      const id = entry.endsWith(COPIES) ? entry.slice(0, -COPIES.length) : entry;
      if (open.has(id) || !ANALYSIS_ID.test(id)) continue;
      await removeTree(path.join(this.base, entry), this.bareOfDir, this.execution);
      if (!entry.endsWith(COPIES)) removed.push(id);
    }
    return removed;
  }

  // ── one repository ──

  private async checkOut(
    analysisId: string,
    root: string,
    plan: CheckoutPlan,
  ): Promise<PreparedCheckout> {
    if (!FOLDER.test(plan.name)) throw new Error(`"${plan.name}" is not a checkout folder name`);
    const dir = path.join(root, plan.name);
    const out: PreparedCheckout = {
      repositoryId: plan.repositoryId,
      name: plan.name,
      path: dir,
      head: plan.head,
      problem: null,
    };
    const bare = await this.bareOf(plan.repositoryId);
    try {
      await this.fetchBundles(bare, analysisId, plan.bundles);
      if (plan.head === null) return out;
      await this.execution
        .client(bare, CHECKOUT)
        .raw(['worktree', 'add', '--force', '--detach', dir, plan.head]);
      await chmodTree(dir, (mode) => mode & ~0o222);
    } catch (error) {
      await mkdir(dir, { recursive: true });
      return { ...out, problem: errorMessage(error) };
    }
    return out;
  }

  // Each bundle's tip under a ref of this analysis, so its commits stay reachable while it runs.
  private async fetchBundles(
    bare: string,
    analysisId: string,
    bundles: readonly Uint8Array[],
  ): Promise<void> {
    if (bundles.length === 0) return;
    const git = this.execution.client(bare, SAFE_BARE);
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'run-analysis-'));
    try {
      for (const [n, bundle] of bundles.entries()) {
        const file = path.join(tmp, `${String(n)}.bundle`);
        await writeFile(file, bundle);
        const heads = await git.raw(['bundle', 'list-heads', file]);
        const ref = splitLines(heads.trim()).at(0)?.split(' ').at(1);
        if (ref === undefined) continue;
        await git.raw([
          'fetch',
          '--quiet',
          file,
          `+${ref}:refs/rogo/run-analysis/${analysisId}/${String(n)}`,
        ]);
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  private async dropRefs(repositoryId: string, analysisId: string): Promise<void> {
    const git = this.execution.client(await this.bareOf(repositoryId), SAFE_BARE);
    const refs = await git
      .raw(['for-each-ref', '--format=%(refname)', `refs/rogo/run-analysis/${analysisId}/`])
      .catch(gitFallback('', { op: 'runCheckouts.dropRefs.list', extra: { repositoryId } }));
    for (const ref of refs.split('\n').filter((line) => line !== '')) {
      // Already gone reads as absent and stays quiet.
      await git
        .raw(['update-ref', '-d', ref])
        .catch(gitFallback(undefined, { op: 'runCheckouts.dropRefs.delete', extra: { ref } }));
    }
  }

  // ── the look-only copy ──

  private async openCopy(analysisId: string): Promise<LookOnlyCopy> {
    const copyRoot = path.join(this.base, `${analysisId}${COPIES}`, randomUUID());
    await mkdir(copyRoot, { recursive: true });
    for (const dir of this.prepared.get(analysisId) ?? []) {
      const target = path.join(copyRoot, dir.name);
      if (dir.head === null || dir.problem !== null) {
        await mkdir(target, { recursive: true });
        continue;
      }
      const bare = await this.bareOf(dir.repositoryId);
      await this.execution
        .client(bare, CHECKOUT)
        .raw(['worktree', 'add', '--force', '--detach', target, dir.head]);
    }
    return { path: copyRoot, start: { head: '', tree: '', index: '' }, refs: '' };
  }

  private async copyChanges(analysisId: string, copy: LookOnlyCopy): Promise<LookOnlyChanges> {
    const paths: string[] = [];
    let headMoved = false;
    for (const dir of this.prepared.get(analysisId) ?? []) {
      if (dir.head === null || dir.problem !== null) continue;
      const git = this.execution.client(path.join(copy.path, dir.name), CHECKOUT);
      const status = await git.raw(['status', '--porcelain=v1', '-uall']);
      for (const line of status.split('\n').filter((l) => l.trim() !== '')) {
        paths.push(`${dir.name}/${line.slice(3)}`);
      }
      const rawHead = await git.raw(['rev-parse', 'HEAD']);
      const head = rawHead.trim();
      headMoved ||= head !== dir.head;
    }
    return { paths: paths.toSorted((a, b) => a.localeCompare(b)), indexMoved: false, headMoved };
  }

  // ── paths ──

  private rootOf(analysisId: string): string {
    if (!ANALYSIS_ID.test(analysisId)) throw new Error(`"${analysisId}" is not an analysis id`);
    return path.join(this.base, analysisId);
  }

  private async bareOf(repositoryId: string): Promise<string> {
    return barePath(this.options.sourceRoot, await this.options.resolveRepoRoot(repositoryId));
  }

  // The bare clone a linked worktree belongs to, from its `.git` file; null for anything else.
  private readonly bareOfDir = async (dir: string): Promise<string | null> => {
    const dotGit = path.join(dir, '.git');
    const marker = await lstat(dotGit).catch(
      fsFallback(null, { op: 'runCheckouts.bareOfDir.lstat', path: dotGit }),
    );
    if (marker?.isFile() !== true) return null;
    const common = await this.execution
      .client(dir, SAFE_BARE)
      .raw(['rev-parse', '--git-common-dir'])
      .catch(gitFallback(null, { op: 'runCheckouts.bareOfDir', extra: { path: dir } }));
    return common === null ? null : path.resolve(dir, common.trim());
  };
}

// `git log`'s records: a header line (sha, committer date, subject), then the paths it changed.
function parseLog(out: string): RepositoryCommit[] {
  return out
    .split(RECORD)
    .filter((chunk) => chunk.trim() !== '')
    .map((chunk) => {
      const [header = '', ...rest] = splitLines(chunk);
      const [sha = '', at = '', subject = ''] = header.split(FIELD);
      return {
        sha,
        at: new Date(at),
        subject,
        paths: rest.map((line) => line.trim()).filter((line) => line !== ''),
      };
    });
}

async function chmodTree(entry: string, change: (mode: number) => number): Promise<void> {
  const st = await lstat(entry);
  if (st.isSymbolicLink()) return;
  await chmod(entry, change(st.mode & 0o7777));
  if (!st.isDirectory()) return;
  for (const child of await readdir(entry)) await chmodTree(path.join(entry, child), change);
}

// A folder of checkouts (or one checkout), writable again, each checkout unregistered from its
// bare clone, then removed.
async function removeTree(
  root: string,
  bareOfDir: (dir: string) => Promise<string | null>,
  execution: GitExecutionClient,
): Promise<void> {
  const st = await lstat(root).catch(
    fsFallback(null, { op: 'runCheckouts.removeTree.lstat', path: root }),
  );
  if (st === null) return;
  await chmodTree(root, (mode) => mode | 0o200);
  const children = st.isDirectory() ? await readdir(root) : [];
  const candidates = st.isDirectory()
    ? [root, ...children.map((child) => path.join(root, child))]
    : [];
  for (const dir of candidates) {
    const bare = await bareOfDir(dir);
    if (bare === null) continue;
    const git = execution.client(bare, SAFE_BARE);
    // A bare that no longer lists it reads as absent and stays quiet.
    await git
      .raw(['worktree', 'remove', '--force', dir])
      .catch(
        gitFallback(undefined, { op: 'runCheckouts.removeTree.remove', extra: { path: dir } }),
      );
    await git
      .raw(['worktree', 'prune'])
      .catch(gitFallback(undefined, { op: 'runCheckouts.removeTree.prune', extra: { bare } }));
  }
  await rm(root, { recursive: true, force: true });
}
