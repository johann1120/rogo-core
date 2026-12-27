/* eslint-disable security/detect-non-literal-fs-filename */
import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type {
  GitRawClient,
  GitRawExecution,
} from '../../../shared/core/ports/GitRawExecution.port.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { SAFE_BARE } from '../../../shared/infrastructure/git/safe-bare.js';
import { barePath } from '../../core/domain/worktree-layout.js';
import {
  assertExperimentName,
  type ExperimentCheckouts,
  type ExperimentPin,
  type ExperimentPlace,
  type WrittenFile,
} from '../../core/ports/ExperimentCheckouts.port.js';
import { ensureAskWorkspaceDirectory, writeAskWorkspaceFile } from './ask-workspace-files.js';

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MAX_DIFF_CHARS = 20_000;
const MAX_PICTURES = 30;
const PICTURE = /\.(?:png|jpe?g|webp)$/i;
const NOT_LOOKED_IN = new Set(['.git', 'node_modules']);

export interface GitExperimentCheckoutsOptions {
  readonly execution: GitRawExecution;
  readonly dataDir: string;
  readonly sourceRoot: string;
  readonly resolveRepoRoot: (repositoryId: string) => Promise<string>;
  readonly git: Pick<IGitService, 'ensureBareClone'>;
  readonly repositories: Pick<IRepositoryService, 'findById'>;
}

export class GitExperimentCheckouts implements ExperimentCheckouts {
  constructor(private readonly options: GitExperimentCheckoutsOptions) {}

  pathOf(place: ExperimentPlace): string {
    return path.join(
      this.ownerRoot(place.owner),
      assertExperimentName(place.seat),
      assertExperimentName(place.folder),
    );
  }

  async open(place: ExperimentPlace, pin: ExperimentPin): Promise<void> {
    if (!COMMIT_ID.test(pin.sha)) throw new Error(`"${pin.sha}" is not a commit id`);
    const at = this.pathOf(place);
    const bare = barePath(
      this.options.sourceRoot,
      await this.options.resolveRepoRoot(pin.repositoryId),
    );
    await this.fetchWhenMissing(bare, pin);
    if (!(await isThere(path.join(at, '.git')))) {
      await rm(at, { recursive: true, force: true });
      await mkdir(path.dirname(at), { recursive: true });
      await this.client(path.dirname(at)).raw(['init', '--quiet', at]);
    }
    const info = path.join(at, '.git', 'objects', 'info');
    await mkdir(info, { recursive: true });
    await writeFile(path.join(info, 'alternates'), `${path.join(bare, 'objects')}\n`);
    await rm(path.join(at, '.git', 'index.lock'), { force: true });
    await this.client(at).raw(['update-ref', '--no-deref', 'HEAD', pin.sha]);
    await this.clean(this.client(at));
  }

  async write(place: ExperimentPlace, file: string, content: string): Promise<WrittenFile> {
    const at = this.pathOf(place);
    const git = this.client(at);
    await writeAskWorkspaceFile(at, file, content);
    if (!(await isPinned(git, file))) return { replaced: false, diff: null };
    const diff = await git.raw([
      'diff',
      '--no-ext-diff',
      '--no-color',
      'HEAD',
      '--',
      literal(file),
    ]);
    return {
      replaced: true,
      diff: diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n[cut]` : diff,
    };
  }

  async reset(place: ExperimentPlace, file?: string): Promise<void> {
    const at = this.pathOf(place);
    const git = this.client(at);
    if (file === undefined) {
      await this.clean(git);
      return;
    }
    await ensureAskWorkspaceDirectory(at, path.posix.dirname(file));
    await rm(path.join(at, file), { force: true });
    if (await isPinned(git, file)) await git.raw(['checkout', 'HEAD', '--', literal(file)]);
  }

  async pictures(place: ExperimentPlace, since: number): Promise<string[]> {
    const found = await picturesIn(this.pathOf(place), Math.floor(since / 1000) * 1000);
    return found
      .toSorted((a, b) => b.time - a.time)
      .slice(0, MAX_PICTURES)
      .map((picture) => picture.path);
  }

  async folderOf(owner: string): Promise<string> {
    const folder = this.ownerRoot(owner);
    await mkdir(folder, { recursive: true });
    return folder;
  }

  async remove(owner: string): Promise<void> {
    await rm(this.ownerRoot(owner), { recursive: true, force: true });
  }

  async owners(): Promise<string[]> {
    try {
      return await readdir(this.base);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  private get base(): string {
    return path.resolve(this.options.dataDir, 'worktrees', 'experiments');
  }

  private ownerRoot(owner: string): string {
    return path.join(this.base, assertExperimentName(owner));
  }

  private client(at: string): GitRawClient {
    return this.options.execution.client(at, SAFE_BARE);
  }

  private async clean(git: GitRawClient): Promise<void> {
    await git.raw(['reset', '--quiet', '--hard', 'HEAD']);
    await git.raw(['clean', '-ffdxq', '-e', 'node_modules']);
  }

  private async fetchWhenMissing(bare: string, pin: ExperimentPin): Promise<void> {
    if ((await isThere(bare)) && (await hasCommit(this.client(bare), pin.sha))) return;
    const repository = await this.options.repositories.findById(pin.repositoryId);
    if (repository === null) throw new Error(`no repository ${pin.repositoryId}`);
    await this.options.git.ensureBareClone(repository.id, repository.repoUrl);
  }
}

function literal(file: string): string {
  return `:(literal)${file}`;
}

async function isPinned(git: GitRawClient, file: string): Promise<boolean> {
  const listed = await git.raw(['ls-tree', '--name-only', 'HEAD', '--', file]);
  return listed.trim() !== '';
}

async function hasCommit(git: GitRawClient, sha: string): Promise<boolean> {
  try {
    await git.raw(['cat-file', '-e', `${sha}^{commit}`]);
    return true;
  } catch {
    // silent-catch-ok: a commit the clone cannot name is fetched next
    return false;
  }
}

async function isThere(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function picturesIn(
  folder: string,
  since: number,
): Promise<{ path: string; time: number }[]> {
  const entries = await readdir(folder, { withFileTypes: true });
  const found = await Promise.all(
    entries.map(async (entry) => {
      const at = path.join(folder, entry.name);
      if (entry.isDirectory()) return NOT_LOOKED_IN.has(entry.name) ? [] : picturesIn(at, since);
      if (!entry.isFile() || !PICTURE.test(entry.name)) return [];
      const { mtimeMs } = await lstat(at);
      return mtimeMs < since ? [] : [{ path: at, time: mtimeMs }];
    }),
  );
  return found.flat();
}
