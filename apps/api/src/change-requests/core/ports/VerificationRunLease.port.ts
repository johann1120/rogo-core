// Exclusive daemon-wide port blocks and owned Docker resources for repository browser checks.
// A lease survives a crashed worker until its attempt is proved inactive and cleanup succeeds.
export interface VerificationRunOwner {
  repositoryId: string;
  changeRequestId: string;
  activityRecordId: string;
}

export interface VerificationRunLease extends VerificationRunOwner {
  runId: string;
  project: string;
  portBase: number;
  leaseContainerId: string;
}

export interface IVerificationRunLease {
  acquire(owner: VerificationRunOwner, signal?: AbortSignal): Promise<VerificationRunLease>;
  // Label-checked teardown. Failure retains the claim, so ports cannot be reused prematurely.
  release(lease: VerificationRunLease): Promise<void>;
  reconcile(): Promise<void>;
}
