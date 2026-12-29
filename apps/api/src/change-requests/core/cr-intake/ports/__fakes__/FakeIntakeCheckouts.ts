// Intake's checkouts in memory, for the service's unit specs. It keeps its own
// repositories, each a line of commits with the names at its top, and what
// each intake has checked out at which commits; nothing touches a disk. The
// adapter over real git runs the same contract
// (`test/port-contracts/IntakeCheckouts.contract.ts`).

import path from 'node:path';

import {
  type BaseMovement,
  INTAKE_FILES_DIR,
  type IntakeCheckoutDir,
  type IntakeCheckouts,
  type IntakeFile,
  type PreparedCheckouts,
  type RepositoryPin,
} from '../IntakeCheckouts.port.js';

interface FakeRepository {
  name: string;
  commits: { sha: string; files: string[] }[];
}

const INTAKE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const byName = (a: string, b: string): number => a.localeCompare(b);

// As the adapter names a folder: a safe name that can never be a parent's.
function folderName(name: string): string {
  const safe = name
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 100);
  if (safe === '') throw new Error(`"${name}" makes no folder name`);
  return safe;
}

export class FakeIntakeCheckouts implements IntakeCheckouts {
  // Every intake released, by `release` or `sweep`, in order.
  readonly released: string[] = [];
  private readonly repositories = new Map<string, FakeRepository>();
  private readonly checkouts = new Map<string, (IntakeCheckoutDir & { sha: string })[]>();
  private commits = 0;

  constructor(readonly base = '/fake/data/worktrees/cr-intake') {}

  // A repository whose default branch has one commit holding `files`; its sha.
  addRepository(id: string, name: string, files: string[] = ['README.md']): string {
    const sha = this.nextSha();
    this.repositories.set(id, { name, commits: [{ sha, files: [...files] }] });
    return sha;
  }

  // A commit adding `file` lands on the default branch; its sha.
  land(repositoryId: string, file: string): string {
    const repo = this.repositoryOf(repositoryId);
    const sha = this.nextSha();
    repo.commits.push({ sha, files: [...(repo.commits.at(-1)?.files ?? []), file] });
    return sha;
  }

  // What an intake has checked out now; null when nothing.
  prepared(intakeId: string): RepositoryPin[] | null {
    const dirs = this.checkouts.get(intakeId);
    return dirs === undefined
      ? null
      : dirs.map((d) => ({ repositoryId: d.repositoryId, sha: d.sha }));
  }

  // What is checked out at `dir`: its commit and the names at its top.
  checkoutAt(dir: string): { sha: string; files: string[] } | null {
    for (const dirs of this.checkouts.values()) {
      const found = dirs.find((d) => d.path === dir);
      if (found === undefined) continue;
      const commit = this.repositoryOf(found.repositoryId).commits.find((c) => c.sha === found.sha);
      return { sha: found.sha, files: (commit?.files ?? []).toSorted(byName) };
    }
    return null;
  }

  // The names directly under `dir`, as the adapter's disk would hold them.
  entries(dir: string): string[] {
    if (dir === this.base) return [...this.checkouts.keys()].toSorted(byName);
    for (const [intakeId, dirs] of this.checkouts) {
      const root = this.rootOf(intakeId);
      const files = this.files.get(intakeId) ?? [];
      if (root === dir) {
        const names = dirs.map((d) => d.name);
        return (files.length === 0 ? names : [...names, INTAKE_FILES_DIR]).toSorted(byName);
      }
      if (files.length > 0 && path.posix.join(root, INTAKE_FILES_DIR) === dir) {
        return files.map((file) => file.name).toSorted(byName);
      }
      const folder = files.find(
        (file) => path.posix.join(root, INTAKE_FILES_DIR, file.name) === dir,
      );
      if (folder !== undefined && !Buffer.isBuffer(folder.content)) {
        return [...new Set(folder.content.map((one) => one.path.split('/')[0] ?? ''))].toSorted(
          byName,
        );
      }
    }
    return [];
  }

  async pin(repositories: readonly { repositoryId: string }[]): Promise<RepositoryPin[]> {
    return [...new Set(repositories.map((r) => r.repositoryId))].map((repositoryId) => {
      const head = this.repositoryOf(repositoryId).commits.at(-1);
      if (head === undefined) throw new Error(`repository ${repositoryId} has no commit`);
      return { repositoryId, sha: head.sha };
    });
  }

  // The files each prepare was given, by intake (_plans/target-chat-and-attachments.md, 2.5).
  readonly files = new Map<string, readonly IntakeFile[]>();

  async prepare(
    intakeId: string,
    pins: readonly RepositoryPin[],
    given?: readonly IntakeFile[],
  ): Promise<PreparedCheckouts> {
    const root = this.rootOf(intakeId);
    // Not given, the files stay as the last prepare left them.
    const files = given ?? this.files.get(intakeId) ?? [];
    for (const file of files) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(file.name)) {
        throw new Error(`"${file.name}" is not a plain file name`);
      }
    }
    const named: (RepositoryPin & { name: string })[] = [];
    for (const pin of pins) {
      if (!COMMIT_ID.test(pin.sha)) throw new Error(`"${pin.sha}" is not a commit id`);
      if (named.some((n) => n.repositoryId === pin.repositoryId)) {
        throw new Error(`repository ${pin.repositoryId} is pinned twice`);
      }
      const repo = this.repositoryOf(pin.repositoryId);
      if (!repo.commits.some((c) => c.sha === pin.sha)) {
        throw new Error(`${pin.sha} is not a commit of ${repo.name}`);
      }
      named.push({ ...pin, name: folderName(repo.name) });
    }
    const dirs = named.map(({ repositoryId, sha, name }) => {
      const shared = named.filter((n) => n.name === name).length > 1;
      const unique = shared ? folderName(`${name}-${repositoryId.slice(0, 8)}`) : name;
      return { repositoryId, sha, name: unique, path: path.posix.join(root, unique) };
    });
    this.checkouts.set(intakeId, dirs);
    this.files.set(intakeId, files);
    return {
      root,
      dirs: dirs.map(({ repositoryId, name, path: at }) => ({ repositoryId, name, path: at })),
      files: files.map((file) => path.posix.join(root, INTAKE_FILES_DIR, file.name)),
    };
  }

  async release(intakeId: string): Promise<void> {
    this.rootOf(intakeId);
    this.checkouts.delete(intakeId);
    this.files.delete(intakeId);
    this.released.push(intakeId);
  }

  async behind(pins: readonly RepositoryPin[]): Promise<BaseMovement[]> {
    return pins.map(({ repositoryId, sha }) => {
      const commits = this.repositoryOf(repositoryId).commits;
      const at = commits.findIndex((c) => c.sha === sha);
      if (at === -1) throw new Error(`${sha} is not a commit of ${repositoryId}`);
      return { repositoryId, commits: commits.length - 1 - at };
    });
  }

  async sweep(openIntakeIds: readonly string[]): Promise<string[]> {
    const swept = [...this.checkouts.keys()]
      .filter((id) => !openIntakeIds.includes(id))
      .toSorted(byName);
    for (const id of swept) {
      this.checkouts.delete(id);
      this.released.push(id);
    }
    return swept;
  }

  private rootOf(intakeId: string): string {
    if (!INTAKE_ID.test(intakeId)) throw new Error(`"${intakeId}" is not an intake id`);
    return path.posix.join(this.base, intakeId);
  }

  private repositoryOf(repositoryId: string): FakeRepository {
    const repo = this.repositories.get(repositoryId);
    if (repo === undefined) throw new Error(`no repository ${repositoryId}`);
    return repo;
  }

  private nextSha(): string {
    this.commits += 1;
    return this.commits.toString(16).padStart(40, '0');
  }
}
