// Shared fencing mechanism only. Each job owner adds its own source/freshness constraints.
interface LeasedJob {
  id: string;
  state: string;
  epoch: number;
  owner: string | null;
  attemptId: string | null;
  leaseUntil: Date | null;
}
interface Claim {
  id: string;
  epoch: number;
  owner: string;
  attemptId: string;
}
export function ownsBackgroundClaim(job: LeasedJob, claim: Claim, now: Date): boolean {
  return (
    job.state === 'running' &&
    job.id === claim.id &&
    job.epoch === claim.epoch &&
    job.owner === claim.owner &&
    job.attemptId === claim.attemptId &&
    job.leaseUntil !== null &&
    job.leaseUntil > now
  );
}
