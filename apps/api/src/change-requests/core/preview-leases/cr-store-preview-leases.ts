// Preview leases through the CR store (one-cr-store Phase 6.7): `IPreviewLeaseStore`, the port
// every caller uses, kept as it was, over `ICrStore.leases` (`change_requests.cr_leases`) and the
// store's index (`index.leases`). The claim itself — count and claim under one lock — is the
// store's; this names the leases as the port does and stamps them with its clock.

import type { CrLease, ICrStore } from '../ports/CrStore.port.js';
import type {
  IPreviewLeaseStore,
  PreviewLease,
  TryAcquirePreviewLeaseInput,
  TryAcquirePreviewLeaseResult,
} from '../ports/PreviewLeaseStore.port.js';

function previewLeaseOf(lease: CrLease): PreviewLease {
  return {
    changeRequestId: lease.crId,
    repositoryName: lease.repositoryName,
    number: lease.number,
    repositoryId: lease.repositoryId,
    workflowId: lease.workflowId,
    state: lease.state,
    requestedAt: lease.requestedAt,
    acquiredAt: lease.acquiredAt,
    attemptStartedAt: lease.attemptStartedAt,
  };
}

export class CrStorePreviewLeases implements IPreviewLeaseStore {
  constructor(
    private readonly store: () => ICrStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async tryAcquire(input: TryAcquirePreviewLeaseInput): Promise<TryAcquirePreviewLeaseResult> {
    const claimed = await this.store().leases.claim({
      crId: input.changeRequestId,
      repositoryId: input.repositoryId,
      workflowId: input.workflowId,
      max: input.max,
      at: this.now(),
    });
    if (claimed.taken) return { taken: true, previous: claimed.previous };
    return {
      taken: false,
      previous: claimed.previous,
      holders: claimed.holders.map((lease) => ({
        changeRequestId: lease.crId,
        repositoryName: lease.repositoryName,
        number: lease.number,
      })),
    };
  }

  release(changeRequestId: string): Promise<boolean> {
    return this.store().leases.release(changeRequestId);
  }

  async find(changeRequestId: string): Promise<PreviewLease | null> {
    const lease = await this.store().leases.get(changeRequestId);
    return lease === null ? null : previewLeaseOf(lease);
  }

  async holders(): Promise<PreviewLease[]> {
    const leases = await this.store().index.leases('held');
    return leases.map((lease) => previewLeaseOf(lease));
  }

  async waiters(): Promise<PreviewLease[]> {
    const leases = await this.store().index.leases('waiting');
    return leases.map((lease) => previewLeaseOf(lease));
  }
}
