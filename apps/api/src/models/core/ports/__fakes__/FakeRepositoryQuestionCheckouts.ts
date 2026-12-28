import { randomUUID } from 'node:crypto';
import type { LookOnlyCopy } from '../../domain/subscriptions/look-only-copy.js';
import type {
  RepositoryQuestionCheckout,
  RepositoryQuestionCheckouts,
} from '../RepositoryQuestionCheckouts.port.js';

export class FakeRepositoryQuestionCheckouts implements RepositoryQuestionCheckouts {
  readonly roots = new Map<string, { repositoryId: string; revision: string }>();
  prepare(repositoryId: string, revision: string): Promise<RepositoryQuestionCheckout> {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(revision))
      return Promise.reject(new Error('Expected a pinned commit'));
    const open = () => {
      const cwd = `/questions/${randomUUID()}/repository`;
      this.roots.set(cwd, { repositoryId, revision });
      return cwd;
    };
    const cwd = open();
    const copies = new Set<LookOnlyCopy>();
    const remove = (copy: LookOnlyCopy) => {
      if (copies.delete(copy)) this.roots.delete(copy.path);
      return Promise.resolve();
    };
    const checkout: RepositoryQuestionCheckout = {
      cwd,
      lookOnlyCopy: {
        open: () => {
          if (!this.roots.has(cwd)) return Promise.reject(new Error('Question checkout released'));
          const copy = {
            path: open(),
            start: { head: revision, tree: revision, index: revision },
            refs: revision,
          };
          copies.add(copy);
          return Promise.resolve(copy);
        },
        changes: (copy) => {
          if (!copies.has(copy)) return Promise.reject(new Error('Unrecognized question copy'));
          return Promise.resolve({ paths: [], headMoved: false, indexMoved: false });
        },
        remove,
      },
      release: async () => {
        this.roots.delete(cwd);
        await Promise.all(Array.from(copies, remove));
      },
    };
    return Promise.resolve(checkout);
  }
}
