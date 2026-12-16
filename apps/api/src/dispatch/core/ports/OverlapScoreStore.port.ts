// Evidence identity is shared with the pure decision and the score reader.
export interface OverlapIdentity {
  changeRequestId: string;
  designVersion: string;
  sourceVersion?: string | undefined;
  snapshotId?: string | undefined;
  headSha: string | null;
  baseSha: string | null;
}

// The 1–5 conflict scale (`decide.ts` works a candidate's out in sync).
export type OverlapDegree = 1 | 2 | 3 | 4 | 5;

export interface OverlapOutcome {
  changeRequestId: string;
  mergeSha: string;
  conflict: boolean;
  at: Date;
}

export interface OverlapScoreWrite {
  customerId: string;
  repositoryId: string;
  pairKey: string;
  leftChangeRequestId: string;
  rightChangeRequestId: string;
  evidenceDigest: string;
  leftSnapshotId?: string;
  rightSnapshotId?: string;
  policyVersion?: string;
  degree: OverlapDegree;
  reason: string;
  askId: string;
}

export interface StoredOverlapScore extends OverlapScoreWrite {
  id: string;
  createdAt: Date;
  outcome: OverlapOutcome | null;
}
