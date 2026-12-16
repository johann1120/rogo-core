import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import { FakePublicationTransaction } from '../../../../shared/core/ports/__fakes__/FakePublicationTransaction.js';
import type { OverlapSnapshot } from '../../overlap-score/snapshot.js';
import type { IOverlapSnapshotStore } from '../OverlapSnapshotStore.port.js';
export class FakeOverlapSnapshotStore implements IOverlapSnapshotStore {
  readonly snapshots = new Map<string, OverlapSnapshot>();
  private readonly pending = new WeakMap<
    FakePublicationTransaction,
    Map<string, OverlapSnapshot>
  >();
  get(id: string): Promise<OverlapSnapshot | null> {
    return Promise.resolve(structuredClone(this.snapshots.get(id) ?? null));
  }
  save(snapshot: OverlapSnapshot, transaction?: unknown): Promise<void> {
    let staged: Map<string, OverlapSnapshot> | undefined;
    if (transaction instanceof FakePublicationTransaction) {
      staged = this.pending.get(transaction) ?? new Map();
      this.pending.set(transaction, staged);
    }
    const old = staged?.get(snapshot.id) ?? this.snapshots.get(snapshot.id);
    if (old !== undefined && canonicalJson(old) !== canonicalJson(snapshot))
      return Promise.reject(new Error('Immutable overlap snapshot conflict'));
    const retained = structuredClone(snapshot);
    if (transaction instanceof FakePublicationTransaction) {
      staged?.set(snapshot.id, retained);
      transaction.onCommit(() => {
        this.snapshots.set(snapshot.id, retained);
      });
    } else this.snapshots.set(snapshot.id, retained);
    return Promise.resolve();
  }
  removeForChangeRequest(crId: string): Promise<void> {
    for (const [id, snapshot] of this.snapshots)
      if (snapshot.changeRequestId === crId) this.snapshots.delete(id);
    return Promise.resolve();
  }
  removeForRepository(repositoryId: string): Promise<void> {
    for (const [id, snapshot] of this.snapshots)
      if (snapshot.repositoryId === repositoryId) this.snapshots.delete(id);
    return Promise.resolve();
  }
}
