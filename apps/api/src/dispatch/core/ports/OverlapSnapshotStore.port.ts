import type { OverlapSnapshot } from '../overlap-score/snapshot.js';
export interface IOverlapSnapshotStore {
  get(id: string): Promise<OverlapSnapshot | null>;
  // Idempotent immutable insert; publication is fenced by the CR-owned source reader.
  save(snapshot: OverlapSnapshot, transaction?: unknown): Promise<void>;
  removeForChangeRequest(crId: string): Promise<void>;
  removeForRepository(repositoryId: string): Promise<void>;
}
