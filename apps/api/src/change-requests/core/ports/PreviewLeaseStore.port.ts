// Preview leases — how many CR previews may exist in this environment at once
// (_plans/rogo-preview-cap-and-build.md, Phase 1). A lease is a row, held from
// the moment a preview is about to start until it is confirmed gone; Docker
// labels are not the source of truth, because two CRs checking at the same
// moment would both see a free slot and a build takes minutes before any
// container exists.
//
// Its one implementation is `CrStorePreviewLeases` (`core/preview-leases/cr-store-preview-leases.ts`)
// over the CR store's leases (`ICrStore.leases`, one-cr-store 6.7): `change_requests.cr_leases`,
// count-and-claim under an advisory lock (`PrismaCrStoreLeases`), or the in-memory `FakeCrStore`.
// Both satisfy `test/port-contracts/PreviewLeaseStore.contract.ts`.
//
// Named `PreviewLease`, not `PreviewSlot` — that already means
// `{ port, containerName }` (`domain/preview-slot.ts`).

export type PreviewLeaseState = 'waiting' | 'held';

// A CR named the way the wait banner names it: "rogo-mvp CR-12".
export interface PreviewLeaseHolder {
  changeRequestId: string;
  repositoryName: string;
  number: number;
}

export interface PreviewLease extends PreviewLeaseHolder {
  repositoryId: string;
  workflowId: string;
  state: PreviewLeaseState;
  requestedAt: Date;
  // When it last became held; null while waiting.
  acquiredAt: Date | null;
  // The current deployment attempt — refreshed on every acquire, so a redo or
  // a Resume that runs `preview_deploy` again starts a new attempt. Reconcile
  // ages a lease against this, never against `acquiredAt`.
  attemptStartedAt: Date | null;
}

export interface TryAcquirePreviewLeaseInput {
  changeRequestId: string;
  repositoryId: string;
  workflowId: string;
  // The live `review-and-ship.previews.maxConcurrent`, read by the caller.
  max: number;
}

// `previous` is the row's state before this call (null: there was none), so a
// caller knows whether the CR entered or left the wait and the snapshot moved.
export type TryAcquirePreviewLeaseResult =
  | { taken: true; previous: PreviewLeaseState | null }
  | { taken: false; previous: PreviewLeaseState | null; holders: PreviewLeaseHolder[] };

export interface IPreviewLeaseStore {
  // Takes a lease when fewer than `max` are held in this environment's
  // database (every repository counts). Not taken records — or keeps — a
  // `waiting` row. Re-acquiring a lease the CR already holds is `taken` and
  // refreshes `attemptStartedAt`. Lowering `max` never evicts a holder.
  tryAcquire(input: TryAcquirePreviewLeaseInput): Promise<TryAcquirePreviewLeaseResult>;
  // Idempotent: removes the CR's row whatever its state. True when there was one.
  release(changeRequestId: string): Promise<boolean>;
  find(changeRequestId: string): Promise<PreviewLease | null>;
  // Oldest first.
  holders(): Promise<PreviewLease[]>;
  waiters(): Promise<PreviewLease[]>;
}

let _impl: IPreviewLeaseStore | undefined;

export function registerPreviewLeaseStore(impl: IPreviewLeaseStore): void {
  _impl = impl;
}

export function getPreviewLeaseStore(): IPreviewLeaseStore {
  if (!_impl) {
    throw new Error('IPreviewLeaseStore not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPreviewLeaseStore(): void {
  _impl = undefined;
}
