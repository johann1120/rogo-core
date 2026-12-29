// Change request intake's checkouts on disk (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): a detached worktree of each repository's bare clone at its pinned
// commit, under `$DATA_DIR/worktrees/cr-intake/<intakeId>/<repository>`, and
// nothing under that root writable. The root is the analyst's working
// directory; a harness tool that slipped through still cannot write in it.
//
// The bare clones are the ones SimpleGitService keeps under SOURCE_ROOT,
// fetched through it (`ensureBareClone`: the App token is an argument, never
// stored). The checkouts are under DATA_DIR instead of beside the CR
// worktrees: they are this environment's runtime state, not a repository's
// worktree, and the product's `_repos/` holds only those.
//
// The checkout mechanics — the per-intake chain, owner locks
// (`rogo:<stack>:cr-intake:<id>`), removal and the read-only lock — are the
// shared engine's (ReadOnlyWorktrees, _plans/chats-read-code.md 1.3); this
// adapter keeps intake's pin, its attached files, `behind` and its sweep.
/* eslint-disable security/detect-non-literal-fs-filename */

import { chmod, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { IRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../../../shared/core/domain/types.js';
import type { GitRawExecution } from '../../../../shared/core/ports/GitRawExecution.port.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import { fsFallback } from '../../../../shared/infrastructure/git/git-failure.js';
import { ReadOnlyWorktrees } from '../../../../shared/infrastructure/git/ReadOnlyWorktrees.js';
import { SAFE_BARE } from '../../../../shared/infrastructure/git/safe-bare.js';
import {
  type BaseMovement,
  INTAKE_FILES_DIR,
  type IntakeCheckouts,
  type IntakeFile,
  type PreparedCheckouts,
  type RepositoryPin,
} from '../../../core/cr-intake/ports/IntakeCheckouts.port.js';
import { barePath, intakeOwnerReason } from '../../../core/domain/worktree-layout.js';

// A pin reaches git as a revision argument, so it is a full commit id and
// nothing else (sha-1 or sha-256).
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// An attached file's name under the files folder: plain, and never a parent.
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

export interface ReadOnlyCheckoutsOptions {
  execution: GitRawExecution;
  // DATA_DIR: the checkouts are this environment's own.
  dataDir: string;
  // This stack (`ROGO_STACK`): the checkouts' lock reason names it.
  stack: string;
  // Where a repository's bare clone is: `<sourceRoot>/<clone root>.git`.
  sourceRoot: string;
  resolveRepoRoot: (repositoryId: string) => Promise<string>;
  git: Pick<IGitService, 'ensureBareClone' | 'headSha'>;
  repositories: Pick<IRepositoryService, 'findById'>;
}

export class ReadOnlyCheckouts implements IntakeCheckouts {
  // Owns the per-intake chain: one prepare, release or sweep of an intake at a
  // time, so a session parking while it reopens cannot remove what is being made.
  private readonly engine: ReadOnlyWorktrees;

  constructor(private readonly options: ReadOnlyCheckoutsOptions) {
    this.engine = new ReadOnlyWorktrees({
      baseDir: path.resolve(options.dataDir, 'worktrees', 'cr-intake'),
      owner: (id) => intakeOwnerReason(options.stack, id),
      sourceRoot: options.sourceRoot,
      resolveRepoRoot: options.resolveRepoRoot,
      git: options.git,
      repositories: options.repositories,
      execution: options.execution,
    });
  }

  async pin(repositories: readonly { repositoryId: string }[]): Promise<RepositoryPin[]> {
    const fetched = await this.fetch(repositories.map((r) => r.repositoryId));
    return Promise.all(
      [...fetched.values()].map(async (repo) => {
        // Origin's tip as the clone now mirrors it, as the functional area
        // store reads it — never the bare's own copy of the branch.
        const sha = await this.options.git.headSha(repo.id, `origin/${repo.defaultBranch}`);
        if (sha === null) {
          throw new Error(`${repo.name}: origin has no branch ${repo.defaultBranch}`);
        }
        return { repositoryId: repo.id, sha };
      }),
    );
  }

  async prepare(
    intakeId: string,
    pins: readonly RepositoryPin[],
    files?: readonly IntakeFile[],
  ): Promise<PreparedCheckouts> {
    for (const file of files ?? []) {
      if (!FILE_NAME.test(file.name)) throw new Error(`"${file.name}" is not a plain file name`);
    }
    // The files folder is always kept by the engine (no repository's folder may
    // take its name); given files, it is made again here, whole; not given, it stays.
    const prepared = await this.engine.prepare(intakeId, pins, {
      keep: [INTAKE_FILES_DIR],
      inside: async (root) => {
        if (files === undefined) return filesIn(root);
        await removeFiles(root);
        return writeFiles(root, files);
      },
    });
    return { root: prepared.root, dirs: prepared.dirs, files: prepared.inside ?? [] };
  }

  async release(intakeId: string): Promise<void> {
    return this.engine.release(intakeId);
  }

  async behind(pins: readonly RepositoryPin[]): Promise<BaseMovement[]> {
    for (const pin of pins) assertCommit(pin.sha);
    const fetched = await this.fetch(pins.map((p) => p.repositoryId));
    return Promise.all(
      pins.map(async (pin) => {
        const repo = fetched.get(pin.repositoryId);
        if (repo === undefined) throw new Error(`no repository ${pin.repositoryId}`);
        const out = await this.options.execution
          .client(await this.bareOf(repo.id), SAFE_BARE)
          .raw(['rev-list', '--count', `${pin.sha}..origin/${repo.defaultBranch}`]);
        return { repositoryId: pin.repositoryId, commits: Number.parseInt(out.trim(), 10) };
      }),
    );
  }

  async sweep(openIntakeIds: readonly string[]): Promise<string[]> {
    const open = new Set(openIntakeIds);
    const released: string[] = [];
    for (const id of await this.engine.ids()) {
      if (open.has(id)) continue;
      await this.engine.release(id);
      released.push(id);
    }
    return released;
  }

  private async bareOf(repositoryId: string): Promise<string> {
    return barePath(this.options.sourceRoot, await this.options.resolveRepoRoot(repositoryId));
  }

  private async repository(repositoryId: string): Promise<Repository> {
    const repo = await this.options.repositories.findById(repositoryId);
    if (repo === null) throw new Error(`no repository ${repositoryId}`);
    return repo;
  }

  // Each repository once, its bare clone fetched from origin: two fetches of
  // one clone at once race for its refs.
  private async fetch(repositoryIds: readonly string[]): Promise<Map<string, Repository>> {
    const repos = await Promise.all(
      [...new Set(repositoryIds)].map(async (id) => {
        const repo = await this.repository(id);
        await this.options.git.ensureBareClone(repo.id, repo.repoUrl);
        return repo;
      }),
    );
    return new Map(repos.map((repo) => [repo.id, repo]));
  }
}

// The files an earlier prepare wrote, in name order.
async function filesIn(root: string): Promise<string[]> {
  const dir = childOf(root, INTAKE_FILES_DIR);
  const names = await entriesOf(dir);
  return names.toSorted((a, b) => a.localeCompare(b)).map((name) => path.join(dir, name));
}

// The files folder an earlier prepare wrote, gone. Its files are plain and its
// folder read-only: write permission on the folder comes back first.
async function removeFiles(root: string): Promise<void> {
  const dir = childOf(root, INTAKE_FILES_DIR);
  const st = await lstat(dir).catch(fsFallback(null, { op: 'removeFiles.lstat', path: dir }));
  if (st === null) return;
  if (st.isDirectory()) await openFolders(dir);
  await rm(dir, { recursive: true, force: true });
}

// The attached files under `<root>/_attachments/`, read-only; nothing when there are none.
async function writeFiles(root: string, files: readonly IntakeFile[]): Promise<string[]> {
  if (files.length === 0) return [];
  const dir = childOf(root, INTAKE_FILES_DIR);
  await mkdir(dir);
  const paths: string[] = [];
  for (const file of files) {
    const target = childOf(dir, file.name);
    if (Buffer.isBuffer(file.content)) {
      await writeFile(target, file.content, { flag: 'wx' });
      await chmodOne(target, readOnly);
    } else {
      await writeFolder(target, file.content);
    }
    paths.push(target);
  }
  await chmodOne(dir, readOnly);
  return paths;
}

async function writeFolder(
  folder: string,
  files: readonly { readonly path: string; readonly content: Buffer }[],
): Promise<void> {
  const folders = new Set([folder]);
  await mkdir(folder);
  for (const file of files) {
    let at = folder;
    const parts = file.path.split('/');
    const name = parts.pop() ?? '';
    for (const part of parts) {
      at = childOf(at, part);
      if (!folders.has(at)) await mkdir(at);
      folders.add(at);
    }
    const target = childOf(at, name);
    await writeFile(target, file.content, { flag: 'wx' });
    await chmodOne(target, readOnly);
  }
  for (const made of folders) await chmodOne(made, readOnly);
}

async function openFolders(dir: string): Promise<void> {
  await chmodOne(dir, writable);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await openFolders(path.join(dir, entry.name));
  }
}

function assertCommit(sha: string): void {
  if (!COMMIT_ID.test(sha)) throw new Error(`"${sha}" is not a commit id`);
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

async function entriesOf(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}
