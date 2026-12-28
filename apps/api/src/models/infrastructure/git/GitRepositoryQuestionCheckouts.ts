import { randomUUID } from 'node:crypto';
import { processGitExecution } from '../../../shared/infrastructure/git/GitExecution.js';
import type { ReadOnlyWorktrees } from '../../../shared/infrastructure/git/ReadOnlyWorktrees.js';
import { SAFE_BARE } from '../../../shared/infrastructure/git/safe-bare.js';
import type { LookOnlyCopy } from '../../core/domain/subscriptions/look-only-copy.js';
import type {
  RepositoryQuestionCheckout,
  RepositoryQuestionCheckouts,
} from '../../core/ports/RepositoryQuestionCheckouts.port.js';

const idleMs = 60 * 60_000;

export class GitRepositoryQuestionCheckouts implements RepositoryQuestionCheckouts {
  private readonly active = new Set<string>();

  constructor(private readonly trees: ReadOnlyWorktrees) {}

  private async open(repositoryId: string, sha: string) {
    const id = randomUUID();
    this.active.add(id);
    let stop: (() => void) | undefined;
    const release = async () => {
      stop?.();
      try {
        await this.trees.release(id);
      } finally {
        this.active.delete(id);
      }
    };
    try {
      const { dirs } = await this.trees.prepare(id, [{ repositoryId, sha }]);
      const cwd = dirs.at(0)?.path;
      if (!cwd) throw new Error('Missing question checkout');
      stop = this.trees.heartbeat(id, 60_000);
      return { cwd, release };
    } catch (error) {
      await release();
      throw error;
    }
  }

  async prepare(repositoryId: string, revision: string): Promise<RepositoryQuestionCheckout> {
    const cutoff = Date.now() - idleMs;
    for (const id of await this.trees.ids()) {
      if (!this.active.has(id)) await this.trees.releaseIdle(id, cutoff);
    }
    const main = await this.open(repositoryId, revision);
    const copies = new Map<LookOnlyCopy, () => Promise<void>>();
    let closed = false;
    const requireOpen = () => {
      if (closed) throw new Error('Question checkout released');
    };
    const remove = async (copy: LookOnlyCopy) => {
      await copies.get(copy)?.();
      copies.delete(copy);
    };
    return {
      cwd: main.cwd,
      lookOnlyCopy: {
        open: async () => {
          requireOpen();
          const fresh = await this.open(repositoryId, revision);
          try {
            const git = processGitExecution.client(fresh.cwd, SAFE_BARE);
            const rawTree = await git.raw(['rev-parse', 'HEAD^{tree}']);
            requireOpen();
            const tree = rawTree.trim();
            const copy = {
              path: fresh.cwd,
              start: { head: revision, tree, index: tree },
              refs: revision,
            };
            copies.set(copy, fresh.release);
            return copy;
          } catch (error) {
            await fresh.release();
            throw error;
          }
        },
        changes: async (copy) => {
          if (!copies.has(copy)) throw new Error('Unrecognized question copy');
          const git = processGitExecution.client(copy.path, {
            config: [...SAFE_BARE.config, 'core.symlinks=false'],
          });
          const head = await git.raw(['rev-parse', 'HEAD']);
          const status = await git.raw([
            '--no-optional-locks',
            'status',
            '--porcelain=v1',
            '--no-renames',
            '--ignored',
            '--untracked-files=all',
            '-z',
          ]);
          const entries = status.split('\0').filter(Boolean);
          return {
            paths: entries.map((line) => line.slice(3)).toSorted((a, b) => a.localeCompare(b)),
            headMoved: head.trim() !== revision,
            indexMoved: entries.some((line) => ![' ', '?', '!'].includes(line.charAt(0))),
          };
        },
        remove,
      },
      release: async () => {
        closed = true;
        await Promise.all([main.release(), ...Array.from(copies.keys(), remove)]);
      },
    };
  }
}
