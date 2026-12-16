import { FakePublicationTransaction } from '../../../../shared/core/ports/__fakes__/FakePublicationTransaction.js';
import type { CodeMapRevision, ICodeMapRevisionStore } from '../CodeMapRevisionStore.port.js';

export class FakeCodeMapRevisionStore implements ICodeMapRevisionStore {
  private readonly revisions = new Map<string, CodeMapRevision>();
  private readonly readers = new Map<string, number>();
  private readonly waiting = new Map<string, (() => void)[]>();
  private readonly staged = new WeakMap<FakePublicationTransaction, Map<string, CodeMapRevision>>();

  current(repositoryId: string, transaction?: unknown): Promise<CodeMapRevision | null> {
    const row = this.value(repositoryId, transaction);
    if (row !== undefined && transaction instanceof FakePublicationTransaction)
      this.hold(repositoryId, transaction);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  publish(
    repositoryId: string,
    version: string,
    expectedVersion: string | null,
    transaction?: unknown,
  ): Promise<boolean> {
    if (this.blocked(repositoryId, transaction))
      return this.afterReaders(repositoryId, () =>
        this.publish(repositoryId, version, expectedVersion, transaction),
      );
    const current = this.value(repositoryId, transaction);
    if (current?.version === version) return Promise.resolve(true);
    if ((current?.version ?? null) !== expectedVersion) return Promise.resolve(false);
    const row = { repositoryId, version, updatedAt: new Date() };
    if (transaction instanceof FakePublicationTransaction) {
      this.hold(repositoryId, transaction);
      const staged = this.staged.get(transaction) ?? new Map<string, CodeMapRevision>();
      staged.set(repositoryId, row);
      this.staged.set(transaction, staged);
      transaction.onCommit(() => {
        this.revisions.set(repositoryId, row);
      });
    } else this.revisions.set(repositoryId, row);
    return Promise.resolve(true);
  }

  remove(repositoryId: string): Promise<void> {
    if (this.blocked(repositoryId))
      return this.afterReaders(repositoryId, () => this.remove(repositoryId));
    this.revisions.delete(repositoryId);
    return Promise.resolve();
  }

  private value(repositoryId: string, transaction?: unknown): CodeMapRevision | undefined {
    const staged =
      transaction instanceof FakePublicationTransaction ? this.staged.get(transaction) : undefined;
    return staged?.get(repositoryId) ?? this.revisions.get(repositoryId);
  }
  private blocked(repositoryId: string, transaction?: unknown): boolean {
    return (
      (this.readers.get(repositoryId) ?? 0) > 0 &&
      !(
        transaction instanceof FakePublicationTransaction &&
        transaction.holds(`code-map:${repositoryId}`)
      )
    );
  }
  private hold(repositoryId: string, transaction: FakePublicationTransaction): void {
    if (
      transaction.hold(`code-map:${repositoryId}`, () => {
        this.release(repositoryId);
      })
    )
      this.readers.set(repositoryId, (this.readers.get(repositoryId) ?? 0) + 1);
  }
  private afterReaders<T>(repositoryId: string, work: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const queue = this.waiting.get(repositoryId) ?? [];
      queue.push(() => {
        void work().then(resolve, reject);
      });
      this.waiting.set(repositoryId, queue);
    });
  }
  private release(repositoryId: string): void {
    const remaining = (this.readers.get(repositoryId) ?? 1) - 1;
    if (remaining > 0) {
      this.readers.set(repositoryId, remaining);
      return;
    }
    this.readers.delete(repositoryId);
    const waiting = this.waiting.get(repositoryId) ?? [];
    this.waiting.delete(repositoryId);
    for (const wake of waiting) wake();
  }
}
